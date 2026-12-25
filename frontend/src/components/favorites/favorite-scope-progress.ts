import type { FavoriteScopeProgress, FavoriteSource } from "@/types/favorites";

/**
 * 收藏夹/列表进度汇总：
 * - scopes 是后端返回的分页抓取范围（收藏夹、合集、赞同、划线、公开来源）；
 * - total 只有所有匹配范围都拿到平台总数时才有值（0 表示平台未给总数）；
 * - hasMore 表示至少还有一个范围可以从平台继续拉下一页。
 */
export interface FavoriteScopeSummary {
  scopes: FavoriteScopeProgress[];
  hasMore: boolean;
  total: number | null;
  loaded: number;
  remaining: number;
  cooldownUntil: string | null;
  lastError: string;
}

/**
 * 把一条收藏夹行匹配到后端的分页范围。
 *
 * 大部分范围（B站收藏夹/合集、知乎收藏夹、划线）名称与条目收藏夹一致；
 * 知乎「赞同」是一个统一范围，条目按内容类型分散在「赞同的回答 / 赞同的文章 …」行里。
 */
export function scopesForFolder(
  scopes: FavoriteScopeProgress[],
  source: FavoriteSource,
  folder: string,
): FavoriteScopeProgress[] {
  return scopes.filter((scope) => {
    if (scope.source !== source) return false;
    if (scope.folder === folder) return true;
    if (
      scope.kind === "zhihu_voted" &&
      folder.startsWith("赞同") &&
      scope.folder === "赞同"
    ) {
      return true;
    }
    return false;
  });
}

function isFutureTime(value: string | undefined, now: number): boolean {
  if (!value) return false;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time > now;
}

export function summarizeScopes(
  scopes: FavoriteScopeProgress[],
  now = Date.now(),
): FavoriteScopeSummary {
  let allTotalsKnown = scopes.length > 0;
  let total = 0;
  let loaded = 0;
  let hasMore = false;
  let cooldownUntil: string | null = null;
  let cooldownTime = 0;
  let lastError = "";

  for (const scope of scopes) {
    loaded += scope.loaded;
    if (scope.total > 0) {
      total += scope.total;
    } else {
      allTotalsKnown = false;
    }
    if (scope.hasMore) hasMore = true;
    if (!lastError && scope.lastError) lastError = scope.lastError;
    if (isFutureTime(scope.cooldownUntil, now)) {
      const time = new Date(scope.cooldownUntil!).getTime();
      if (time > cooldownTime) {
        cooldownTime = time;
        cooldownUntil = scope.cooldownUntil!;
      }
    }
  }

  const knownTotal = allTotalsKnown ? total : null;
  const remaining =
    knownTotal !== null ? Math.max(knownTotal - loaded, 0) : 0;
  return {
    scopes,
    hasMore,
    total: knownTotal,
    loaded,
    remaining,
    cooldownUntil,
    lastError,
  };
}

/** 第一栏收藏夹行尾的数量文本：还有更多时显示 已加载/总数 或 已加载+，加载完恢复本地条数。 */
export function folderProgressLabel(
  loaded: number,
  summary: FavoriteScopeSummary,
): string {
  if (!summary.hasMore) return String(loaded);
  if (summary.total !== null && summary.total > 0) {
    return `${loaded}/${Math.max(summary.total, loaded)}`;
  }
  return `${loaded}+`;
}

/** 冷却剩余分钟数（向上取整，至少 1 分钟）。 */
export function cooldownMinutes(
  cooldownUntil: string | null,
  now = Date.now(),
): number {
  if (!cooldownUntil) return 0;
  const diff = new Date(cooldownUntil).getTime() - now;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.max(1, Math.ceil(diff / 60_000));
}

/** 从匹配范围里挑出下一次「继续加载」要推进的 scope（按后端返回顺序取第一个还有更多的）。 */
export function nextPendingScope(
  scopes: FavoriteScopeProgress[],
): FavoriteScopeProgress | null {
  return scopes.find((scope) => scope.hasMore) ?? null;
}