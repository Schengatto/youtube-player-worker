import type { TranscriptStore } from '../transcript';

export function memoryStore(seed: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(seed));
  const writes: { key: string; value: string; ttl?: number }[] = [];
  const store: TranscriptStore = {
    get: async key => data.get(key) ?? null,
    put: async (key, value, options) => {
      data.set(key, value);
      writes.push({ key, value, ttl: options?.expirationTtl });
    },
  };
  return { store, writes };
}
