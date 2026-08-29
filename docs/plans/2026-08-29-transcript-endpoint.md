# Transcript endpoint — Implementation Plan (worker)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `GET /transcript?videoId=<id>` to `tube-too-proxy`, backed by a third-party
transcript API and a permanent KV cache, so the frontend never sees the provider.

**Architecture:** One new module `src/transcript.ts` holding pure mapping helpers plus a
handler that takes its I/O as injected dependencies (a `fetch`-shaped function and a minimal
KV interface). `src/index.ts` gets an early route branch — before the generic
`caches.default` pipeline — because this endpoint must return 202/429/503 with bodies, and
the generic pipeline caches and normalises everything to 200.

**Tech Stack:** Cloudflare Workers, TypeScript, Vitest, Workers KV.

**Spec:** `Y:\SCHENGATTO\youtube-player\docs\specs\2026-08-29-video-transcript-design.md`
(the spec lives in the public frontend repo and is deliberately vendor-neutral; this plan is
the private half that names the provider).

## Global Constraints

- **Provider:** Supadata. Endpoint `GET https://api.supadata.ai/v1/youtube/transcript`,
  auth header `x-api-key`. Verified 2026-08-29.
- **Never call `https://api.supadata.ai/v1/transcript`** (the universal endpoint). Its
  `mode` parameter defaults to `auto`, which silently falls back to AI generation at
  **2 credits per transcript-minute** instead of 1 credit per transcript. The YouTube-specific
  endpoint above has no generation path at all: it is the zero-cost guarantee.
  This supersedes the spec's wording about pinning `mode=native` — the correct mechanism is
  the endpoint choice, not a parameter.
- **Units:** the provider returns `offset` and `duration` in **milliseconds**. Everything
  leaving this worker is in **seconds**.
- **Secret:** `TRANSCRIPT_API_KEYS`, comma-separated. Never hardcoded, never logged, never
  echoed into an error body.
- **Provider status codes:** `206` no transcript, `202` async job, `402` plan limit,
  `429` quota/rate, `401` bad key, `404` video not found (or expired job).
- **Job results are retained by the provider for 1 hour**, then `404`. Any TTL we choose for
  a stored job id must stay well under that.
- Existing repo conventions: pure exported functions tested directly with Vitest, no
  miniflare, no network in tests. `npm test` and `npm run typecheck` must both pass.

---

### Task 1: Pure mapping — keys, cache keys, segments

**Files:**

- Create: `src/transcript.ts`
- Create: `src/transcript.test.ts`
- Modify: `src/types.ts` (add the two shared interfaces)

**Interfaces:**

- Consumes: nothing.
- Produces: `TranscriptSegment { start: number; dur: number; text: string }`,
  `TranscriptResult { videoId: string; lang: string; segments: TranscriptSegment[] }`,
  `parseApiKeys(raw: string | undefined): string[]`,
  `mapSegments(content: unknown): TranscriptSegment[]`,
  `transcriptCacheKey(videoId: string): string`,
  `jobCacheKey(videoId: string): string`,
  and the constants `TRANSCRIPT_EMPTY_TTL`, `TRANSCRIPT_JOB_TTL`, `TRANSCRIPT_RETRY_AFTER`.

- [ ] **Step 1: Write the failing test**

Create `src/transcript.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  parseApiKeys,
  mapSegments,
  transcriptCacheKey,
  jobCacheKey,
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
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npm test -- transcript`
Expected: FAIL — `Failed to resolve import "./transcript"`.

- [ ] **Step 3: Add the shared types**

Append to `src/types.ts`:

```ts
export interface TranscriptSegment {
  /** Seconds. The provider speaks milliseconds; the conversion happens in the worker. */
  start: number;
  dur: number;
  text: string;
}

export interface TranscriptResult {
  videoId: string;
  lang: string;
  segments: TranscriptSegment[];
}
```

- [ ] **Step 4: Write the implementation**

Create `src/transcript.ts`:

