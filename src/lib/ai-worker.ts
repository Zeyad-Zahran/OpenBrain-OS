// AI Worker — runs inference in a dedicated thread.
// NOTE: Real model loading is delegated to @huggingface/transformers.
// This file intentionally avoids import.meta.env usage for preview compatibility.

import { pipeline, TextStreamer, env as hfEnv } from "@huggingface/transformers";

type Msg =
  | { id: number; type: "load"; modelId: string }
  | { id: number; type: "is-cached"; modelId: string }
  | { id: number; type: "delete-cache"; modelId: string }
  | { id: number; type: "generate"; messages: { role: string; content: string }[] }
  | { type: "abort" };

interface ModelDef {
  id: string;
  hfId: string;
  dtype: string;
}

const MODEL_MAP: Record<string, ModelDef> = {
  "smollm2-360m": { id: "smollm2-360m", hfId: "HuggingFaceTB/SmolLM2-360M-Instruct", dtype: "q4" },
  "qwen2.5-0.5b": { id: "qwen2.5-0.5b", hfId: "onnx-community/Qwen2.5-0.5B-Instruct", dtype: "q4" },
  "qwen2.5-1.5b": { id: "qwen2.5-1.5b", hfId: "onnx-community/Qwen2.5-1.5B-Instruct", dtype: "q4" },
  "smollm2-1.7b": { id: "smollm2-1.7b", hfId: "HuggingFaceTB/SmolLM2-1.7B-Instruct", dtype: "q4" },
};

let activeModelId: string | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let generator: any = null;
let aborted = false;

hcSetup();

function hcSetup() {
  try {
    hfEnv.allowLocalModels = false;
  } catch {
    // ignore
  }
}

async function hasCachedModel(modelId: string): Promise<boolean> {
  try {
    const cache = await caches.open("openbrain-models");
    const keys = await cache.keys();
    const def = MODEL_MAP[modelId];
    if (!def) return false;
    return keys.some((k) => k.url.includes(def.hfId));
  } catch {
    return false;
  }
}

async function deleteCached(modelId: string): Promise<void> {
  const def = MODEL_MAP[modelId];
  if (!def) return;
  try {
    const cache = await caches.open("openbrain-models");
    const keys = await cache.keys();
    await Promise.all(
      keys.filter((k) => k.url.includes(def.hfId)).map((k) => cache.delete(k)),
    );
  } catch {
    // ignore
  }
}

async function load(modelId: string) {
  const def = MODEL_MAP[modelId];
  if (!def) throw new Error(`Unknown model: ${modelId}`);

  if (activeModelId === modelId) return modelId;

  if (generator && activeModelId) {
    try {
      await generator.dispose?.();
    } catch {
      // ignore
    }
    generator = null;
  }

  const device = (navigator as unknown as { gpu?: unknown }).gpu ? "webgpu" : "wasm";

  generator = await pipeline("text-generation", def.hfId, {
    dtype: def.dtype as const,
    device: device as "webgpu" | "wasm",
    progress_callback: (p: { progress?: number; status?: string }) => {
      self.postMessage({ type: "progress", progress: p.progress, status: p.status ?? "" });
    },
  });

  activeModelId = modelId;
  return modelId;
}

async function generate(messages: { role: string; content: string }[]) {
  if (!generator) throw new Error("No model loaded");
  aborted = false;

  const prompt = buildPrompt(messages);
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk: string) => {
      if (!aborted) self.postMessage({ type: "token", chunk });
    },
  });

  await generator(prompt, {
    max_new_tokens: 512,
    temperature: 0.7,
    do_sample: true,
    streamer,
  });

  self.postMessage({ type: "done" });
  return { finished: true };
}

function buildPrompt(messages: { role: string; content: string }[]): string {
  return messages
    .map((m) => {
      const tag = m.role === "user" ? "User" : m.role === "system" ? "System" : "Assistant";
      return `${tag}: ${m.content}`;
    })
    .join("\n") + "\nAssistant:";
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as Msg;
  try {
    if ("id" in msg) {
      if (msg.type === "load") {
        const result = await load(msg.modelId);
        self.postMessage({ id: msg.id, result: { loadedModelId: result } });
      } else if (msg.type === "is-cached") {
        const result = await hasCachedModel(msg.modelId);
        self.postMessage({ id: msg.id, result });
      } else if (msg.type === "delete-cache") {
        await deleteCached(msg.modelId);
        self.postMessage({ id: msg.id, result: true });
      } else if (msg.type === "generate") {
        const result = await generate(msg.messages);
        self.postMessage({ id: msg.id, result });
      }
    } else if (msg.type === "abort") {
      aborted = true;
    }
  } catch (err) {
    if ("id" in msg) {
      self.postMessage({ id: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
};