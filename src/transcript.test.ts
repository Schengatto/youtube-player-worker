import { describe, it, expect } from 'vitest';
import {
  parseApiKeys,
  mapSegments,
  transcriptCacheKey,
  jobCacheKey,
} from './transcript';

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

describe('mapSegments', () => {
  it('converts milliseconds to seconds', () => {
    expect(mapSegments([{ text: 'ciao', offset: 12000, duration: 3500 }]))
      .toEqual([{ start: 12, dur: 3.5, text: 'ciao' }]);
  });

  it('keeps the zero offset of the first segment', () => {
    expect(mapSegments([{ text: 'via', offset: 0, duration: 1000 }])[0]!.start).toBe(0);
  });

  it('returns an empty list when the payload is not an array', () => {
    expect(mapSegments(undefined)).toEqual([]);
    expect(mapSegments('testo intero')).toEqual([]);
  });

  it('skips entries without text instead of emitting empty lines', () => {
    expect(mapSegments([{ offset: 0, duration: 1000 }, { text: 'ok', offset: 1000, duration: 1000 }]))
      .toEqual([{ start: 1, dur: 1, text: 'ok' }]);
  });

  it('defaults missing numbers to zero rather than producing NaN', () => {
    expect(mapSegments([{ text: 'ok' }])).toEqual([{ start: 0, dur: 0, text: 'ok' }]);
  });
});

describe('cache keys', () => {
  it('namespaces transcripts and jobs apart for the same video', () => {
    expect(transcriptCacheKey('abc')).toBe('t:abc');
    expect(jobCacheKey('abc')).toBe('job:abc');
  });
});
