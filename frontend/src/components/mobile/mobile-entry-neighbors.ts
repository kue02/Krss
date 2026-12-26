import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { Entry, EntryListResponse } from "@/types/api";

export interface MobileEntryNeighbors {
  previous?: Entry;
  next?: Entry;
  position: number;
  total: number;
}

/**
 * 移动端上下篇的唯一取数口径：扫描 react-query 缓存里所有 `["entries", …]` 列表查询，
 * 取包含当前条目且最长的一份，返回前后项与序号。
 *
 * 页边预览（上下拉）与左右滑动 pager 共用，避免两套邻篇计算分叉。
 */
export function findMobileEntryNeighbors(
  queryClient: Pick<QueryClient, "getQueryCache">,
  entryId: string,
): MobileEntryNeighbors | null {
  const queries = queryClient.getQueryCache().findAll({ queryKey: ["entries"] });
  let best: Entry[] = [];

  for (const query of queries) {
    const data = query.state.data as { pages?: EntryListResponse[] } | undefined;
    const entries = data?.pages?.flatMap((page) => page.entries ?? []) ?? [];
    if (entries.length > best.length && entries.some((item) => item.id === entryId)) {
      best = entries;
    }
  }

  const index = best.findIndex((item) => item.id === entryId);
  if (index < 0) return null;
  return {
    previous: index > 0 ? best[index - 1] : undefined,
    next: index < best.length - 1 ? best[index + 1] : undefined,
    position: index + 1,
    total: best.length,
  };
}

/**
 * 只包含上下篇 id 的签名；字符串可直接作为 `useSyncExternalStore` 快照，
 * 缓存里其它字段变化时不会触发 pager / 页边预览重渲染。
 */
export function mobileEntryNeighborsSignature(
  queryClient: Pick<QueryClient, "getQueryCache">,
  entryId: string,
): string {
  const nav = findMobileEntryNeighbors(queryClient, entryId);
  if (!nav) return "";
  return `${nav.previous?.id ?? ""}\u0000${nav.next?.id ?? ""}`;
}

/** 订阅列表缓存变化的邻篇 hook：翻页 / 刷新 / 延迟摘除后前后篇自动保持正确。 */
export function useMobileEntryNeighbors(
  queryClient: Pick<QueryClient, "getQueryCache">,
  entryId: string,
): MobileEntryNeighbors | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      const cache = queryClient.getQueryCache();
      if (!cache || typeof cache.subscribe !== "function") return () => {};
      return cache.subscribe(listener);
    },
    [queryClient],
  );
  const getSnapshot = useCallback(
    () => mobileEntryNeighborsSignature(queryClient, entryId),
    [queryClient, entryId],
  );
  const signature = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(
    () =>
      signature === "" ? null : findMobileEntryNeighbors(queryClient, entryId),
    [queryClient, entryId, signature],
  );
}