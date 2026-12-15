import { isVideoId, readCachedJson, transcriptCacheKey, type TranscriptReply, type TranscriptStore } from './transcript';
import { ALWAYS_ADMIT, RATE_LIMITED_REPLY, type Admission } from './rate-limit';
import {
  SUMMARY_CHUNK_CHARS,
  SUMMARY_MAX_CHARS,
  SUMMARY_MAX_CHUNKS,
  SUMMARY_MAX_TOKENS,
  SUMMARY_MODEL,
  buildMessages,
  chunkText,
  isSummaryLang,
  readSummaryOutput,
  summaryCacheKey,
  type AiMessage,
  type SummaryLang,
} from './summary-text';

export interface SummaryAi {
  run(model: string, input: { messages: AiMessage[]; max_completion_tokens: number }): Promise<unknown>;
}

const NO_TRANSCRIPT: TranscriptReply = { status: 409, body: { reason: 'no-transcript' } };
const AI_UNAVAILABLE: TranscriptReply = { status: 503, body: { reason: 'ai-unavailable' } };

async function readTranscriptText(videoId: string, store: TranscriptStore): Promise<string> {
  const transcript = await readCachedJson(store, transcriptCacheKey(videoId));
  const segments = (transcript as { segments?: unknown } | null)?.segments;
  if (!Array.isArray(segments)) return '';

  return segments
    .map(segment => (segment as { text?: unknown } | null)?.text)
    .filter((text): text is string => typeof text === 'string')
    .join(' ')
    .trim();
}

async function runModel(ai: SummaryAi, text: string, lang: SummaryLang, mode: 'part' | 'final'): Promise<string | null> {
  try {
    const output = await ai.run(SUMMARY_MODEL, {
      messages: buildMessages(text, lang, mode),
      max_completion_tokens: SUMMARY_MAX_TOKENS,
    });
    return readSummaryOutput(output);
  } catch {
    return null;
  }
}

async function summarizeChunks(chunks: string[], lang: SummaryLang, ai: SummaryAi): Promise<string | null> {
  if (chunks.length === 1) return runModel(ai, chunks[0]!, lang, 'final');

  const partSummaries: string[] = [];
  for (const chunk of chunks) {
    const part = await runModel(ai, chunk, lang, 'part');
    if (!part) return null;
    partSummaries.push(part);
  }
  return runModel(ai, partSummaries.join('\n\n'), lang, 'final');
}

export async function handleSummary(
  videoId: string,
  lang: string,
  store: TranscriptStore,
  ai: SummaryAi,
  admit: Admission = ALWAYS_ADMIT,
): Promise<TranscriptReply> {
  if (!isVideoId(videoId) || !isSummaryLang(lang)) {
    return { status: 400, body: { error: 'Invalid videoId or lang parameter' } };
  }

  const cacheKey = summaryCacheKey(videoId, lang);
  const cached = await readCachedJson(store, cacheKey);
  if (cached) return { status: 200, body: cached };

  const text = await readTranscriptText(videoId, store);
  if (!text) return NO_TRANSCRIPT;

  const chunks = chunkText(text, SUMMARY_CHUNK_CHARS);
  if (chunks.length > SUMMARY_MAX_CHUNKS) return AI_UNAVAILABLE;

  if (!(await admit())) return RATE_LIMITED_REPLY;

  const summary = await summarizeChunks(chunks, lang, ai);
  if (!summary) return AI_UNAVAILABLE;

  const body = { videoId, lang, summary: summary.slice(0, SUMMARY_MAX_CHARS) };
  await store.put(cacheKey, JSON.stringify(body)).catch(() => undefined);
  return { status: 200, body };
}
