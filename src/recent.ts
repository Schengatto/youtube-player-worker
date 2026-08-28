import type { Video } from './types';

/**
 * A worker invocation may issue 50 subrequests, and this feed spends one per channel, or
 * two when the channel falls back. Measured against the deployed worker, 24 channels on
 * the fallback path still pass and 25 already fail, so this keeps a margin under the cap.
 * The app splits longer lists of favorites over several requests.
 *
 * The duration lookup adds one subrequest per 50 videos of the merged list, not one per channel;
 * see the budget test in duration.test.ts. Raising this constant has to account for both.
 */
export const RECENT_MAX_CHANNELS = 20;
export const RECENT_PER_CHANNEL = 10;
export const RECENT_MAX_VIDEOS = 60;
export const RECENT_DEFAULT_DAYS = 7;
export const RECENT_MAX_DAYS = 30;
export const RECENT_CONCURRENCY = 8;

const CHANNEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function parseChannelIds(raw: string): string[] {
  const seen = new Set<string>();

  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!CHANNEL_ID_PATTERN.test(id)) continue;
    seen.add(id);
    if (seen.size >= RECENT_MAX_CHANNELS) break;
  }

  return [...seen];
}

export function parseDays(raw: string | null): number {
  const days = parseInt(raw || '', 10);
  if (Number.isNaN(days)) return RECENT_DEFAULT_DAYS;
  return Math.min(Math.max(days, 1), RECENT_MAX_DAYS);
}

export function selectRecent(lists: Video[][], since: number, limit: number): Video[] {
  const byId = new Map<string, { video: Video; publishedMs: number }>();

  for (const videos of lists) {
    for (const video of videos) {
      if (byId.has(video.videoId)) continue;
      const publishedMs = Date.parse(video.publishedAt || '');
      if (Number.isNaN(publishedMs) || publishedMs < since) continue;
      byId.set(video.videoId, { video, publishedMs });
    }
  }

  return [...byId.values()]
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .slice(0, limit)
    .map(entry => entry.video);
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  };

  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);

  return results;
}
