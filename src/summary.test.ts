import { describe, it, expect, vi } from 'vitest';
import { handleSummary, type SummaryAi } from './summary';
import { SUMMARY_CHUNK_CHARS, SUMMARY_MAX_CHARS, SUMMARY_MAX_CHUNKS, SUMMARY_MAX_TOKENS, SUMMARY_MODEL } from './summary-text';
import { memoryStore } from './test-support/memory-store';
import type { TranscriptSegment } from './types';

type Call = { model: string; input: Parameters<SummaryAi['run']>[1] };

function fakeAi(output: unknown = { response: 'Summary' }) {
  const calls: Call[] = [];
  const ai: SummaryAi = {
    run: async (model, input) => {
      calls.push({ model, input });
      return output;
    },
  };
  return { ai, calls };
}

const failingAi: SummaryAi = {
  run: async () => {
    throw new Error('model down');
  },
};

const cached = (segments: TranscriptSegment[]) =>
  memoryStore({ 't:dQw4w9WgXcQ': JSON.stringify({ videoId: 'dQw4w9WgXcQ', lang: 'en', segments }) });
const segment = { start: 0, dur: 1, text: 'hello world' };
const VIDEO = 'dQw4w9WgXcQ';

describe('handleSummary', () => {
  it('400 on an unsupported lang, without touching KV or AI', async () => {
    const { store } = cached([segment]);
    const get = vi.spyOn(store, 'get');
    const { ai, calls } = fakeAi();

    expect((await handleSummary(VIDEO, 'ru', store, ai)).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
  });

  it('400 on an invalid videoId, without touching KV or AI', async () => {
    const { store } = cached([segment]);
    const get = vi.spyOn(store, 'get');
    const { ai, calls } = fakeAi();

    expect((await handleSummary('../secret', 'it', store, ai)).status).toBe(400);
    expect((await handleSummary('', 'it', store, ai)).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
  });

  it('serves a cached summary without calling AI', async () => {
    const { store } = memoryStore({ [`s:v1:${VIDEO}:it`]: JSON.stringify({ videoId: VIDEO, lang: 'it', summary: 'S' }) });
    const { ai, calls } = fakeAi();
    const reply = await handleSummary(VIDEO, 'it', store, ai);
    expect(reply).toEqual({ status: 200, body: { videoId: VIDEO, lang: 'it', summary: 'S' } });
    expect(calls).toHaveLength(0);
  });

  it('409 when the transcript is not in KV', async () => {
    const { ai } = fakeAi();
    expect(await handleSummary(VIDEO, 'it', memoryStore().store, ai))
      .toEqual({ status: 409, body: { reason: 'no-transcript' } });
  });

  it('409 when the transcript has no segments', async () => {
    const { ai, calls } = fakeAi();
    expect((await handleSummary(VIDEO, 'it', cached([]).store, ai)).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('409 when the stored transcript is unreadable', async () => {
    const { ai } = fakeAi();
    const { store } = memoryStore({ [`t:${VIDEO}`]: 'not json' });
    expect((await handleSummary(VIDEO, 'it', store, ai)).status).toBe(409);
  });

  it('summarizes, answers 200 and caches under the versioned key', async () => {
    const { store, writes } = cached([segment]);
    const { ai, calls } = fakeAi();
    const reply = await handleSummary(VIDEO, 'it', store, ai);
    expect(reply).toEqual({ status: 200, body: { videoId: VIDEO, lang: 'it', summary: 'Summary' } });
    expect(calls[0]!.model).toBe(SUMMARY_MODEL);
    expect(writes).toEqual([{ key: `s:v1:${VIDEO}:it`, value: JSON.stringify(reply.body), ttl: undefined }]);
  });

  it('sends max_completion_tokens and not the deprecated max_tokens', async () => {
    const { ai, calls } = fakeAi();
    await handleSummary(VIDEO, 'it', cached([segment]).store, ai);
    expect(calls[0]!.input.max_completion_tokens).toBe(SUMMARY_MAX_TOKENS);
    expect(calls[0]!.input).not.toHaveProperty('max_tokens');
  });

  it('keeps the transcript out of the system message and inside the delimited user message', async () => {
    const { ai, calls } = fakeAi();
    await handleSummary(VIDEO, 'it', cached([segment]).store, ai);
    const [system, user] = calls[0]!.input.messages;
    expect(system!.content).not.toContain('hello world');
    expect(user!.content).toBe('<transcript>\nhello world\n</transcript>');
  });

  it('caps the stored summary length', async () => {
    const { store, writes } = cached([segment]);
    const { ai } = fakeAi({ response: 'x'.repeat(SUMMARY_MAX_CHARS + 500) });
    const reply = await handleSummary(VIDEO, 'it', store, ai);
    expect((reply.body as { summary: string }).summary).toHaveLength(SUMMARY_MAX_CHARS);
    expect(writes[0]!.value).toBe(JSON.stringify(reply.body));
  });

  it('503 and no cache write when the AI throws', async () => {
    const { store, writes } = cached([segment]);
    const reply = await handleSummary(VIDEO, 'it', store, failingAi);
    expect(reply).toEqual({ status: 503, body: { reason: 'ai-unavailable' } });
    expect(writes).toHaveLength(0);
  });

  it.each([
    ['empty', { response: '' }],
    ['truncated', { choices: [{ message: { content: 'Hi' }, finish_reason: 'length' }] }],
    ['think-prefixed', { response: '<think>plan</think>Hi' }],
  ])('503 and no cache write when the output is %s', async (_label, output) => {
    const { store, writes } = cached([segment]);
    const { ai } = fakeAi(output);
    expect(await handleSummary(VIDEO, 'it', store, ai)).toEqual({ status: 503, body: { reason: 'ai-unavailable' } });
    expect(writes).toHaveLength(0);
  });

  it('summarizes each part, then the parts, for a long transcript', async () => {
    const long = { start: 0, dur: 1, text: 'word '.repeat(SUMMARY_CHUNK_CHARS / 5 + 10) };
    const { ai, calls } = fakeAi();
    await handleSummary(VIDEO, 'it', cached([long]).store, ai);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.input.messages[1]!.content).toBe('<transcript>\nSummary\n\nSummary\n</transcript>');
  });

  it('503 without calling AI when the transcript needs more than SUMMARY_MAX_CHUNKS parts', async () => {
    const huge = { start: 0, dur: 1, text: 'word '.repeat((SUMMARY_CHUNK_CHARS / 5) * (SUMMARY_MAX_CHUNKS + 1)) };
    const { ai, calls } = fakeAi();
    expect((await handleSummary(VIDEO, 'it', cached([huge]).store, ai)).status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  it('treats a corrupt cached summary as a miss and summarizes again', async () => {
    const { store } = memoryStore({
      [`s:v1:${VIDEO}:it`]: '{broken',
      [`t:${VIDEO}`]: JSON.stringify({ videoId: VIDEO, lang: 'en', segments: [segment] }),
    });
    const { ai, calls } = fakeAi();

    expect((await handleSummary(VIDEO, 'it', store, ai)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('still answers 200 when the cache write fails', async () => {
    const { store } = cached([segment]);
    store.put = async () => {
      throw new Error('kv write limit');
    };
    const { ai } = fakeAi();

    const reply = await handleSummary(VIDEO, 'it', store, ai);

    expect(reply.status).toBe(200);
    expect((reply.body as { summary: string }).summary).toBe('Summary');
  });

  it('answers 429 without calling AI when the client is over the limit', async () => {
    const { ai, calls } = fakeAi();

    const reply = await handleSummary(VIDEO, 'it', cached([segment]).store, ai, async () => false);

    expect(reply).toEqual({ status: 429, body: { error: 'Rate limit exceeded' } });
    expect(calls).toHaveLength(0);
  });

  it('never consumes quota for a cached summary', async () => {
    const { store } = memoryStore({ [`s:v1:${VIDEO}:it`]: JSON.stringify({ videoId: VIDEO, lang: 'it', summary: 'S' }) });
    const admit = vi.fn(async () => false);

    expect((await handleSummary(VIDEO, 'it', store, fakeAi().ai, admit)).status).toBe(200);
    expect(admit).not.toHaveBeenCalled();
  });

  it('never consumes quota when there is no transcript', async () => {
    const admit = vi.fn(async () => true);

    expect((await handleSummary(VIDEO, 'it', memoryStore().store, fakeAi().ai, admit)).status).toBe(409);
    expect(admit).not.toHaveBeenCalled();
  });

  it('never needs the transcript provider: it reads KV only', async () => {
    const { ai } = fakeAi();
    const { store } = memoryStore();
    const get = vi.spyOn(store, 'get');
    await handleSummary(VIDEO, 'it', store, ai);
    expect(get.mock.calls.map(([key]) => key)).toEqual([`s:v1:${VIDEO}:it`, `t:${VIDEO}`]);
  });
});
