import { fetchTranscript, fetchJob, type ApiFetch, type TranscriptOutcome } from './transcript-provider';
import { ALWAYS_ADMIT, RATE_LIMITED_REPLY, type Admission } from './rate-limit';
import type { TranscriptResult } from './types';

export const TRANSCRIPT_EMPTY_TTL = 7 * 24 * 3600;
export const TRANSCRIPT_JOB_TTL = 1800;
export const TRANSCRIPT_FAILED_JOB_TTL = 60;
export const TRANSCRIPT_RETRY_AFTER = 5;

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export interface TranscriptStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl: number }): Promise<void>;
}

export interface TranscriptReply {
  status: number;
  body: unknown;
}

export function isVideoId(value: string): boolean {
  return VIDEO_ID_PATTERN.test(value);
}

export function parseApiKeys(raw: string | undefined): string[] {
  return (raw || '').split(',').map(key => key.trim()).filter(Boolean);
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function readCachedJson(store: TranscriptStore, key: string): Promise<object | null> {
  const raw = await store.get(key);
  if (!raw) return null;

  const parsed = parseJson(raw);
  return typeof parsed === 'object' ? parsed : null;
}

export function transcriptCacheKey(videoId: string): string {
  return `t:${videoId}`;
}

export function jobCacheKey(videoId: string): string {
  return `job:${videoId}`;
}

async function persist(videoId: string, outcome: TranscriptOutcome, store: TranscriptStore): Promise<TranscriptReply> {
  switch (outcome.kind) {
    case 'ok': {
      const body: TranscriptResult = { videoId, lang: outcome.lang, segments: outcome.segments };
      await store.put(transcriptCacheKey(videoId), JSON.stringify(body));
      return { status: 200, body };
    }
    case 'empty': {
      const body: TranscriptResult = { videoId, lang: '', segments: [] };
      await store.put(transcriptCacheKey(videoId), JSON.stringify(body), { expirationTtl: TRANSCRIPT_EMPTY_TTL });
      return { status: 200, body };
    }
    case 'pending': {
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
  admit: Admission = ALWAYS_ADMIT,
): Promise<TranscriptReply> {
  const cached = await readCachedJson(store, transcriptCacheKey(videoId));
  if (cached) return { status: 200, body: cached };

  if (keys.length === 0) return { status: 503, body: { error: 'Transcript unavailable' } };

  const jobId = await store.get(jobCacheKey(videoId));
  if (!jobId) {
    if (!(await admit())) return RATE_LIMITED_REPLY;
    return persist(videoId, await fetchTranscript(videoId, keys, apiFetch), store);
  }

  const outcome = await fetchJob(jobId, keys, apiFetch);
  if (outcome.kind === 'error') {
    await store.put(jobCacheKey(videoId), jobId, { expirationTtl: TRANSCRIPT_FAILED_JOB_TTL });
  }
  return persist(videoId, outcome, store);
}
