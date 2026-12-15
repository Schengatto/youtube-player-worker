export const TRANSCRIPT_EMPTY_TTL = 7 * 24 * 3600;
export const TRANSCRIPT_JOB_TTL = 1800;
export const TRANSCRIPT_RETRY_AFTER = 5;

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isVideoId(value: string): boolean {
  return VIDEO_ID_PATTERN.test(value);
}

export function parseApiKeys(raw: string | undefined): string[] {
  return (raw || '').split(',').map(key => key.trim()).filter(Boolean);
}

export function transcriptCacheKey(videoId: string): string {
  return `t:${videoId}`;
}

export function jobCacheKey(videoId: string): string {
  return `job:${videoId}`;
}
