import type { TranscriptSegment } from './types';

const API_BASE = 'https://api.supadata.ai/v1/youtube/transcript';
const JOB_BASE = 'https://api.supadata.ai/v1/transcript';
const EXHAUSTED = new Set([402, 429]);

export type TranscriptOutcome =
  | { kind: 'ok'; lang: string; segments: TranscriptSegment[] }
  | { kind: 'empty' }
  | { kind: 'pending'; jobId?: string }
  | { kind: 'quota' }
  | { kind: 'error'; status: number };

export type ApiFetch = (url: string, key: string) => Promise<Response>;

export const liveFetch: ApiFetch = (url, key) => fetch(url, { headers: { 'x-api-key': key } });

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

async function callWithFailover(url: string, keys: string[], apiFetch: ApiFetch): Promise<Response | null> {
  let last: Response | null = null;
  for (const key of keys) {
    const response = await apiFetch(url, key).catch(() => null);
    if (!response) continue;
    last = response;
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
  if (!Array.isArray(body.content)) return { kind: 'error', status: 502 };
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

  if (!response.ok) return { kind: 'error', status: response.status === 404 ? 404 : 502 };
  return toOk(await readBody(response));
}

export async function fetchJob(jobId: string, keys: string[], apiFetch: ApiFetch): Promise<TranscriptOutcome> {
  const response = await callWithFailover(`${JOB_BASE}/${encodeURIComponent(jobId)}`, keys, apiFetch);
  if (!response) return { kind: 'error', status: 503 };
  if (EXHAUSTED.has(response.status)) return { kind: 'quota' };
  if (response.status === 404) return { kind: 'error', status: 502 };
  if (!response.ok) return { kind: 'error', status: 502 };

  const body = await readBody(response);
  if (body.status === 'failed') return { kind: 'error', status: 502 };
  if (body.status !== 'completed') return { kind: 'pending' };
  return toOk(body);
}
