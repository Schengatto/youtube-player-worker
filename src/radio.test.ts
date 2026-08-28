import { describe, it, expect } from 'vitest';
import type { Video } from './types';
import {
  parseRadioLimit,
  radioCacheKey,
  parseSimilar,
  parseCanonicalTrack,
  resolveVideos,
  RADIO_DEFAULT_LIMIT,
  RADIO_MAX_LIMIT,
} from './radio';

function video(videoId: string): Video {
  return {
    title: `title-${videoId}`,
    videoId,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    channel: 'Channel',
  };
}

function similarPayload(tracks: { name: string; artist: string }[]) {
  return {
    similartracks: {
      track: tracks.map(t => ({ name: t.name, artist: { name: t.artist } })),
    },
  };
}

describe('parseRadioLimit', () => {
  it('defaults when the parameter is missing', () => {
    expect(parseRadioLimit(null)).toBe(RADIO_DEFAULT_LIMIT);
  });

  it('defaults when the parameter is not a number', () => {
    expect(parseRadioLimit('many')).toBe(RADIO_DEFAULT_LIMIT);
  });

  it('keeps a value inside the range', () => {
    expect(parseRadioLimit('5')).toBe(5);
  });

  it('caps at the maximum', () => {
    expect(parseRadioLimit('99')).toBe(RADIO_MAX_LIMIT);
  });

  it('raises a non-positive value to one', () => {
    expect(parseRadioLimit('0')).toBe(1);
  });
});

describe('radioCacheKey', () => {
  it('ignores case and surrounding spaces so equivalent seeds share a cache entry', () => {
    expect(radioCacheKey({ artist: ' Daft Punk ', track: 'Da Funk' }, 12))
      .toBe(radioCacheKey({ artist: 'daft punk', track: ' DA FUNK' }, 12));
  });

  it('separates seeds that differ only by limit', () => {
    const seed = { artist: 'Daft Punk', track: 'Da Funk' };
    expect(radioCacheKey(seed, 12)).not.toBe(radioCacheKey(seed, 20));
  });

  it('separates an artist-less seed from one with an artist', () => {
    expect(radioCacheKey({ track: 'Da Funk' }, 12))
      .not.toBe(radioCacheKey({ artist: 'Daft Punk', track: 'Da Funk' }, 12));
  });
});

describe('parseSimilar', () => {
  it('reads artist and track out of the response', () => {
    const payload = similarPayload([
      { name: 'Around the World', artist: 'Daft Punk' },
      { name: 'Music Sounds Better with You', artist: 'Stardust' },
    ]);

    expect(parseSimilar(payload, 10)).toEqual([
      { artist: 'Daft Punk', track: 'Around the World' },
      { artist: 'Stardust', track: 'Music Sounds Better with You' },
    ]);
  });

  it('caps the list at the limit', () => {
    const payload = similarPayload([
      { name: 'One', artist: 'A' },
      { name: 'Two', artist: 'B' },
      { name: 'Three', artist: 'C' },
    ]);

    expect(parseSimilar(payload, 2)).toHaveLength(2);
  });

  it('drops entries missing a name or an artist', () => {
    const payload = {
      similartracks: {
        track: [
          { name: 'Good', artist: { name: 'A' } },
          { name: '', artist: { name: 'B' } },
          { name: 'No artist', artist: { name: '' } },
          { name: 'No artist object' },
        ],
      },
    };

    expect(parseSimilar(payload, 10)).toEqual([{ artist: 'A', track: 'Good' }]);
  });

  it('returns an empty list when nothing similar is known', () => {
    expect(parseSimilar({ similartracks: { track: [] } }, 10)).toEqual([]);
  });

  it('returns an empty list on an unexpected shape', () => {
    expect(parseSimilar({ error: 6, message: 'Track not found' }, 10)).toEqual([]);
  });

  it('accepts a single track returned as an object rather than an array', () => {
    const payload = { similartracks: { track: { name: 'Solo', artist: { name: 'A' } } } };
    expect(parseSimilar(payload, 10)).toEqual([{ artist: 'A', track: 'Solo' }]);
  });
});

describe('parseCanonicalTrack', () => {
  it('takes the first match of the search', () => {
    const payload = {
      results: {
        trackmatches: {
          track: [
            { name: 'Da Funk', artist: 'Daft Punk' },
            { name: 'Da Funk', artist: 'Cover Band' },
          ],
        },
      },
    };

    expect(parseCanonicalTrack(payload)).toEqual({ artist: 'Daft Punk', track: 'Da Funk' });
  });

  it('returns null when the search found nothing', () => {
    expect(parseCanonicalTrack({ results: { trackmatches: { track: [] } } })).toBeNull();
  });

  it('returns null on an unexpected shape', () => {
    expect(parseCanonicalTrack({ error: 6 })).toBeNull();
  });
});

describe('resolveVideos', () => {
  const seeds = [
    { artist: 'A', track: 'One' },
    { artist: 'B', track: 'Two' },
    { artist: 'C', track: 'Three' },
  ];

  it('keeps the order of the similar tracks', async () => {
    const resolved = await resolveVideos(seeds, async seed => video(seed.track));
    expect(resolved.map(v => v.videoId)).toEqual(['One', 'Two', 'Three']);
  });

  it('drops the tracks that could not be resolved', async () => {
    const resolved = await resolveVideos(seeds, async seed => (seed.track === 'Two' ? null : video(seed.track)));
    expect(resolved.map(v => v.videoId)).toEqual(['One', 'Three']);
  });

  it('drops a track whose resolution failed', async () => {
    const resolved = await resolveVideos(seeds, async seed => {
      if (seed.track === 'Two') throw new Error('Fallback API 500');
      return video(seed.track);
    });

    expect(resolved.map(v => v.videoId)).toEqual(['One', 'Three']);
  });

  it('keeps a video only once when two tracks resolve to it', async () => {
    const resolved = await resolveVideos(seeds, async () => video('same'));
    expect(resolved.map(v => v.videoId)).toEqual(['same']);
  });

  it('stays within the subrequest budget of a worker invocation', async () => {
    let calls = 0;
    const many = Array.from({ length: RADIO_MAX_LIMIT }, (_, i) => ({ artist: 'A', track: `t${i}` }));

    await resolveVideos(many, async seed => { calls++; return video(seed.track); });

    // One subrequest per track, plus the two the radio may spend on the seed itself.
    expect(calls + 2).toBeLessThan(50);
  });
});
