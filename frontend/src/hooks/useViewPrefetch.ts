import { useCallback, useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  isStarredSelection,
  selectionToParams,
  type SelectionType,
} from "@/hooks/useSelection";
import { useUISettingKey } from "@/hooks/useUISettings";
import { prefetchEntriesFirstPage } from "@/lib/entries-query";
import { entriesFirstPageSize } from "@/lib/entries-query-key";
import { useFilterViewStore } from "@/stores/filter-view-store";
import type { EntryListParams, ListViewType } from "@/types/api";
import type { AppearanceViewType } from "@/types/settings";

/** 首屏渲染稳定后再开始空闲预载，别和当前视图的首屏请求抢资源 */
const IDLE_PREFETCH_INITIAL_DELAY_MS = 1200;
/** 相邻两个视图预载之间的间隔，一次只预取一个视图的首屏小页 */
const IDLE_PREFETCH_GAP_MS = 350;

/**
 * 某个视图切过去时主列表会用的请求参数（只覆盖普通态：非星标 / 非已静音 / 无筛选视图）。
 *
 * 必须与 EntryList / PictureMasonry / VideoGrid / PodcastList 的 entriesListParams
 * 同口径，否则预载写入的 queryKey 对不上，切过去照样要现拉。
 */
export function buildEntryListViewParams(
  selection: SelectionType,
  contentType: ListViewType,
  unreadOnly: boolean,
): Omit<EntryListParams, "offset"> {
  return {
    ...selectionToParams(selection, contentType),
    unreadOnly,
    ...(contentType === "picture" ? { hasThumbnail: true } : {}),
  };
}

export interface UseViewPrefetchOptions {
  selection: SelectionType;
  /** 当前正在看的视图（不需要预载自己） */
  contentType: ListViewType;
  unreadOnly: boolean;
  /** 外观设置里当前可见的一级视图（按设置顺序） */
  visibleViewTypes: AppearanceViewType[];
}

/**
 * 视图切换首屏预载：
 * - 悬停 / 聚焦切换器里的某个视图项时立刻预取它的首屏小页（指针停上去就开始拉）；
 * - 当前视图稳定后的空闲时间，把其他可见视图的首屏小页依次预取一遍。
 *
 * 只预取第一页（entriesFirstPageSize 算出的「一屏多一点」条数），滚动后的其余数据
 * 仍由列表自己的无限滚动按需拉取。已有缓存的视图不会重复拉；图片视图（不截断正文，
 * 单次响应最重）和推荐视图（请求会触发画像学习）不做空闲预载，推荐视图仅在悬停时预取。
 */
export function useViewPrefetch({
  selection,
  contentType,
  unreadOnly,
  visibleViewTypes,
}: UseViewPrefetchOptions): {
  prefetchView: (type: ListViewType) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const articleLayout = useUISettingKey("articleLayout");
  const mutedOnly = useFilterViewStore((state) => state.mutedOnly);
  const activeViewId = useFilterViewStore((state) => state.viewId);
  const canPrefetch =
    !isStarredSelection(selection) &&
    !mutedOnly &&
    !activeViewId &&
    selection.type !== "favorites";

  const prefetchView = useCallback(
    async (type: ListViewType) => {
      if (!canPrefetch || type === contentType) return;
      // 图片视图列表接口不截断正文（hasThumbnail），首屏可能数 MB，不预载
      if (type === "picture") return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const params = buildEntryListViewParams(selection, type, unreadOnly);
      await prefetchEntriesFirstPage(queryClient, params, {
        firstPageSize: entriesFirstPageSize(type, { articleLayout }),
      });
    },
    [canPrefetch, contentType, selection, unreadOnly, queryClient, articleLayout],
  );

  const idleTargets = useMemo(() => {
    if (!canPrefetch) return [];
    return visibleViewTypes.filter(
      (type): type is ListViewType =>
        type !== "favorites" &&
        type !== "picture" &&
        type !== "recommended" &&
        type !== contentType,
    );
  }, [canPrefetch, visibleViewTypes, contentType]);

  useEffect(() => {
    if (idleTargets.length === 0) return;
    if (typeof window === "undefined") return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }

    let cancelled = false;
    let timer: number | null = null;
    let idleHandle: number | null = null;
    let index = 0;

    const canRun = () =>
      !cancelled &&
      (typeof document === "undefined" ||
        document.visibilityState !== "hidden");

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      const arm = () => {
        timer = null;
        if (!canRun()) return;
        const run = () => {
          idleHandle = null;
          if (!canRun()) return;
          const target = idleTargets[index];
          if (!target) return;
          index += 1;
          void prefetchView(target).finally(() => {
            if (!canRun() || index >= idleTargets.length) return;
            scheduleNext(IDLE_PREFETCH_GAP_MS);
          });
        };
        if (typeof window.requestIdleCallback === "function") {
          idleHandle = window.requestIdleCallback(run, { timeout: 1500 });
        } else {
          timer = window.setTimeout(run, 120);
        }
      };
      if (delayMs > 0) {
        timer = window.setTimeout(arm, delayMs);
      } else {
        arm();
      }
    };

    scheduleNext(IDLE_PREFETCH_INITIAL_DELAY_MS);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      if (
        idleHandle !== null &&
        typeof window.cancelIdleCallback === "function"
      ) {
        window.cancelIdleCallback(idleHandle);
      }
    };
  }, [idleTargets, prefetchView]);

  return { prefetchView };
}
