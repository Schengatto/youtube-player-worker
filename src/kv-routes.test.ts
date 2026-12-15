import { describe, it, expect, vi } from 'vitest';
import { routeTranscript } from './kv-routes';
import { memoryStore } from './test-support/memory-store';
import type { Env } from './types';

function envWith(seed: Record<string, string> = {}, keys?: string): Env {
  const { store } = memoryStore(seed);
  return { TRANSCRIPTS: store, TRANSCRIPT_API_KEYS: keys } as unknown as Env;
}

const requestFor = (query: string) => new URL(`https://worker.test/transcript${query}`);

describe('routeTranscript', () => {
  it('answers 400 when videoId is missing', async () => {
    const reply = await routeTranscript(requestFor(''), envWith());
    expect(reply.status).toBe(400);
  });

  it('answers 400 when videoId is only whitespace', async () => {
    const reply = await routeTranscript(requestFor('?videoId=%20%20'), envWith());
    expect(reply.status).toBe(400);
  });

  it('answers 400 for an id that is not a YouTube id, without touching the store', async () => {
    const env = envWith();
    const get = vi.spyOn(env.TRANSCRIPTS as unknown as { get: () => Promise<null> }, 'get');

    const reply = await routeTranscript(requestFor('?videoId=..%2F..%2Fsecret'), env);

    expect(reply.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });

  it('serves a cached transcript for a valid id', async () => {
    const cached = { videoId: 'dQw4w9WgXcQ', lang: 'en', segments: [{ start: 0, dur: 1, text: 'hi' }] };
    const env = envWith({ 't:dQw4w9WgXcQ': JSON.stringify(cached) });

    expect(await routeTranscript(requestFor('?videoId=dQw4w9WgXcQ'), env)).toEqual({ status: 200, body: cached });
  });

  it('answers 503 for a valid uncached id when no provider key is configured', async () => {
    const reply = await routeTranscript(requestFor('?videoId=dQw4w9WgXcQ'), envWith());
    expect(reply.status).toBe(503);
  });
});
