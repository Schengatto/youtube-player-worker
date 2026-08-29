import type { TranscriptSegment } from './types';

const API_BASE = 'https://api.asr.provider/transcript';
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
    const body = await response.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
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
    try {
      const response = await apiFetch(url, key);
      lastResponse = response;
      if (!EXHAUSTED.has(response.status)) {
        return response;
      }
    } catch {
      continue;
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
  if (!response.ok) {
    return { kind: 'error', status: response.status >= 500 ? 503 : response.status };
  }
  return toOk(await readBody(response));
}

export async function fetchJob(jobId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome> {
  const response = await callWithFailover(`${API_BASE}/${encodeURIComponent(jobId)}`, keys, apiFetch);
  if (response === 'exhausted') return { kind: 'quota' };
  if (!response) return { kind: 'error', status: 503 };
  // The provider drops a finished job after an hour: a 404 here means the wait is over, not that
  // the video has no transcript.
  if (response.status === 404) return { kind: 'error', status: 502 };
  if (!response.ok) {
    return { kind: 'error', status: response.status >= 500 ? 503 : response.status };
  }
  const body = await readBody(response);
  if (body.status === 'failed') return { kind: 'error', status: 502 };
  if (body.status !== 'completed') return { kind: 'pending' };
  return toOk(body);
}
