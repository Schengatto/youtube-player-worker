import { describe, it, expect, vi } from 'vitest';
import {
  secondsToIso,
  idsMissingDuration,
  chunkIds,
  applyDurations,
  withDurations,
  DURATION_BATCH_SIZE,
} from './duration';
import { RECENT_MAX_CHANNELS, RECENT_MAX_VIDEOS } from './recent';
import type { Video } from './types';

function video(videoId: string, duration?: string): Video {
  return { title: videoId, videoId, thumbnail: '', channel: 'c', duration };
}

describe('secondsToIso', () => {
  it('converts whole minutes and seconds', () => {
    expect(secondsToIso(330)).toBe('PT5M30S');
  });

  it('converts durations past an hour', () => {
    expect(secondsToIso(3723)).toBe('PT1H2M3S');
  });

  it('omits the parts that are zero', () => {
    expect(secondsToIso(3600)).toBe('PT1H');
    expect(secondsToIso(60)).toBe('PT1M');
    expect(secondsToIso(45)).toBe('PT45S');
    expect(secondsToIso(3660)).toBe('PT1H1M');
  });

  it('treats the -1 the fallback API returns for live streams as no duration', () => {
    expect(secondsToIso(-1)).toBeUndefined();
  });

  it('treats zero and missing values as no duration', () => {
    expect(secondsToIso(0)).toBeUndefined();
    expect(secondsToIso(undefined)).toBeUndefined();
    expect(secondsToIso(NaN)).toBeUndefined();
  });

  it('produces a value the frontend ISO 8601 parser accepts', () => {
    expect(secondsToIso(330)).toMatch(/^PT(\d+H)?(\d+M)?(\d+S)?$/);
  });
});

describe('idsMissingDuration', () => {
  it('returns only the videos without a duration', () => {
    expect(idsMissingDuration([video('a', 'PT1M'), video('b'), video('c')])).toEqual(['b', 'c']);
  });

  it('deduplicates repeated ids', () => {
    expect(idsMissingDuration([video('b'), video('b')])).toEqual(['b']);
  });

  it('returns nothing when every video already carries a duration', () => {
    expect(idsMissingDuration([video('a', 'PT1M')])).toEqual([]);
  });
});

describe('chunkIds', () => {
  it('keeps a single batch under the limit', () => {
    expect(chunkIds(['a', 'b'])).toEqual([['a', 'b']]);
  });

  it('splits on the YouTube videos.list limit of 50 ids', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `v${i}`);
    const chunks = chunkIds(ids);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toHaveLength(50);
    expect(chunks[1]).toHaveLength(10);
  });

  it('returns nothing for an empty list', () => {
    expect(chunkIds([])).toEqual([]);
  });
});

describe('applyDurations', () => {
  it('fills in the missing durations', () => {
    const videos = [video('a'), video('b')];
    applyDurations(videos, new Map([['a', 'PT1M']]));
    expect(videos[0]!.duration).toBe('PT1M');
    expect(videos[1]!.duration).toBeUndefined();
  });

  it('does not overwrite a duration the fallback API already provided', () => {
    const videos = [video('a', 'PT9M')];
    applyDurations(videos, new Map([['a', 'PT1M']]));
    expect(videos[0]!.duration).toBe('PT9M');
  });
});

describe('withDurations', () => {
  it('does not spend a subrequest when every video already has a duration', async () => {
    const fetchDurations = vi.fn();
    await withDurations([video('a', 'PT1M')], fetchDurations);
    expect(fetchDurations).not.toHaveBeenCalled();
  });

  it('asks only for the videos that are missing one', async () => {
    const fetchDurations = vi.fn().mockResolvedValue(new Map([['b', 'PT2M']]));
    const videos = [video('a', 'PT1M'), video('b')];

    await withDurations(videos, fetchDurations);

    expect(fetchDurations).toHaveBeenCalledWith(['b']);
    expect(videos[1]!.duration).toBe('PT2M');
  });

  it('returns the videos unenriched when the lookup fails', async () => {
    const fetchDurations = vi.fn().mockRejectedValue(new Error('YouTube API 403'));
    const videos = [video('a')];

    await expect(withDurations(videos, fetchDurations)).resolves.toBe(videos);
    expect(videos[0]!.duration).toBeUndefined();
  });
});

describe('subrequest budget', () => {
  /**
   * A worker invocation may issue 50 subrequests. The weekly feed spends one per channel, two
   * when the channel falls back, and the duration lookup runs once over the merged list rather
   * than once per channel, so it costs a batch per 50 videos on top.
   */
  it('keeps the weekly feed under the Cloudflare cap', () => {
    const feedCost = RECENT_MAX_CHANNELS * 2;
    const durationCost = Math.ceil(RECENT_MAX_VIDEOS / DURATION_BATCH_SIZE);
    expect(feedCost + durationCost).toBeLessThanOrEqual(44);
  });
});
