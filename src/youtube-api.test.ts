import { describe, it, expect, afterEach, vi } from 'vitest';
import { getVideoDetails } from './youtube-api';

function stubResponse(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

function detailsItem(extra: Record<string, unknown> = {}) {
  return {
    items: [{
      id: 'abc',
      snippet: { title: 'T', channelTitle: 'C', channelId: 'UC1', description: 'D', thumbnails: {}, publishedAt: '2026-01-01T00:00:00Z', ...extra },
      statistics: { viewCount: '10', likeCount: '2', commentCount: '1' },
    }],
  };
}

describe('getVideoDetails', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports the category, which tells a song apart from any other video', async () => {
    stubResponse(detailsItem({ categoryId: '10' }));
    const details = await getVideoDetails('key', 'abc');
    expect(details?.categoryId).toBe('10');
  });

  it('leaves the category out when the response has none', async () => {
    stubResponse(detailsItem());
    const details = await getVideoDetails('key', 'abc');
    expect(details?.categoryId).toBeUndefined();
  });

  it('still reports the counts', async () => {
    stubResponse(detailsItem({ categoryId: '10' }));
    const details = await getVideoDetails('key', 'abc');
    expect(details).toMatchObject({ description: 'D', viewCount: '10', likeCount: '2', commentCount: '1' });
  });

  it('returns null when the video does not exist', async () => {
    stubResponse({ items: [] });
    expect(await getVideoDetails('key', 'missing')).toBeNull();
  });
});