```ts
import type { TranscriptSegment } from './types';

/** Videos whose subtitles may appear later are retried after a week. */
export const TRANSCRIPT_EMPTY_TTL = 7 * 24 * 3600;
/** Well under the hour the provider keeps a finished job before answering 404. */
export const TRANSCRIPT_JOB_TTL = 1800;
/** Seconds the client waits before asking again about a job in progress. */
export const TRANSCRIPT_RETRY_AFTER = 5;

export function parseApiKeys(raw: string | undefined): string[] {
  return (raw || '').split(',').map(key => key.trim()).filter(Boolean);
}

export function transcriptCacheKey(videoId: string): string {
  return `t:${videoId}`;
}

export function jobCacheKey(videoId: string): string {
  return `job:${videoId}`;
}

/** The provider reports offsets in milliseconds; every consumer downstream works in seconds. */
export function mapSegments(content: unknown): TranscriptSegment[] {
  if (!Array.isArray(content)) return [];

  const segments: TranscriptSegment[] = [];
  for (const raw of content) {
    const item = raw as { text?: unknown; offset?: unknown; duration?: unknown };
    if (typeof item?.text !== 'string') continue;

    const offset = typeof item.offset === 'number' ? item.offset : 0;
    const duration = typeof item.duration === 'number' ? item.duration : 0;

    segments.push({
      start: Math.round(offset) / 1000,
      dur: Math.round(duration) / 1000,
      text: item.text,
    });
  }
  return segments;
}
```

- [ ] **Step 5: Run the tests and the type check**

Run: `npm test -- transcript` → Expected: PASS.
Run: `npm run typecheck` → Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/transcript.ts src/transcript.test.ts src/types.ts
git commit -m "feat: transcript segment mapping and key parsing"
```

---

### Task 2: Provider calls with key failover

**Files:**

- Modify: `src/transcript.ts`
- Modify: `src/transcript.test.ts`

**Interfaces:**

- Consumes: `mapSegments` from Task 1.
- Produces:
  `type TranscriptOutcome = { kind: 'ok'; lang: string; segments: TranscriptSegment[] } | { kind: 'empty' } | { kind: 'pending'; jobId?: string } | { kind: 'quota' } | { kind: 'error'; status: number }`,
  `type ApiFetch = (url: string, key: string) => Promise<Response>`,
  `liveFetch: ApiFetch`,
  `fetchTranscript(videoId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome>`,
  `fetchJob(jobId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome>`.

- [ ] **Step 1: Write the failing test**

Append to `src/transcript.test.ts`:

```ts
import { fetchTranscript, fetchJob, type ApiFetch } from './transcript';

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

  it('treats a payload with no usable segment as empty', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: [] }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'empty' });
  });

  it('surfaces the job id of a long video', async () => {
    const { fetch } = stub(jsonResponse({ jobId: 'j-1' }, 202));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'pending', jobId: 'j-1' });
  });

  it('moves to the next key when the first one is exhausted', async () => {
    const { fetch, keysUsed } = stub(
      new Response(null, { status: 429 }),
      jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }),
    );
    const outcome = await fetchTranscript('abc', ['k1', 'k2'], fetch);
    expect(outcome.kind).toBe('ok');
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('moves on when a key is over its plan limit too', async () => {
    const { fetch, keysUsed } = stub(
      new Response(null, { status: 402 }),
      jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }),
    );
    expect((await fetchTranscript('abc', ['k1', 'k2'], fetch)).kind).toBe('ok');
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('reports quota only once every key is exhausted', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 429 }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'quota' });
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('does not retry a single exhausted key, which is the configuration in use today', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 429 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'quota' });
    expect(keysUsed).toEqual(['k1']);
  });

  it('keeps a rejected key as an error rather than burning the other keys on it', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 401 }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'error', status: 401 });
    expect(keysUsed).toEqual(['k1']);
  });
});

