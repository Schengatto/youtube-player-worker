import type { Video, VideoDetails, VideoComment, SearchResult, CommentsResult } from './types';
import { secondsToIso } from './duration';

interface FallbackVideo {
  type?: string;
  url: string;
  title: string;
  thumbnail: string;
  uploaderName: string;
  uploaderUrl: string;
  uploaded?: number;
  isShort?: boolean;
  /** Whole seconds, and -1 on live streams. */
  duration?: number;
}

interface FallbackSearchResponse {
  items: FallbackVideo[];
  nextpage: string | null;
}

interface FallbackComment {
  author: string;
  thumbnail: string;
  commentText: string;
  commentedTime: string;
  likeCount: number;
}

interface FallbackCommentsResponse {
  comments: FallbackComment[];
  nextpage: string | null;
  disabled: boolean;
  commentCount: number;
}

function extractVideoId(url: string): string {
  const match = url.match(/[?&]v=([^&]+)/);
  return match ? match[1]! : url.replace(/^\/watch\?v=/, '');
}

function extractChannelId(url: string): string {
  return url.replace(/^\/channel\//, '');
}

function sanitizeThumbnail(thumbnail: string, videoId: string): string {
  if (!thumbnail.includes('i.ytimg.com')) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  return thumbnail;
}

function sanitizeUrl(url: string): string {
  const hostMatch = url.match(/[?&]host=([^&]+)/);
  if (!hostMatch) return url;
  const pathMatch = url.match(/^https?:\/\/[^/]+(\/[^?]+)/);
  if (!pathMatch) return url;
  return `https://${hostMatch[1]}${pathMatch[1]}`;
}

function mapVideo(item: FallbackVideo): Video {
  const videoId = extractVideoId(item.url);
  return {
    title: item.title,
    videoId,
    thumbnail: sanitizeThumbnail(item.thumbnail, videoId),
    channel: item.uploaderName,
    channelId: extractChannelId(item.uploaderUrl || ''),
    publishedAt: item.uploaded ? new Date(item.uploaded).toISOString() : '',
    duration: secondsToIso(item.duration),
  };
}

async function apiFetch(baseUrl: string, path: string): Promise<Response> {
  const res = await fetch(`${baseUrl}${path}`);
  if (!res.ok) throw new Error(`Fallback API ${res.status}`);
  return res;
}

export async function searchVideos(baseUrl: string, query: string, maxResults: number, pageToken?: string): Promise<SearchResult> {
  const params = new URLSearchParams({ q: query, filter: 'videos' });
  let path = `/search?${params}`;
  if (pageToken) path += `&nextpage=${encodeURIComponent(pageToken)}`;

  const res = await apiFetch(baseUrl, path);
  const data: FallbackSearchResponse = await res.json();

  const videos = (data.items || [])
    .filter(item => item.type === 'stream' && !item.isShort)
    .slice(0, maxResults)
    .map(mapVideo);

  return { videos, nextPageToken: data.nextpage || undefined };
}

export async function searchByChannel(baseUrl: string, channelId: string, maxResults: number, pageToken?: string): Promise<SearchResult> {
  let path: string;
  if (pageToken) {
    path = `/nextpage/channel/${channelId}?nextpage=${encodeURIComponent(pageToken)}`;
  } else {
    path = `/channel/${channelId}`;
  }

  const res = await apiFetch(baseUrl, path);
  const data = await res.json() as { relatedStreams?: FallbackVideo[]; nextpage?: string | null };
  const items: FallbackVideo[] = data.relatedStreams || [];

  const videos = items
    .slice(0, maxResults)
    .map(mapVideo);

  return { videos, nextPageToken: data.nextpage || undefined };
}

export async function getTrending(baseUrl: string, regionCode: string, maxResults: number): Promise<SearchResult> {
  const res = await apiFetch(baseUrl, `/trending?region=${regionCode}`);
  const data: FallbackVideo[] = await res.json();

  const videos = data
    .filter(item => !item.isShort)
    .slice(0, maxResults)
    .map(mapVideo);

  return { videos };
}

export async function getVideoDetails(baseUrl: string, videoId: string): Promise<VideoDetails | null> {
  try {
    const res = await apiFetch(baseUrl, `/comments/${videoId}`);
    const data: FallbackCommentsResponse = await res.json();
    return {
      description: '',
      viewCount: '0',
      likeCount: '0',
      commentCount: (data.commentCount ?? 0).toString(),
    };
  } catch {
    return null;
  }
}

export async function getVideoComments(baseUrl: string, videoId: string, _maxResults: number, pageToken?: string): Promise<CommentsResult> {
  let path: string;
  if (pageToken) {
    path = `/nextpage/comments/${videoId}?nextpage=${encodeURIComponent(pageToken)}`;
  } else {
    path = `/comments/${videoId}`;
  }

  const res = await apiFetch(baseUrl, path);
  const data: FallbackCommentsResponse = await res.json();

  if (data.disabled) return { comments: [] };

  const comments: VideoComment[] = (data.comments || []).map(c => ({
    authorName: c.author,
    authorAvatar: sanitizeUrl(c.thumbnail),
    text: c.commentText,
    likeCount: c.likeCount,
    publishedAt: c.commentedTime,
  }));

  return { comments, nextPageToken: data.nextpage || undefined };
}
