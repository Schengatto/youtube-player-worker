import { describe, it, expect } from 'vitest';
import type { Video } from './types';
import {
  parseChannelIds,
  parseDays,
  selectRecent,
  mapWithConcurrency,
  RECENT_MAX_CHANNELS,
  RECENT_DEFAULT_DAYS,
} from './recent';

function video(videoId: string, publishedAt?: string, channelId = 'UC0000000000000000000001'): Video {
  return {
    title: `title-${videoId}`,
    videoId,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    channel: 'Channel',
    channelId,
    publishedAt,
  };
}

describe('parseChannelIds', () => {
  it('splits, trims and drops empty entries', () => {
    expect(parseChannelIds(' UCaaa , UCbbb ,, UCccc ')).toEqual(['UCaaa', 'UCbbb', 'UCccc']);
  });

  it('removes duplicates keeping the first occurrence', () => {
    expect(parseChannelIds('UCaaa,UCbbb,UCaaa')).toEqual(['UCaaa', 'UCbbb']);
  });

  it('drops ids with characters outside the YouTube id alphabet', () => {
    expect(parseChannelIds('UCaaa,../etc/passwd,UC bbb,UC-ok_1')).toEqual(['UCaaa', 'UC-ok_1']);
  });

  it('caps the number of channels', () => {
    const ids = Array.from({ length: RECENT_MAX_CHANNELS + 20 }, (_, i) => `UC${i}`);
    expect(parseChannelIds(ids.join(','))).toHaveLength(RECENT_MAX_CHANNELS);
  });

  it('returns an empty list for an empty string', () => {
    expect(parseChannelIds('')).toEqual([]);
  });

  // A worker invocation gets 50 subrequests and a channel costs two of them when it falls
  // back, so accepting more channels than that makes the whole feed fail with a 500.
  // 25 channels was measured to fail against the deployed worker, hence the margin.
  it('caps the channels within the subrequest budget of one invocation', () => {
    expect(RECENT_MAX_CHANNELS * 2).toBeLessThanOrEqual(40);
  });
});

describe('parseDays', () => {
  it('defaults when missing or not a number', () => {
    expect(parseDays(null)).toBe(RECENT_DEFAULT_DAYS);
    expect(parseDays('abc')).toBe(RECENT_DEFAULT_DAYS);
  });

  it('accepts a value in range', () => {
    expect(parseDays('3')).toBe(3);
  });

  it('clamps out-of-range values', () => {
    expect(parseDays('0')).toBe(1);
    expect(parseDays('-5')).toBe(1);
    expect(parseDays('365')).toBe(30);
  });
});

describe('selectRecent', () => {
  const since = Date.parse('2026-08-21T00:00:00Z');

  it('keeps only videos published at or after the cutoff', () => {
    const result = selectRecent([
      [video('new', '2026-08-25T10:00:00Z'), video('old', '2026-08-01T10:00:00Z')],
    ], since, 10);

    expect(result.map(v => v.videoId)).toEqual(['new']);
  });

  it('includes a video published exactly at the cutoff', () => {
    const result = selectRecent([[video('edge', '2026-08-21T00:00:00Z')]], since, 10);
    expect(result.map(v => v.videoId)).toEqual(['edge']);
  });

  it('merges channels and sorts by publish date descending', () => {
    const result = selectRecent([
      [video('a', '2026-08-22T10:00:00Z')],
      [video('b', '2026-08-25T10:00:00Z')],
      [video('c', '2026-08-24T10:00:00Z')],
    ], since, 10);

    expect(result.map(v => v.videoId)).toEqual(['b', 'c', 'a']);
  });

  it('drops duplicate video ids across channels', () => {
    const result = selectRecent([
      [video('dup', '2026-08-25T10:00:00Z')],
      [video('dup', '2026-08-25T10:00:00Z')],
    ], since, 10);

    expect(result).toHaveLength(1);
  });

  it('drops videos with a missing or unparsable publish date', () => {
    const result = selectRecent([
      [video('no-date', undefined), video('bad-date', 'not-a-date'), video('ok', '2026-08-25T10:00:00Z')],
    ], since, 10);

    expect(result.map(v => v.videoId)).toEqual(['ok']);
  });

  it('caps the merged list to the limit', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      video(`v${i}`, new Date(since + (i + 1) * 60_000).toISOString()));

    expect(selectRecent([many], since, 10)).toHaveLength(10);
  });

  it('returns an empty list when there are no channels', () => {
    expect(selectRecent([], since, 10)).toEqual([]);
  });
});

describe('mapWithConcurrency', () => {
  it('preserves input order in the results', async () => {
    const result = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async n => n * 2);
    expect(result).toEqual([2, 4, 6, 8, 10]);
  });

  it('never runs more than the allowed number of tasks at once', async () => {
    let running = 0;
    let peak = 0;

    await mapWithConcurrency(Array.from({ length: 12 }, (_, i) => i), 3, async n => {
      running++;
      peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 1));
      running--;
      return n;
    });

    expect(peak).toBeLessThanOrEqual(3);
  });

  it('handles an empty input', async () => {
    expect(await mapWithConcurrency([], 4, async n => n)).toEqual([]);
  });
});
