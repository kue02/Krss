import type { FavoriteKind, FavoriteSource } from "@/types/favorites";

export const FAVORITE_SOURCE_ORDER: FavoriteSource[] = ["bilibili", "zhihu", "x"];

export const FAVORITE_KIND_ORDER: FavoriteKind[] = [
  "video",
  "article",
  "music",
  "other",
];

export const favoriteSourceMeta: Record<
  FavoriteSource,
  { label: string; badgeClass: string; dotClass: string }
> = {
  bilibili: {
    label: "B站",
    badgeClass:
      "bg-pink-500/12 text-pink-600 dark:bg-pink-400/15 dark:text-pink-300",
    dotClass: "bg-pink-500",
  },
  zhihu: {
    label: "知乎",
    badgeClass:
      "bg-blue-500/12 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300",
    dotClass: "bg-blue-500",
  },
  x: {
    label: "X",
    badgeClass:
      "bg-neutral-900/10 text-neutral-800 dark:bg-white/12 dark:text-neutral-100",
    dotClass: "bg-neutral-800 dark:bg-neutral-200",
  },
};

export function isFavoriteSource(value: string): value is FavoriteSource {
  return value === "bilibili" || value === "zhihu" || value === "x";
}

/** 收藏时间 / 发布时间：今天/昨天用相对词，其余用本地短日期。 */
export function formatFavoriteDate(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const diffDays = Math.floor(
    (startOfToday - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      86400000,
  );
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (diffDays > 1 && diffDays < 7) return `${diffDays} 天前`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString("zh-CN", {
    year: sameYear ? undefined : "numeric",
    month: "short",
    day: "numeric",
  });
}

/** 占位封面（无封面图时用的柔和渐变 + 首字） */
export function favoriteSourceGradient(source: FavoriteSource): string {
  switch (source) {
    case "bilibili":
      return "from-pink-500/30 via-rose-400/15 to-transparent";
    case "zhihu":
      return "from-blue-500/30 via-sky-400/15 to-transparent";
    case "x":
      return "from-neutral-700/25 via-neutral-500/10 to-transparent";
  }
}

/** 内容形态在卡片/详情里的视觉：视频=播放、文章=文档、音乐=音符、其他=书签。 */
export const favoriteKindGradient: Record<FavoriteKind, string> = {
  video: "from-violet-500/30 via-indigo-400/15 to-transparent",
  article: "from-sky-500/25 via-blue-400/10 to-transparent",
  music: "from-emerald-500/30 via-teal-400/15 to-transparent",
  other: "from-amber-500/25 via-orange-400/10 to-transparent",
};

export const favoriteKindBadgeClass: Record<FavoriteKind, string> = {
  video: "bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300",
  article: "bg-sky-500/12 text-sky-600 dark:bg-sky-400/15 dark:text-sky-300",
  music: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300",
  other: "bg-amber-500/12 text-amber-600 dark:bg-amber-400/15 dark:text-amber-300",
};
