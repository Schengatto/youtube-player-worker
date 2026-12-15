import { describe, it, expect } from 'vitest';
import { admissionFor, RATE_LIMITED_REPLY } from './rate-limit';

describe('admissionFor', () => {
  it('admits everyone when the binding is not configured', async () => {
    expect(await admissionFor(undefined, 'summary:1.2.3.4')()).toBe(true);
  });

  it('asks the limiter with the given key and returns its verdict', async () => {
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };

    expect(await admissionFor(limiter, 'summary:1.2.3.4')()).toBe(false);
    expect(keys).toEqual(['summary:1.2.3.4']);
  });

  it('answers 429 with a fixed body', () => {
    expect(RATE_LIMITED_REPLY).toEqual({ status: 429, body: { error: 'Rate limit exceeded' } });
  });
});
