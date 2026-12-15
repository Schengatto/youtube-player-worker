import { describe, it, expect, vi } from 'vitest';
import { routeTranscript, routeSummary } from './kv-routes';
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

const summaryRequestFor = (query: string) => new URL(`https://worker.test/summary${query}`);

function summaryEnvWith(seed: Record<string, string>, run = vi.fn()): Env {
  const { store } = memoryStore(seed);
  return { TRANSCRIPTS: store, AI: { run } } as unknown as Env;
}

describe('routeSummary', () => {
  it('answers 400 when videoId is missing', async () => {
    const reply = await routeSummary(summaryRequestFor('?lang=en'), summaryEnvWith({}));
    expect(reply.status).toBe(400);
  });

  it('answers 400 when lang is missing', async () => {
    const reply = await routeSummary(summaryRequestFor('?videoId=dQw4w9WgXcQ'), summaryEnvWith({}));
    expect(reply.status).toBe(400);
  });

  it('answers 400 for an unsupported lang without calling the model', async () => {
    const run = vi.fn();
    const reply = await routeSummary(summaryRequestFor('?videoId=dQw4w9WgXcQ&lang=xx'), summaryEnvWith({}, run));

    expect(reply.status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it('answers 409 when no transcript is stored', async () => {
    const reply = await routeSummary(summaryRequestFor('?videoId=dQw4w9WgXcQ&lang=en'), summaryEnvWith({}));
    expect(reply).toEqual({ status: 409, body: { reason: 'no-transcript' } });
  });

  it('trims the videoId and serves a cached summary', async () => {
    const cached = { videoId: 'dQw4w9WgXcQ', lang: 'en', summary: 'short' };
    const env = summaryEnvWith({ 's:v1:dQw4w9WgXcQ:en': JSON.stringify(cached) });

    expect(await routeSummary(summaryRequestFor('?videoId=%20dQw4w9WgXcQ%20&lang=en'), env)).toEqual({
      status: 200,
      body: cached,
    });
  });

  it('passes the AI binding to the summary handler', async () => {
    const transcript = { videoId: 'dQw4w9WgXcQ', lang: 'en', segments: [{ start: 0, dur: 1, text: 'hello world' }] };
    const run = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'a summary' } }] });
    const env = summaryEnvWith({ 't:dQw4w9WgXcQ': JSON.stringify(transcript) }, run);

    const reply = await routeSummary(summaryRequestFor('?videoId=dQw4w9WgXcQ&lang=en'), env);

    expect(run).toHaveBeenCalledTimes(1);
    expect(reply.status).toBe(200);
  });
});
