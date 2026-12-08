// Browser-safe environment access.
// The sandbox preview loads modules outside of a real ES module context,
// so `import.meta` cannot be used here. We fall back to a global object
// that can be populated at build time or runtime.

type EnvRecord = Record<string, string | undefined>;

const globalEnv: EnvRecord =
  (typeof globalThis !== 'undefined' &&
    (globalThis as unknown as { __ENV__?: EnvRecord }).__ENV__) ||
  {};

export const env = {
  get(key: string): string | undefined {
    if (globalEnv[key] !== undefined) return globalEnv[key];
    if (typeof window !== 'undefined') {
      const w = window as unknown as { __ENV__?: EnvRecord };
      if (w.__ENV__ && w.__ENV__[key] !== undefined) return w.__ENV__[key];
    }
    return undefined;
  },
  get isDev(): boolean {
    return false;
  },
  get isProd(): boolean {
    return true;
  },
};

export default env;