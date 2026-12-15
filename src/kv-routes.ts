import { handleTranscript, isVideoId, parseApiKeys, type TranscriptReply } from './transcript';
import { handleSummary, type SummaryAi } from './summary';
import { liveFetch } from './transcript-provider';
import type { Env } from './types';

export async function routeTranscript(url: URL, env: Env): Promise<TranscriptReply> {
  const videoId = (url.searchParams.get('videoId') || '').trim();
  if (!videoId) return { status: 400, body: { error: 'Missing videoId parameter' } };
  if (!isVideoId(videoId)) return { status: 400, body: { error: 'Invalid videoId parameter' } };

  return handleTranscript(videoId, parseApiKeys(env.TRANSCRIPT_API_KEYS), env.TRANSCRIPTS, liveFetch);
}

export async function routeSummary(url: URL, env: Env): Promise<TranscriptReply> {
  const videoId = (url.searchParams.get('videoId') ?? '').trim();
  const lang = url.searchParams.get('lang') ?? '';

  return handleSummary(videoId, lang, env.TRANSCRIPTS, env.AI as unknown as SummaryAi);
}
