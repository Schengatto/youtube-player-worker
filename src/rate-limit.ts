export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type Admission = () => Promise<boolean>;

export const ALWAYS_ADMIT: Admission = async () => true;

export const RATE_LIMITED_REPLY = { status: 429, body: { error: 'Rate limit exceeded' } };

export function admissionFor(limiter: RateLimiter | undefined, key: string): Admission {
  if (!limiter) return ALWAYS_ADMIT;
  return async () => (await limiter.limit({ key })).success;
}
