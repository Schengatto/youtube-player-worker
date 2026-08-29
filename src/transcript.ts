import type { TranscriptSegment, TranscriptResult } from './types';

const API_BASE = 'https://api.supadata.ai/v1/youtube/transcript';
/** Deliberately not under /youtube/: the provider serves job results from the generic path. */
const JOB_BASE = 'https://api.supadata.ai/v1/transcript';
const EXHAUSTED = new Set([402, 429]);

export type TranscriptOutcome =
  | { kind: 'ok'; lang: string; segments: TranscriptSegment[] }
  | { kind: 'empty' }
  | { kind: 'pending'; jobId?: string }
  | { kind: 'quota' }
  | { kind: 'error'; status: number };

export type ApiFetch = (url: string, key: string) => Promise<Response>;

export const liveFetch: ApiFetch = async (url, key) => {
  return fetch(url, {
    headers: { 'x-api-key': key },
  });
};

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

async function readBody(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function callWithFailover(
  url: string,
  keys: string[],
  apiFetch: ApiFetch,
): Promise<Response | 'exhausted' | null> {
  let lastResponse: Response | null = null;

  for (const key of keys) {
    let response: Response;
    try {
      response = await apiFetch(url, key);
    } catch {
      // An unreachable provider is not a usable response: try the next key, then fall through to
      // the 503 the callers return when no key produced one.
      continue;
    }
    lastResponse = response;
    if (!EXHAUSTED.has(response.status)) {
      return response;
    }
  }

  // If we got responses but all were exhausted, indicate that
  if (lastResponse && EXHAUSTED.has(lastResponse.status)) {
    return 'exhausted';
  }

  // Otherwise, no usable response
  return null;
}

function toOk(body: Record<string, unknown>): TranscriptOutcome {
  // Only a payload we can actually read may become 'empty', which is the one negative outcome that
  // gets cached: a changed or truncated shape must never be stored as "this video has no subtitles".
  if (!Array.isArray(body.content)) return { kind: 'error', status: 502 };

  const segments = mapSegments(body.content);
  if (segments.length === 0) return { kind: 'empty' };
  return { kind: 'ok', lang: typeof body.lang === 'string' ? body.lang : '', segments };
}

export async function fetchTranscript(
  videoId: string,
  keys: string[],
  apiFetch: ApiFetch,
): Promise<TranscriptOutcome> {
  const response = await callWithFailover(
    `${API_BASE}?videoId=${encodeURIComponent(videoId)}`,
    keys,
    apiFetch,
  );
  if (response === 'exhausted') return { kind: 'quota' };
  if (!response) return { kind: 'error', status: 503 };
  if (response.status === 206) return { kind: 'empty' };
  if (response.status === 202) {
    const body = await readBody(response);
    return typeof body.jobId === 'string'
      ? { kind: 'pending', jobId: body.jobId }
      : { kind: 'error', status: 502 };
  }
  if (!response.ok) return { kind: 'error', status: response.status };
  return toOk(await readBody(response));
}

export async function fetchJob(jobId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome> {
  const response = await callWithFailover(`${JOB_BASE}/${encodeURIComponent(jobId)}`, keys, apiFetch);
  if (response === 'exhausted') return { kind: 'quota' };
  if (!response) return { kind: 'error', status: 503 };
  // The provider drops a finished job after an hour: a 404 here means the wait is over, not that
  // the video has no transcript.
  if (response.status === 404) return { kind: 'error', status: 502 };
  if (!response.ok) return { kind: 'error', status: response.status };
  const body = await readBody(response);
  if (body.status === 'failed') return { kind: 'error', status: 502 };
  if (body.status !== 'completed') return { kind: 'pending' };
  return toOk(body);
}

/** The slice of KVNamespace this module needs, so the tests can use a Map. */
export interface TranscriptStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface TranscriptReply {
  status: number;
  body: unknown;
}

function toTranscriptResult(videoId: string, lang: string, segments: TranscriptSegment[]): TranscriptResult {
  return { videoId, lang, segments };
}

async function persist(videoId: string, outcome: TranscriptOutcome, store: TranscriptStore): Promise<TranscriptReply> {
  switch (outcome.kind) {
    case 'ok': {
      const body = toTranscriptResult(videoId, outcome.lang, outcome.segments);
      // No expiry: the text of a video does not change, so each video costs one request for ever.
      await store.put(transcriptCacheKey(videoId), JSON.stringify(body));
      return { status: 200, body };
    }
    case 'empty': {
      const body = toTranscriptResult(videoId, '', []);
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

  // A job id left over from a previous call means this video is already being prepared. A job that
  // succeeds or is still running leaves its key to expire on its own, since once the transcript is
  // cached the lookup above wins; a job that fails terminally is deleted below, or the video would
  // stay pinned to the failing job for the rest of the key's TTL.
  const jobId = await store.get(jobCacheKey(videoId));
  const outcome = jobId
    ? await fetchJob(jobId, keys, apiFetch)
    : await fetchTranscript(videoId, keys, apiFetch);

  // A job that ended badly would otherwise be re-read until its key expires, wedging the video for
  // half an hour: drop it so the next request starts a fresh transcript request.
  if (jobId && outcome.kind === 'error') await store.delete(jobCacheKey(videoId));

  return persist(videoId, outcome, store);
}
