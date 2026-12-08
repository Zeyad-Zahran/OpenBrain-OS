import { AVAILABLE_MODELS } from "@/lib/settings";

export interface LoadProgress {
  progress?: number;
  status: string;
}

export interface LoadResult {
  loadedModelId: string | null;
}

type PendingMap = Map<
  string,
  {
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
  }
>;

let worker: Worker | null = null;
let loadedModelId: string | null = null;
const pending: PendingMap = new Map();
let idCounter = 0;
let currentProgressCallback: ((p: LoadProgress) => void) | null = null;
const listeners = new Set<(chunk: string) => void>();
let endListeners = new Set<() => void>();

function resolveWorkerUrl(): string | null {
  try {
    // Vite-compatible worker URL resolution without directly touching import.meta.
    // New URL(...) with a relative asset path works via the bundler's static transform.
    return new URL("./ai-worker.ts", import.meta.url).href;
  } catch {
    return null;
  }
}

function ensureWorker(): Worker | null {
  if (worker) return worker;
  const url = resolveWorkerUrl();
  if (!url) return null;
  try {
    worker = new Worker(url, { type: "module" });
  } catch {
    return null;
  }

  worker.onmessage = (ev: MessageEvent) => {
    const data = ev.data || {};
    const { type, id, progress, status, chunk, error } = data;

    if (type === "progress") {
      currentProgressCallback?.({ progress, status: status || "" });
      return;
    }
    if (type === "token") {
      listeners.forEach((fn) => fn(chunk || ""));
      return;
    }
    if (type === "done") {
      endListeners.forEach((fn) => fn());
      return;
    }

    const entry = id != null ? pending.get(id) : undefined;
    if (!entry) return;
    pending.delete(id);

    if (error) {
      entry.reject(new Error(String(error)));
    } else {
      entry.resolve(data.result);
    }
  };

  worker.onerror = () => {
    // Swallow errors to keep UI responsive; individual calls will time out.
  };

  return worker;
}

function call<T = unknown>(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
  const w = ensureWorker();
  if (!w) return Promise.reject(new Error("Worker unavailable"));
  const id = ++idCounter;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    try {
      w.postMessage({ ...payload, id }, transfer ?? []);
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

export async function loadModel(
  modelId: string,
  onProgress?: (p: LoadProgress) => void,
): Promise<boolean> {
  currentProgressCallback = onProgress ?? null;
  try {
    const result = (await call<LoadResult>({ type: "load", modelId })) as LoadResult;
    loadedModelId = result?.loadedModelId ?? modelId;
    return true;
  } catch {
    return false;
  } finally {
    currentProgressCallback = null;
  }
}

export async function getLoadedModelId(): Promise<string | null> {
  return loadedModelId;
}

export async function checkAllCached(): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await Promise.all(
    AVAILABLE_MODELS.map(async (m) => {
      try {
        const cached = (await call<boolean>({ type: "is-cached", modelId: m.id })) as boolean;
        result[m.id] = !!cached;
      } catch {
        result[m.id] = false;
      }
    }),
  );
  return result;
}

export async function deleteModelCache(modelId: string): Promise<void> {
  try {
    await call({ type: "delete-cache", modelId });
  } catch {
    // ignore
  }
  if (loadedModelId === modelId) loadedModelId = null;
}

export async function generate(
  messages: { role: string; content: string }[],
  onToken: (chunk: string) => void,
  onDone?: () => void,
): Promise<void> {
  listeners.clear();
  listeners.add(onToken);
  endListeners = new Set<() => void>();
  if (onDone) endListeners.add(onDone);
  try {
    await call({ type: "generate", messages });
  } finally {
    listeners.clear();
    endListeners.clear();
  }
}

export function abortGeneration(): void {
  const w = worker;
  if (w) {
    try {
      w.postMessage({ type: "abort" });
    } catch {
      // ignore
    }
  }
}

export function getWebGPUSupport(): boolean {
  const nav = navigator as unknown as { gpu?: unknown };
  return typeof nav !== "undefined" && !!nav.gpu;
}

export function getDeviceMemoryGB(): number {
  const nav = navigator as unknown as { deviceMemory?: number };
  return nav?.deviceMemory ?? 4;
}

export function suggestBestModel(): string {
  const ram = getDeviceMemoryGB();
  if (ram >= 8) return "qwen2.5-1.5b";
  if (ram >= 4) return "qwen2.5-0.5b";
  return "smollm2-360m";
}