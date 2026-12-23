export type FavoriteSource = "bilibili" | "zhihu" | "x";

/** 收藏视图条目：自己在外部平台收藏的内容（不是订阅源抓来的条目，没有已读状态）。 */
export interface FavoriteItem {
  id: string;
  source: FavoriteSource;
  sourceItemId: string;
  title: string;
  url: string;
  author: string;
  authorUrl?: string;
  coverUrl?: string;
  summary?: string;
  folder?: string;
  publishedAt?: string;
  savedAt: string;
}

export interface FavoriteListResponse {
  items: FavoriteItem[];
  total: number;
  counts: Record<string, number>;
}

export interface FavoriteSourceStatus {
  source: FavoriteSource;
  name: string;
  configured: boolean;
  count: number;
  lastSyncAt?: string;
  lastError?: string;
  supportsQrLogin: boolean;
  cookieHint?: string;
}

export interface FavoriteSyncResult {
  source: FavoriteSource;
  added: number;
  updated: number;
  removed: number;
  total: number;
  truncated: boolean;
  error?: string;
}

export interface FavoriteCountResponse {
  total: number;
}

export interface FavoriteStatusResponse {
  sources: FavoriteSourceStatus[];
}

export interface FavoriteSyncResponse {
  results: FavoriteSyncResult[];
}

/** 站点凭证：B站 / 知乎 / X 共用一份 Cookie（「一处登录，处处可用」）。 */
export interface SiteCredential {
  site: FavoriteSource;
  cookie: string;
  configured: boolean;
}