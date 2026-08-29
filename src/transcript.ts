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
