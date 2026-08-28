import type { Video } from './types';

/**
 * The two upstreams disagree on how they report a duration: the YouTube API returns ISO 8601
 * while the fallback API returns whole seconds. The app parses ISO 8601 only, so seconds are
 * converted here and both paths hand the client the same shape.
 *
 * YouTube accepts up to 50 ids per videos.list call, so a lookup over a merged feed costs one
 * subrequest per 50 videos rather than one per video.
 */
export const DURATION_BATCH_SIZE = 50;

export function secondsToIso(seconds: number | undefined): string | undefined {
  // The fallback API reports -1 for live streams, which have no duration to show.
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;

  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${secs ? `${secs}S` : ''}`;
}

export function idsMissingDuration(videos: Video[]): string[] {
  const seen = new Set<string>();

  for (const video of videos) {
    if (!video.duration && video.videoId) seen.add(video.videoId);
  }

  return [...seen];
}

export function chunkIds(ids: string[], size = DURATION_BATCH_SIZE): string[][] {
  const chunks: string[][] = [];

  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }

  return chunks;
}

export function applyDurations(videos: Video[], durations: Map<string, string>): Video[] {
  for (const video of videos) {
    if (video.duration) continue;
    const duration = durations.get(video.videoId);
    if (duration) video.duration = duration;
  }

  return videos;
}

/**
 * Only asks for the durations that are actually missing: the fallback path already carries them,
 * so a feed served from it spends no subrequest here. A failed lookup costs the badge, not the feed.
 */
export async function withDurations(
  videos: Video[],
  fetchDurations: (ids: string[]) => Promise<Map<string, string>>,
): Promise<Video[]> {
  const missing = idsMissingDuration(videos);
  if (missing.length === 0) return videos;

  try {
    applyDurations(videos, await fetchDurations(missing));
  } catch (err) {
    console.log(`Duration lookup failed (${err instanceof Error ? err.message : String(err)})`);
  }

  return videos;
}
