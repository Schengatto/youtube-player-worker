import { describe, it, expect } from 'vitest';
import { mapSegments, fetchTranscript, fetchJob } from './transcript-provider';
import { stub, jsonResponse } from './test-support/provider-stub';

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

describe('fetchTranscript', () => {
  it('maps a successful payload', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({
      kind: 'ok',
      lang: 'it',
      segments: [{ start: 0, dur: 1, text: 'ciao' }],
    });
  });

  it('reports a video without subtitles as empty, not as an error', async () => {
    const { fetch } = stub(new Response(null, { status: 206 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'empty' });
  });

  it('treats a payload with no usable segment as empty', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: [] }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'empty' });
  });

  it('surfaces the job id of a long video', async () => {
    const { fetch } = stub(jsonResponse({ jobId: 'j-1' }, 202));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'pending', jobId: 'j-1' });
  });

  it('moves to the next key when the first one is exhausted', async () => {
    const { fetch, keysUsed } = stub(
      new Response(null, { status: 429 }),
      jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }),
    );
    const outcome = await fetchTranscript('abc', ['k1', 'k2'], fetch);
    expect(outcome.kind).toBe('ok');
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('moves on when a key is over its plan limit too', async () => {
    const { fetch, keysUsed } = stub(
      new Response(null, { status: 402 }),
      jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] }),
    );
    expect((await fetchTranscript('abc', ['k1', 'k2'], fetch)).kind).toBe('ok');
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('reports quota only once every key is exhausted', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 429 }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'quota' });
    expect(keysUsed).toEqual(['k1', 'k2']);
  });

  it('does not retry a single exhausted key, which is the configuration in use today', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 429 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'quota' });
    expect(keysUsed).toEqual(['k1']);
  });

  it('keeps a rejected key as an error rather than burning the other keys on it', async () => {
    const { fetch, keysUsed } = stub(new Response(null, { status: 401 }));
    expect(await fetchTranscript('abc', ['k1', 'k2'], fetch)).toEqual({ kind: 'error', status: 502 });
    expect(keysUsed).toEqual(['k1']);
  });

  it.each([403, 500, 503])('maps an upstream %i to 502', async status => {
    const { fetch } = stub(new Response(null, { status }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('keeps an upstream 404 as 404', async () => {
    const { fetch } = stub(new Response(null, { status: 404 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 404 });
  });

  it('refuses an unreadable payload instead of reporting the video as without subtitles', async () => {
    const { fetch } = stub(new Response('not json', { status: 200 }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('refuses a payload without a content list', async () => {
    const { fetch } = stub(jsonResponse({ lang: 'it', content: 'testo intero' }));
    expect(await fetchTranscript('abc', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('moves to the next key when the provider is unreachable', async () => {
    const keysUsed: string[] = [];
    const outcome = await fetchTranscript('abc', ['k1', 'k2'], async (_url, key) => {
      keysUsed.push(key);
      if (key === 'k1') throw new TypeError('network down');
      return jsonResponse({ lang: 'it', content: [{ text: 'ciao', offset: 0, duration: 1000 }] });
    });
    expect(keysUsed).toEqual(['k1', 'k2']);
    expect(outcome).toMatchObject({ kind: 'ok', lang: 'it' });
  });

  it('answers 503 when every key fails to reach the provider', async () => {
    const unreachable = async () => {
      throw new TypeError('network down');
    };
    expect(await fetchTranscript('abc', ['k1', 'k2'], unreachable)).toEqual({ kind: 'error', status: 503 });
  });

  it('answers 503 when there is no key to try', async () => {
    const { fetch } = stub(new Response(null, { status: 200 }));
    expect(await fetchTranscript('abc', [], fetch)).toEqual({ kind: 'error', status: 503 });
  });

  it('only ever calls the YouTube-specific endpoint, never the universal one', async () => {
    const urls: string[] = [];
    await fetchTranscript('abc', ['k1'], async url => {
      urls.push(url);
      return new Response(null, { status: 206 });
    });
    expect(urls).toEqual(['https://api.supadata.ai/v1/youtube/transcript?videoId=abc']);
  });
});

describe('fetchJob', () => {
  it('returns the transcript once the job is complete', async () => {
    const { fetch } = stub(jsonResponse({
      status: 'completed',
      lang: 'it',
      content: [{ text: 'ciao', offset: 2000, duration: 1000 }],
    }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({
      kind: 'ok',
      lang: 'it',
      segments: [{ start: 2, dur: 1, text: 'ciao' }],
    });
  });

  it('stays pending while the job is queued or active', async () => {
    const { fetch } = stub(jsonResponse({ status: 'active' }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'pending' });
  });

  it('turns a failed job into an error so the client stops waiting', async () => {
    const { fetch } = stub(jsonResponse({ status: 'failed' }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it.each([401, 403, 500])('maps an upstream %i on a job to 502', async status => {
    const { fetch } = stub(new Response(null, { status }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('turns an expired job into an error rather than an endless wait', async () => {
    const { fetch } = stub(new Response(null, { status: 404 }));
    expect(await fetchJob('j-1', ['k1'], fetch)).toEqual({ kind: 'error', status: 502 });
  });

  it('polls the generic job endpoint, where the provider serves job results', async () => {
    const urls: string[] = [];
    await fetchJob('j-1', ['k1'], async url => {
      urls.push(url);
      return jsonResponse({ status: 'active' });
    });
    expect(urls).toEqual(['https://api.supadata.ai/v1/transcript/j-1']);
  });
});