describe('fetchJob', () => {
  it('returns the transcript once the job is complete', async () => {
    const { fetch } = stub(jsonResponse({
      status: 'completed',
      lang: 'it',
      content: [{ text: 'ciao', offset: 2000, duration: 1000 }],
    }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({
      kind: 'ok',
      lang: 'it',
      segments: [{ start: 2, dur: 1, text: 'ciao' }],
    });
  });

  it('stays pending while the job is queued or active', async () => {
    const { fetch } = stub(jsonResponse({ status: 'active' }));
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
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npm test -- transcript`
Expected: FAIL — `fetchTranscript is not a function`.

- [ ] **Step 3: Write the implementation**

Append to `src/transcript.ts`:

```ts
const API_BASE = 'https://api.supadata.ai/v1/youtube/transcript';

/**
 * The YouTube-specific endpoint only ever returns subtitles that already exist. The universal
 * /v1/transcript endpoint must not be used here: its default mode falls back to AI generation,
 * which is billed per minute and would break the zero-cost constraint.
 */
export type TranscriptOutcome =
  | { kind: 'ok'; lang: string; segments: TranscriptSegment[] }
  | { kind: 'empty' }
  | { kind: 'pending'; jobId?: string }
  | { kind: 'quota' }
  | { kind: 'error'; status: number };

export type ApiFetch = (url: string, key: string) => Promise<Response>;

export const liveFetch: ApiFetch = (url, key) => fetch(url, { headers: { 'x-api-key': key } });

/** Both mean "this key has nothing left to spend": quota reset and plan ceiling. */
const EXHAUSTED = new Set([402, 429]);

async function callWithFailover(url: string, keys: string[], apiFetch: ApiFetch): Promise<Response | null> {
  let last: Response | null = null;
  for (const key of keys) {
    last = await apiFetch(url, key);
    if (!EXHAUSTED.has(last.status)) return last;
  }
  return last;
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toOk(body: Record<string, unknown>): TranscriptOutcome {
  const segments = mapSegments(body.content);
  if (segments.length === 0) return { kind: 'empty' };
  return { kind: 'ok', lang: typeof body.lang === 'string' ? body.lang : '', segments };
}

export async function fetchTranscript(videoId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome> {
  const response = await callWithFailover(`${API_BASE}?videoId=${encodeURIComponent(videoId)}`, keys, apiFetch);
  if (!response) return { kind: 'error', status: 503 };
  if (EXHAUSTED.has(response.status)) return { kind: 'quota' };
  if (response.status === 206) return { kind: 'empty' };

  if (response.status === 202) {
    const body = await readBody(response);
    return typeof body.jobId === 'string' ? { kind: 'pending', jobId: body.jobId } : { kind: 'error', status: 502 };
  }

  if (!response.ok) return { kind: 'error', status: response.status };
  return toOk(await readBody(response));
}

export async function fetchJob(jobId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome> {
  const response = await callWithFailover(`${API_BASE}/${encodeURIComponent(jobId)}`, keys, apiFetch);
  if (!response) return { kind: 'error', status: 503 };
  if (EXHAUSTED.has(response.status)) return { kind: 'quota' };
  // The provider drops a finished job after an hour: a 404 here means the wait is over, not that
  // the video has no transcript.
  if (response.status === 404) return { kind: 'error', status: 502 };
  if (!response.ok) return { kind: 'error', status: response.status };

  const body = await readBody(response);
  if (body.status === 'failed') return { kind: 'error', status: 502 };
  if (body.status !== 'completed') return { kind: 'pending' };
  return toOk(body);
}
```

- [ ] **Step 4: Run the tests and the type check**

Run: `npm test -- transcript` → Expected: PASS.
Run: `npm run typecheck` → Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/transcript.ts src/transcript.test.ts
git commit -m "feat: transcript provider calls with key failover"
```

---

### Task 3: Handler with the KV cache

**Files:**

- Modify: `src/transcript.ts`
- Modify: `src/transcript.test.ts`

**Interfaces:**

- Consumes: everything from Tasks 1 and 2.
- Produces:
  `interface TranscriptStore { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl: number }): Promise<void> }`,
  `interface TranscriptReply { status: number; body: unknown }`,
  `handleTranscript(videoId: string, keys: string[], store: TranscriptStore, apiFetch: ApiFetch): Promise<TranscriptReply>`.

- [ ] **Step 1: Write the failing test**

Append to `src/transcript.test.ts`:

```ts
import { handleTranscript, TRANSCRIPT_EMPTY_TTL, TRANSCRIPT_JOB_TTL, type TranscriptStore } from './transcript';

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
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npm test -- transcript`
Expected: FAIL — `handleTranscript is not a function`.

- [ ] **Step 3: Write the implementation**

Append to `src/transcript.ts`:

```ts
import type { TranscriptResult } from './types';

/** The slice of KVNamespace this module needs, so the tests can use a Map. */
export interface TranscriptStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl: number }): Promise<void>;
}

export interface TranscriptReply {
  status: number;
  body: unknown;
}

function store200(videoId: string, lang: string, segments: TranscriptSegment[]): TranscriptResult {
  return { videoId, lang, segments };
}

async function persist(videoId: string, outcome: TranscriptOutcome, store: TranscriptStore): Promise<TranscriptReply> {
  switch (outcome.kind) {
    case 'ok': {
      const body = store200(videoId, outcome.lang, outcome.segments);
      // No expiry: the text of a video does not change, so each video costs one request for ever.
      await store.put(transcriptCacheKey(videoId), JSON.stringify(body));
      return { status: 200, body };
    }
    case 'empty': {
      const body = store200(videoId, '', []);
      await store.put(transcriptCacheKey(videoId), JSON.stringify(body), { expirationTtl: TRANSCRIPT_EMPTY_TTL });
      return { status: 200, body };
    }
    case 'pending': {
      // Caching a pending answer would leave this video without a transcript for ever.
      if (outcome.jobId) {
        await store.put(jobCacheKey(videoId), outcome.jobId, { expirationTtl: TRANSCRIPT_JOB_TTL });
      }
      return { status: 202, body: { status: 'pending', retryAfter: TRANSCRIPT_RETRY_AFTER } };
    }
    case 'quota':
      return { status: 429, body: { error: 'Transcript quota exhausted' } };
    default:
      return { status: outcome.status, body: { error: 'Transcript failed' } };
  }
}

export async function handleTranscript(
  videoId: string,
  keys: string[],
  store: TranscriptStore,
  apiFetch: ApiFetch,
): Promise<TranscriptReply> {
  const cached = await store.get(transcriptCacheKey(videoId));
  if (cached) return { status: 200, body: JSON.parse(cached) };

  if (keys.length === 0) return { status: 503, body: { error: 'Transcript unavailable' } };

  // A job id left over from a previous call means this video is already being prepared. The stale
  // job key is left to expire on its own: once the transcript is cached the lookup above wins.
  const jobId = await store.get(jobCacheKey(videoId));
  const outcome = jobId
    ? await fetchJob(jobId, keys, apiFetch)
    : await fetchTranscript(videoId, keys, apiFetch);

  return persist(videoId, outcome, store);
}
```

- [ ] **Step 4: Run the tests and the type check**

Run: `npm test` → Expected: PASS, the whole suite.
Run: `npm run typecheck` → Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/transcript.ts src/transcript.test.ts
git commit -m "feat: transcript handler with permanent KV cache"
```

---

### Task 4: Route and bindings

**Files:**

- Modify: `src/index.ts` (insert the branch after the `/youtube/import` block, currently line 372)
- Modify: `src/types.ts` (`Env`)
- Modify: `wrangler.toml`

**Interfaces:**

- Consumes: `handleTranscript`, `parseApiKeys`, `liveFetch` from Tasks 1–3.
- Produces: the public contract `GET /transcript?videoId=<id>`.

- [ ] **Step 1: Extend `Env`**

In `src/types.ts`, inside the `Env` interface:

```ts
  /** Comma-separated list, tried in order. Absent means the endpoint answers 503. */
  TRANSCRIPT_API_KEYS?: string;
  TRANSCRIPTS: KVNamespace;
```

- [ ] **Step 2: Add the route**

In `src/index.ts`, add to the imports at the top:

```ts
import { handleTranscript, parseApiKeys, liveFetch } from './transcript';
```

Then insert, immediately after the closing brace of the `if (url.pathname === '/youtube/import')` block and **before** the `const cacheTtl = ...` line:

```ts
    // Deliberately ahead of the generic pipeline below: that one caches in caches.default and
    // answers 200 for everything, while this endpoint has its own KV cache and needs 202/429/503.
    if (url.pathname === '/transcript') {
      const videoId = (url.searchParams.get('videoId') || '').trim();
      if (!videoId) return errorResponse('Missing videoId parameter', 400, cors);

      const reply = await handleTranscript(
        videoId,
        parseApiKeys(env.TRANSCRIPT_API_KEYS),
        env.TRANSCRIPTS,
        liveFetch,
      );
      return json(reply.body, reply.status, cors);
    }
```

If `tsc` rejects `env.TRANSCRIPTS` against `TranscriptStore`, pass
`env.TRANSCRIPTS as unknown as TranscriptStore` and import the type — do not widen the
interface to the full `KVNamespace`, which would drag miniflare into the tests.

- [ ] **Step 3: Declare the KV binding**

Append to `wrangler.toml` (leave `id` as the placeholder for now; Task 5 fills it in):

```toml
[[kv_namespaces]]
binding = "TRANSCRIPTS"
id = "REPLACE_WITH_NAMESPACE_ID"
```

- [ ] **Step 4: Verify**

Run: `npm run typecheck` → Expected: no errors.
Run: `npm test` → Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/index.ts src/types.ts wrangler.toml
git commit -m "feat: expose GET /transcript"
```

---

### Task 5: Deploy and verify in production

This task needs the account owner: it creates a namespace and stores a secret.

**Files:**

- Modify: `wrangler.toml` (real namespace id)

- [ ] **Step 1: Create the KV namespace**

```bash
npx wrangler kv namespace create TRANSCRIPTS
```

Copy the `id` it prints into `wrangler.toml`, replacing `REPLACE_WITH_NAMESPACE_ID`.

- [ ] **Step 2: Store the key**

```bash
npx wrangler secret put TRANSCRIPT_API_KEYS
```

Interactive: the key is typed at the prompt and never appears in a file, a command line, or a
chat. One key today; several are pasted comma-separated with no spaces.

- [ ] **Step 3: Deploy**

```bash
./scripts/deploy.sh
```

- [ ] **Step 4: Verify against production, not locally**

`npm run dev` serves this repo, but the frontend's `dev:worker` script runs a stale copy;
only the deployed worker proves the contract.

```bash
# a short video with subtitles → 200 and segments in seconds
curl -s "https://tube-too-proxy.<subdomain>.workers.dev/transcript?videoId=dQw4w9WgXcQ" | head -c 400
# the same video again → identical answer, now served from KV
# a long video (over ~20 minutes) → 202 {"status":"pending","retryAfter":5}, then 200 on a retry
# missing parameter → 400
curl -s -o /dev/null -w '%{http_code}\n' "https://tube-too-proxy.<subdomain>.workers.dev/transcript"
```

Check the first segment of a known video against the subtitles shown on YouTube: a
milliseconds-to-seconds mistake shifts every line by a factor of 1000 without failing anything.

- [ ] **Step 5: Commit**

```bash
git add wrangler.toml
git commit -m "chore: bind the transcripts KV namespace"
```

---

## Handoff to the frontend

Only once Step 4 above passes: the frontend plan lives in the public repo at
`docs/plans/2026-08-29-video-transcript.md`. Netlify publishes on every push to `main`, so
merging the frontend first would put a broken tab live.
