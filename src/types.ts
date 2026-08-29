import type { RateLimiter } from './rate-limit';

export interface Env {
  YOUTUBE_API_KEY: string;
  FALLBACK_API_URL: string;
  ALLOWED_ORIGIN: string;
  CACHE_TTL: string;
  RATE_LIMIT_MAX: string;
  RATE_LIMIT_WINDOW: string;
  TOKEN_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  LASTFM_API_KEY: string;
  TRANSCRIPT_API_KEYS?: string;
  TRANSCRIPTS: KVNamespace;
  SUMMARY_RATE_LIMITER?: RateLimiter;
  AI: Ai;
}

export interface Video {
  title: string;
  videoId: string;
  thumbnail: string;
  channel: string;
  channelId?: string;
  publishedAt?: string;
  /** ISO 8601, as the app parses it. Absent for live streams and when the lookup failed. */
  duration?: string;
}

export interface VideoDetails {
  description: string;
  viewCount: string;
  likeCount: string;
  commentCount: string;
  /** YouTube category, '10' being Music. Absent on the fallback path, which does not report it. */
  categoryId?: string;
  /**
   * Identity of the video, for a client that opened it from a bare id and knows nothing else
   * about it. All three ride along in the snippet this call already asks for, so they cost no
   * extra quota. Absent on the fallback path.
   */
  title?: string;
  channel?: string;
  channelId?: string;
}

export interface VideoComment {
  authorName: string;
  authorAvatar: string;
  text: string;
  likeCount: number;
  publishedAt: string;
}

export interface SearchResult {
  videos: Video[];
  nextPageToken?: string;
}

export interface RecommendedResult {
  videos: Video[];
  hasMore: boolean;
}

export interface CommentsResult {
  comments: VideoComment[];
  nextPageToken?: string;
}

export interface TranscriptSegment {
  start: number;
  dur: number;
  text: string;
}

export interface TranscriptResult {
  videoId: string;
  lang: string;
  segments: TranscriptSegment[];
}
