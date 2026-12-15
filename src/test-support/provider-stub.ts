import type { ApiFetch } from '../transcript-provider';

export function stub(...responses: Response[]): { fetch: ApiFetch; keysUsed: string[] } {
  const keysUsed: string[] = [];
  let call = 0;
  return {
    keysUsed,
    fetch: async (_url, key) => {
      keysUsed.push(key);
      return responses[Math.min(call++, responses.length - 1)]!;
    },
  };
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
