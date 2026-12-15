import { describe, it, expect } from 'vitest';
import {
  parseApiKeys,
  transcriptCacheKey,
  jobCacheKey,
  isVideoId,
  handleTranscript,
  TRANSCRIPT_EMPTY_TTL,
  TRANSCRIPT_JOB_TTL,
} from './transcript';
import type { ApiFetch } from './transcript-provider';
import { memoryStore } from './test-support/memory-store';
import { stub, jsonResponse } from './test-support/provider-stub';

describe('parseApiKeys', () => {
  it('returns an empty list when the secret is not configured', () => {
    expect(parseApiKeys(undefined)).toEqual([]);
    expect(parseApiKeys('')).toEqual([]);
  });

  it('reads a single key, which is the configuration in use today', () => {
    expect(parseApiKeys('abc')).toEqual(['abc']);
  });

  it('splits several keys and trims the padding around them', () => {
    expect(parseApiKeys(' abc , def ')).toEqual(['abc', 'def']);
  });

  it('drops empty entries left by a trailing or doubled comma', () => {
    expect(parseApiKeys('abc,,def,')).toEqual(['abc', 'def']);
  });
});

describe('cache keys', () => {
  it('namespaces transcripts and jobs apart for the same video', () => {
    expect(transcriptCacheKey('abc')).toBe('t:abc');
    expect(jobCacheKey('abc')).toBe('job:abc');
  });
});

describe('isVideoId', () => {
  it('accepts an eleven character YouTube id', () => {
    expect(isVideoId('dQw4w9WgXcQ')).toBe(true);
    expect(isVideoId('a-_B1c2D3e4')).toBe(true);
  });

  it('rejects an empty value and ids of the wrong length', () => {
    expect(isVideoId('')).toBe(false);
    expect(isVideoId('abc')).toBe(false);
    expect(isVideoId('dQw4w9WgXcQx')).toBe(false);
  });

  it('rejects characters that could alter a cache key or a provider url', () => {
    expect(isVideoId('dQw4w9WgXc/')).toBe(false);
    expect(isVideoId('dQw4w9 WgXc')).toBe(false);
    expect(isVideoId('dQw4w9WgX?=')).toBe(false);
    expect(isVideoId('dQw4w9WgXc\n')).toBe(false);
  });
});

const neverCalled: ApiFetch = async () => {
  throw new Error('the provider must not be called');
};

describe('handleTranscript', () => {
  it('answers from cache without touching the provider', async () => {
    const cached = { videoId: 'abc', lang: 'it', segments: [{ start: 0, dur: 1, text: 'ciao' }] };
    const { store } = memoryStore({ 't:abc': JSON.stringify(cached) });

    expect(await handleTranscript('abc', ['k1'], store, neverCalled)).toEqual({ status: 200, body: cached });
  });

  it('answers 503 when no key is configured', async () => {
    const { store } = memoryStore();
    const reply = await handleTranscript('abc', [], store, neverCalled);
    expect(reply.status).toBe(503);
  });

  it('caches a transcript for ever, because the text of a video does not change', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }));
    const { store, writes } = memoryStore();

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply).toEqual({
      status: 200,
      body: { videoId: 'abc', lang: 'it', segments: [{ start: 0, dur: 1, text: 'ciao' }] },
    });
    expect(writes).toEqual([{ key: 't:abc', value: JSON.stringify(reply.body), ttl: undefined }]);
  });

  it('caches a video without subtitles for a week, since they may appear later', async () => {
    const { fetch } = stub(new Response(null, { status: 206 }));
    const { store, writes } = memoryStore();

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ videoId: 'abc', lang: '', segments: [] });
    expect(writes[0]!.ttl).toBe(TRANSCRIPT_EMPTY_TTL);
  });

  it('never writes an exhausted quota into the cache', async () => {
    const { fetch } = stub(new Response(null, { status: 429 }));
    const { store, writes } = memoryStore();

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply.status).toBe(429);
    expect(writes).toEqual([]);
  });

  it('stores only the job id, never the pending answer itself', async () => {
    const { fetch } = stub(jsonResponse({ jobId: 'j-1' }, 202));
    const { store, writes } = memoryStore();

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply.status).toBe(202);
    expect(reply.body).toEqual({ status: 'pending', retryAfter: 5 });
    expect(writes).toEqual([{ key: 'job:abc', value: 'j-1', ttl: TRANSCRIPT_JOB_TTL }]);
  });

  it('follows the job on the next call and caches the finished transcript', async () => {
    const { fetch } = stub(jsonResponse({
      status: 'completed',
      lang: 'it',
      content: [{ text: 'ciao', offset: 0, duration: 1000 }],
    }));
    const { store, writes } = memoryStore({ 'job:abc': 'j-1' });

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply.status).toBe(200);
    expect(writes).toEqual([{ key: 't:abc', value: JSON.stringify(reply.body), ttl: undefined }]);
  });

  it('keeps answering pending while the job is still running, without rewriting the job id', async () => {
    const { fetch } = stub(jsonResponse({ status: 'queued' }));
    const { store, writes } = memoryStore({ 'job:abc': 'j-1' });

    const reply = await handleTranscript('abc', ['k1'], store, fetch);

    expect(reply.status).toBe(202);
    expect(writes).toEqual([]);
  });
});
