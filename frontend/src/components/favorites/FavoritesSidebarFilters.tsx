import { useTranslation } from "react-i18next";
import {
  Bookmark,
  FileText,
  Filter,
  Layers,
  Music2,
  Play,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { BookmarkIcon } from "@/components/ui/icons";
import { feedItemStyles, sidebarItemIconStyles } from "@/components/sidebar/styles";
import { useFavoriteFilterStore } from "@/stores/favorite-filter-store";
import type { FavoriteKind, FavoriteSource } from "@/types/favorites";
import {
  FAVORITE_KIND_ORDER,
  FAVORITE_SOURCE_ORDER,
  favoriteSourceMeta,
} from "./favorites-meta";

interface FavoritesSidebarFiltersProps {
  /** 计数还没回来时先用侧栏已有的收藏总数兜底 */
  fallbackTotal?: number;
  /** 移动端选完筛选后收起侧栏 Sheet */
  onSelectDone?: () => void;
}

const KIND_ICONS: Record<FavoriteKind, LucideIcon> = {
  video: Play,
  article: FileText,
  music: Music2,
  other: Bookmark,
};

/**
 * 收藏模式下的第一栏：不再展示订阅源，改为「来源 + 内容形态」筛选。
 *
 * 与中栏共用 favorite-filter-store：点这里的任一行，中栏列表立即按同一条件
 * 重新请求；计数来自列表接口返回的全局 counts / kindCounts（不随筛选变化）。
 */
export function FavoritesSidebarFilters({
  fallbackTotal = 0,
  onSelectDone,
}: FavoritesSidebarFiltersProps) {
  const { t } = useTranslation();
  const source = useFavoriteFilterStore((state) => state.source);
  const kind = useFavoriteFilterStore((state) => state.kind);
  const counts = useFavoriteFilterStore((state) => state.counts);
  const kindCounts = useFavoriteFilterStore((state) => state.kindCounts);
  const total = useFavoriteFilterStore((state) => state.total);
  const loaded = useFavoriteFilterStore((state) => state.loaded);
  const setSource = useFavoriteFilterStore((state) => state.setSource);
  const setKind = useFavoriteFilterStore((state) => state.setKind);
  const clearFilters = useFavoriteFilterStore((state) => state.clearFilters);

  const totalAll = loaded ? total : fallbackTotal;
  const hasActiveFilter = source !== null || kind !== null;
  const sources: { key: FavoriteSource | null; label: string; count: number }[] = [
    { key: null, label: t("favorites.all"), count: totalAll },
    ...FAVORITE_SOURCE_ORDER.map((key) => ({
      key,
      label: favoriteSourceMeta[key].label,
      count: counts[key] ?? 0,
    })),
  ];
  const kinds: { key: FavoriteKind | null; label: string; count: number }[] = [
    { key: null, label: t("favorites.kind_all"), count: totalAll },
    ...FAVORITE_KIND_ORDER.map((key) => ({
      key,
      label: t(`favorites.kind_${key}`),
      count: kindCounts[key] ?? 0,
    })),
  ];

  const select = (fn: () => void) => {
    fn();
    onSelectDone?.();
  };

  return (
    <div className="space-y-2" data-testid="favorites-sidebar-filters">
      <div className="flex h-7 items-center justify-between px-2.5">
        <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
          <Filter className="size-3.5" />
          {t("favorites.filters")}
        </span>
        {hasActiveFilter && (
          <button
            type="button"
            data-testid="favorites-sidebar-reset"
            onClick={() => select(clearFilters)}
            className="text-[0.6875rem] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("favorites.clear_filter")}
          </button>
        )}
      </div>

      <div>
        <div className="px-2.5 text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground/70">
          {t("favorites.source_label")}
        </div>
        <div className="mt-0.5 space-y-px">
          {sources.map((filter) => {
            const active = source === filter.key;
            return (
              <button
                key={filter.key ?? "all-sources"}
                type="button"
                data-testid="favorites-sidebar-source"
                data-source={filter.key ?? "all"}
                data-active={active}
                aria-pressed={active}
                onClick={() => select(() => setSource(filter.key))}
                className={cn(feedItemStyles, "pl-2.5 text-left")}
              >
                <span className={sidebarItemIconStyles}>
                  {filter.key === null ? (
                    <BookmarkIcon className="size-4" />
                  ) : (
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        favoriteSourceMeta[filter.key].dotClass,
                      )}
                    />
                  )}
                </span>
                <span className="grow truncate">{filter.label}</span>
                <span className="shrink-0 text-[0.6875rem] tabular-nums text-muted-foreground">
                  {filter.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-border/50 pt-2">
        <div className="px-2.5 text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground/70">
          {t("favorites.kind_label")}
        </div>
        <div className="mt-0.5 space-y-px" data-testid="favorites-sidebar-kind-group">
          {kinds.map((filter) => {
            const active = kind === filter.key;
            const Icon =
              filter.key === null ? Layers : KIND_ICONS[filter.key];
            return (
              <button
                key={filter.key ?? "all-kinds"}
                type="button"
                data-testid="favorites-sidebar-kind"
                data-kind={filter.key ?? "all"}
                data-active={active}
                aria-pressed={active}
                onClick={() => select(() => setKind(filter.key))}
                className={cn(feedItemStyles, "pl-2.5 text-left")}
              >
                <span className={sidebarItemIconStyles}>
                  <Icon className="size-4" />
                </span>
                <span className="grow truncate">{filter.label}</span>
                <span className="shrink-0 text-[0.6875rem] tabular-nums text-muted-foreground">
                  {filter.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}