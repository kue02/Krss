import type { FavoriteSource } from "@/types/favorites";

export const FAVORITE_SOURCE_ORDER: FavoriteSource[] = ["bilibili", "zhihu", "x"];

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