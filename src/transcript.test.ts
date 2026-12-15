import { describe, it, expect } from 'vitest';
import { parseApiKeys, transcriptCacheKey, jobCacheKey, isVideoId } from './transcript';

describe('parseApiKeys', () => {
  it('returns an empty list when the secret is not configured', () => {
    expect(parseApiKeys(undefined)).toEqual([]);
    expect(parseApiKeys('')).toEqual([]);
  });

  it('reads a single key, which is the configuration in use today', () => {
    expect(parseApiKeys('abc')).toEqual(['abc']);
  });

  it('splits several keys and trims the padding around them', () => {
    expect(parseApiKeys(' abc , def ')).toEqual(['abc', 'def']);
  });

  it('drops empty entries left by a trailing or doubled comma', () => {
    expect(parseApiKeys('abc,,def,')).toEqual(['abc', 'def']);
  });
});

describe('cache keys', () => {
  it('namespaces transcripts and jobs apart for the same video', () => {
    expect(transcriptCacheKey('abc')).toBe('t:abc');
    expect(jobCacheKey('abc')).toBe('job:abc');
  });
});

describe('isVideoId', () => {
  it('accepts an eleven character YouTube id', () => {
    expect(isVideoId('dQw4w9WgXcQ')).toBe(true);
    expect(isVideoId('a-_B1c2D3e4')).toBe(true);
  });

  it('rejects an empty value and ids of the wrong length', () => {
    expect(isVideoId('')).toBe(false);
    expect(isVideoId('abc')).toBe(false);
    expect(isVideoId('dQw4w9WgXcQx')).toBe(false);
  });

  it('rejects characters that could alter a cache key or a provider url', () => {
    expect(isVideoId('dQw4w9WgXc/')).toBe(false);
    expect(isVideoId('dQw4w9 WgXc')).toBe(false);
    expect(isVideoId('dQw4w9WgX?=')).toBe(false);
    expect(isVideoId('dQw4w9WgXc\n')).toBe(false);
  });
});
