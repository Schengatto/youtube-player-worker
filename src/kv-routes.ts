import { handleTranscript, isVideoId, parseApiKeys, type TranscriptReply } from './transcript';
import { handleSummary, type SummaryAi } from './summary';
import { admissionFor } from './rate-limit';
import { liveFetch } from './transcript-provider';
import type { Env } from './types';

const INTERNAL_ERROR: TranscriptReply = { status: 500, body: { error: 'Internal server error' } };

export async function routeTranscript(url: URL, env: Env, clientIp = 'unknown'): Promise<TranscriptReply> {
  const videoId = (url.searchParams.get('videoId') || '').trim();
  if (!videoId) return { status: 400, body: { error: 'Missing videoId parameter' } };
  if (!isVideoId(videoId)) return { status: 400, body: { error: 'Invalid videoId parameter' } };

  const admit = admissionFor(env.SUMMARY_RATE_LIMITER, `transcript:${clientIp}`);
  return handleTranscript(videoId, parseApiKeys(env.TRANSCRIPT_API_KEYS), env.TRANSCRIPTS, liveFetch, admit);
}

export async function routeSummary(url: URL, env: Env, clientIp = 'unknown'): Promise<TranscriptReply> {
  const videoId = (url.searchParams.get('videoId') ?? '').trim();
  const lang = url.searchParams.get('lang') ?? '';

  const admit = admissionFor(env.SUMMARY_RATE_LIMITER, `summary:${clientIp}`);
  return handleSummary(videoId, lang, env.TRANSCRIPTS, env.AI as unknown as SummaryAi, admit);
}

export async function answerKvRoute(url: URL, env: Env, clientIp: string): Promise<TranscriptReply> {
  try {
    return url.pathname === '/summary'
      ? await routeSummary(url, env, clientIp)
      : await routeTranscript(url, env, clientIp);
  } catch (err: unknown) {
    console.error('Worker error:', err);
    return INTERNAL_ERROR;
  }
}
