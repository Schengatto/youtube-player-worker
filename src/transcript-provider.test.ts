import { describe, it, expect } from 'vitest';
import { mapSegments } from './transcript-provider';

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
