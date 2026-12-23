export type FavoriteSource = "bilibili" | "zhihu" | "x";

/** 收藏内容形态：同步时自动识别，可手动标注改正；自动判断不出来就留 other。 */
export type FavoriteKind = "video" | "article" | "music" | "other";
export type FavoriteKindSource = "auto" | "manual";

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
  kind: FavoriteKind;
  kindSource: FavoriteKindSource;
  publishedAt?: string;
  savedAt: string;
}

/** 收藏详情按形态解析出的内容：文章正文 HTML / 音乐音频地址。 */
export interface FavoriteContent {
  kind: FavoriteKind;
  content?: string;
  audioUrl?: string;
  durationSeconds?: number;
  audioReferer?: string;
}

export interface FavoriteListResponse {
  items: FavoriteItem[];
  total: number;
  counts: Record<string, number>;
  kindCounts?: Record<string, number>;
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