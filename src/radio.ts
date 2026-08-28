import type { Video } from './types';
import { mapWithConcurrency } from './recent';

/**
 * A radio spends one subrequest per similar track, plus at most two on the seed
 * (the canonical lookup and the similar-tracks call), so the whole handler stays far
 * under the 50-subrequest cap of a worker invocation. See the budget test.
 */
export const RADIO_DEFAULT_LIMIT = 12;
export const RADIO_MAX_LIMIT = 20;
export const RADIO_CONCURRENCY = 8;

const LASTFM_BASE = 'https://ws.audioscrobbler.com/2.0/';

export interface TrackSeed {
  artist?: string;
  track: string;
}

export interface CanonicalSeed {
  artist: string;
  track: string;
}

export function parseRadioLimit(raw: string | null): number {
  const limit = parseInt(raw || '', 10);
  if (Number.isNaN(limit)) return RADIO_DEFAULT_LIMIT;
  return Math.min(Math.max(limit, 1), RADIO_MAX_LIMIT);
}

/** Seeds that differ only by case or padding name the same song, so they share a cache entry. */
export function radioCacheKey(seed: TrackSeed, limit: number): string {
  const artist = (seed.artist || '').trim().toLowerCase();
  const track = seed.track.trim().toLowerCase();
  return `${artist}|${track}|${limit}`;
}

/** Last.fm returns a bare object instead of an array when there is a single result. */
function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [value];
  return [];
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseSimilar(payload: unknown, limit: number): CanonicalSeed[] {
  const container = (payload as { similartracks?: { track?: unknown } })?.similartracks;
  const seeds: CanonicalSeed[] = [];

  for (const entry of asArray(container?.track)) {
    const item = entry as { name?: unknown; artist?: { name?: unknown } };
    const track = readString(item.name);
    const artist = readString(item.artist?.name);
    if (!track || !artist) continue;

    seeds.push({ artist, track });
    if (seeds.length >= limit) break;
  }

  return seeds;
}

/** The first search match, used to name the artist when the request came in without one. */
export function parseCanonicalTrack(payload: unknown): CanonicalSeed | null {
  const container = (payload as { results?: { trackmatches?: { track?: unknown } } })?.results?.trackmatches;
  const first = asArray(container?.track)[0] as { name?: unknown; artist?: unknown } | undefined;
  if (!first) return null;

  const track = readString(first.name);
  const artist = readString(first.artist);

  return track && artist ? { artist, track } : null;
}

/**
 * Turns the similar tracks into playable videos, keeping their order. A track that cannot be
 * resolved is simply left out: a shorter radio beats no radio at all.
 */
export async function resolveVideos(
  seeds: CanonicalSeed[],
  resolve: (seed: CanonicalSeed) => Promise<Video | null>,
): Promise<Video[]> {
  const resolved = await mapWithConcurrency(seeds, RADIO_CONCURRENCY, async seed => {
    try {
      return await resolve(seed);
    } catch {
      return null;
    }
  });

  const seen = new Set<string>();
  const videos: Video[] = [];

  for (const video of resolved) {
    if (!video || seen.has(video.videoId)) continue;
    seen.add(video.videoId);
    videos.push(video);
  }

  return videos;
}

async function lastfm(apiKey: string, method: string, params: Record<string, string>): Promise<unknown> {
  const query = new URLSearchParams({ ...params, method, api_key: apiKey, format: 'json' });
  const res = await fetch(`${LASTFM_BASE}?${query}`, {
    headers: { 'User-Agent': 'tube-too-proxy' },
  });
  if (!res.ok) throw new Error(`Last.fm ${res.status}`);
  return res.json();
}

/** Fills in the artist when the caller only knew the track name. */
export async function canonicalSeed(apiKey: string, seed: TrackSeed): Promise<CanonicalSeed | null> {
  if (seed.artist) return { artist: seed.artist, track: seed.track };

  const payload = await lastfm(apiKey, 'track.search', { track: seed.track, limit: '1' });
  return parseCanonicalTrack(payload);
}

export async function similarTracks(apiKey: string, seed: CanonicalSeed, limit: number): Promise<CanonicalSeed[]> {
  const payload = await lastfm(apiKey, 'track.getSimilar', {
    artist: seed.artist,
    track: seed.track,
    limit: String(limit),
    autocorrect: '1',
  });

  return parseSimilar(payload, limit);
}
