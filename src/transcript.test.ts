import { describe, it, expect } from 'vitest';
import {
  parseApiKeys,
  mapSegments,
  transcriptCacheKey,
  jobCacheKey,
  fetchTranscript,
  fetchJob,
  handleTranscript,
  TRANSCRIPT_EMPTY_TTL,
  TRANSCRIPT_JOB_TTL,
  type ApiFetch,
  type TranscriptStore,
} from './transcript';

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

describe('mapSegments', () => {
  it('converts milliseconds to seconds', () => {
    expect(mapSegments([{ text: 'ciao', offset: 12000, duration: 3500 }]))
      .toEqual([{ start: 12, dur: 3.5, text: 'ciao' }]);
  });

  it('keeps the zero offset of the first segment', () => {
    expect(mapSegments([{ text: 'via', offset: 0, duration: 1000 }])[0]!.start).toBe(0);
  });

  it('returns an empty list when the payload is not an array', () => {
    expect(mapSegments(undefined)).toEqual([]);
    expect(mapSegments('testo intero')).toEqual([]);
  });

  it('skips entries without text instead of emitting empty lines', () => {
    expect(mapSegments([{ offset: 0, duration: 1000 }, { text: 'ok', offset: 1000, duration: 1000 }]))
      .toEqual([{ start: 1, dur: 1, text: 'ok' }]);
  });

  it('defaults missing numbers to zero rather than producing NaN', () => {
    expect(mapSegments([{ text: 'ok' }])).toEqual([{ start: 0, dur: 0, text: 'ok' }]);
  });
});

describe('cache keys', () => {
  it('namespaces transcripts and jobs apart for the same video', () => {
    expect(transcriptCacheKey('abc')).toBe('t:abc');
    expect(jobCacheKey('abc')).toBe('job:abc');
  });
});

function stub(...responses: Response[]): { fetch: ApiFetch; keysUsed: string[] } {
  const keysUsed: string[] = [];
  let call = 0;
  return {
    keysUsed,
    fetch: async (_url, key) => {
      keysUsed.push(key);
      return responses[Math.min(call++, responses.length - 1)]!;
    },
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchTranscript', () => {
  it('maps a successful payload', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({
      kind: 'ok',
      lang: 'it',
      segments: [{ start: 0, dur: 1, text: 'ciao' }],
    });
  });

  it('reports a video without subtitles as empty, not as an error', async () => {
    const { fetch } = stub(new Response(null, { status: 206 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'empty' });
  });

  it('reports queued transcoding as pending with a job ID', async () => {
    const { fetch } = stub(jsonResponse({ jobId: 'j-123' }, 202));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'pending', jobId: 'j-123' });
  });

  it('reports lost job state (202 with no jobId) as an error', async () => {
    const { fetch } = stub(jsonResponse({}, 202));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('treats exhausted keys as quota, not an error', async () => {
    const { fetch } = stub(new Response(null, { status: 402 }), new Response(null, { status: 429 }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'quota' });
  });

  it('passes through the first key and only uses the second if the first fails on 402', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 402 }), jsonResponse({ lang: 'en', content: [] }));
    await fetchTranscript('abc', ['k1', 'k2'], fetch);
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('passes through the first key and only uses the second if the first fails on 429', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 429 }), jsonResponse({ lang: 'en', content: [] }));
    await fetchTranscript('abc', ['k1', 'k2'], fetch);
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('keeps a rejected key as an error rather than burning the other keys on it', async () => {
    const { fetch } = stub(new Response(null, { status: 401 }), jsonResponse({ lang: 'en', content: [] }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'error', status: 401 });
  });

  it('reports no successful response from any key as a gateway error', async () => {
    const { fetch } = stub(new Response(null, { status: 500 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 500 });
  });
});

describe('fetchJob', () => {
  it('maps a completed job to segments', async () => {
    const { fetch } = stub(
      jsonResponse({ status: 'completed', lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }),
    );
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({
      kind: 'ok',
      lang: 'it',
      segments: [{ start: 0, dur: 1, text: 'ciao' }],
    });
  });

  it('reports a pending job without re-queueing', async () => {
    const { fetch } = stub(jsonResponse({ status: 'pending' }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'pending' });
  });

  it('turns a failed job into an error so the client stops waiting', async () => {
    const { fetch } = stub(jsonResponse({ status: 'failed' }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('turns an expired job into an error rather than an endless wait', async () => {
    const { fetch } = stub(new Response(null, { status: 404 }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });
});

function memoryStore(seed: Record<string, string> = {}) {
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
