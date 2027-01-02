import { useCallback } from "react";
import {
  useQuery,
  useMutation,
  useQueryClient,
  useInfiniteQuery,
  type QueryClient,
} from "@tanstack/react-query";
import {
  countEntries,
  getEntry,
  updateEntryReadStatus,
  updateManyEntryReadStatus,
  updateEntryStarred,
  markAllAsRead,
  getUnreadCounts,
  setEntryNotInterested,
  setEntryInterested,
  setEntryMoreLike,
} from "@/api";
import { ENTRIES_LIST_STALE_MS } from "@/lib/entries-query-key";
import {
  entriesInfiniteQueryOptions,
  type EntriesInfiniteQueryOptions,
} from "@/lib/entries-query";
import {
  deferListedEntryRemoval,
  deferUnreadRemovals,
  deferStarredRemovals,
  deferredScopesForEntry,
  deleteDeferredEntryForScope,
  getDeferredEntry,
  patchDeferredEntry,
  releaseDeferredRemoval,
  removeUnstarredFromStarredList,
} from "@/components/entry-list/deferred-removal";
import { getActiveEntryListQueryKey } from "@/components/mobile/mobile-entry-neighbors";
import type {
  Entry,
  EntryListParams,
  MarkAllReadParams,
  RecommendationMeta,
  UnreadCountsResponse,
} from "@/types/api";

interface EntriesPageLike {
  entries: Entry[];
  recommendation?: RecommendationMeta;
}

interface EntriesPages {
  pages: EntriesPageLike[];
  recommendation?: RecommendationMeta;
}

/** 后端推荐未读候选窗口：7 天内（publishedAt ?? createdAt >= now - 7d）。 */
const RECOMMEND_CANDIDATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 点击反馈前该条目是否真的属于「推荐未读候选池」：
 * 未读、未静音、未折叠、未标感兴趣/不感兴趣、且落在 7 天窗内。
 * 只有候选池里的条目被标已读时才应扣 candidateTotal / 推荐未读计数；
 * 已静音、折叠、旧条目或已反馈条目不能本地误扣（且 onSuccess 不重拉推荐列表，扣错不会自动修正）。
 */
function isUnreadRecommendationCandidate(entry: Entry | undefined): boolean {
  if (!entry) return false;
  if (
    entry.read ||
    entry.muted ||
    entry.folded ||
    entry.interested ||
    entry.notInterested
  ) {
    return false;
  }
  const raw = entry.publishedAt ?? entry.createdAt;
  const ts = raw ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= RECOMMEND_CANDIDATE_WINDOW_MS;
}

/** 同一 id 的反馈/多看这类 mutation 序号：后发请求失败时不用旧快照覆盖新请求的乐观状态。 */
const feedbackMutationSeqById = new Map<string, number>();
function nextFeedbackMutationSeq(id: string): number {
  const next = (feedbackMutationSeqById.get(id) ?? 0) + 1;
  feedbackMutationSeqById.set(id, next);
  return next;
}
function isLatestFeedbackMutation(id: string, seq: number | undefined): boolean {
  return seq !== undefined && feedbackMutationSeqById.get(id) === seq;
}
function settleFeedbackMutationSeq(id: string, seq: number | undefined): void {
  if (isLatestFeedbackMutation(id, seq)) feedbackMutationSeqById.delete(id);
}

/**
 * 乐观改已读：只碰**真的含这些 id** 的 entries 查询，并保留各查询原来的 `dataUpdatedAt`。
 *
 * 之前用 `setQueriesData({queryKey:["entries"]})` 无条件写回新对象，连不含该 id 的
 * 其它视图缓存也会被 `setQueryData` 打上 `dataUpdatedAt = now` —— 于是「在文件夹里
 * 滚动标已读」会持续把社媒根视图刷成 30s 内新鲜，切回去时 `refetchOnMount` 不重拉，
 * 新条目永远不出现（2026-11-30 用户报的「点进文件夹有、点根视图没有」）。
 * 保留 `updatedAt` 后，这些视图该 stale 还是 stale，挂载/激活时才会去同步。
 */
export function patchEntriesReadStatus(
  queryClient: QueryClient,
  ids: ReadonlySet<string>,
  read: boolean,
): void {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ["entries"],
  })) {
    const data = query.state.data as EntriesPages | undefined;
    if (!data?.pages) continue;
    const hit = data.pages.some((page) =>
      page.entries.some((entry) => ids.has(entry.id)),
    );
    if (!hit) continue;
    const updatedAt = query.state.dataUpdatedAt;
    queryClient.setQueryData<EntriesPages>(
      query.queryKey,
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            entries: page.entries.map((entry) =>
              ids.has(entry.id) ? { ...entry, read } : entry,
            ),
          })),
        };
      },
      { updatedAt },
    );
  }
}

/** 是否推荐视图的列表 query（params.contentType === "recommended"）。 */
function isRecommendedListKey(queryKey: readonly unknown[]): boolean {
  const params = queryKey[1];
  return (
    typeof params === "object" &&
    params !== null &&
    (params as EntryListParams).contentType === "recommended"
  );
}

/**
 * 乐观改阅读反馈（感兴趣 / 不感兴趣）：只碰真的含该 id 的 entries 查询，保留各查询原来的
 * `dataUpdatedAt`；推荐视图同步按当前 unreadOnly 口径修正计数（列表本身不移出条目，
 * 与普通视图一致走 22-3 deferred-removal）：
 * - candidateTotal 是未读候选数：条目原本在推荐未读候选池（未读/未静音/未折叠/未反馈/7 天窗内）
 *   且本次操作把它标成已读时 −1；
 * - total 是当前列表条数：未读列表（unreadOnly=true）同上 −1；「全部」列表只是打标，条数不变。
 * 注意：decided（已判定数）无法仅凭 Entry 判断，不在本地推断；重拉推荐列表时会由服务端校正。
 */
function decrementRecommendation(
  meta: RecommendationMeta,
  params: EntryListParams | undefined,
): RecommendationMeta {
  return {
    ...meta,
    candidateTotal: Math.max(0, meta.candidateTotal - 1),
    ...(params?.unreadOnly === true
      ? { total: Math.max(0, meta.total - 1) }
      : {}),
  };
}

/** 反馈条目是否属于该推荐查询的作用域（仅凭 entry.feedId 能确定的范围才扣，避免误扣其它订阅）。 */
function matchesRecommendedScope(
  params: EntryListParams | undefined,
  entry: Entry | undefined,
): boolean {
  if (!entry || !params) return false;
  if (params.foldedOnly) return false;
  if (params.feedId) return params.feedId === entry.feedId;
  if (params.folderId || params.viewId || params.starredOnly || params.mutedOnly) {
    return false;
  }
  return true;
}

function patchEntryFeedback(
  queryClient: QueryClient,
  id: string,
  patch: Partial<Entry>,
  adjustRecommendation: boolean,
  entry?: Entry,
): void {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ["entries"],
  })) {
    const data = query.state.data as EntriesPages | undefined;
    if (!data?.pages) continue;
    const hit = data.pages.some((page) =>
      page.entries.some((item) => item.id === id),
    );
    const recommended = isRecommendedListKey(query.queryKey);
    const params = recommended
      ? (query.queryKey[1] as EntryListParams | undefined)
      : undefined;
    // 当前视图没加载这条（例如刚在别的列表反馈过）时，只要它属于该推荐查询的作用域，
    // 也要同步候选数 / 未读列表总数，否则切回推荐视图时头部未读数会过期。
    // 仅当条目确实来自推荐未读候选池（adjustRecommendation）时才扣，避免静音/折叠/旧条目误扣。
    // 作用域仅凭 feedId 可确定的查询才扣；文件夹 / 保存视图 / 星标 / 已静音 / 折叠查询
    // 若条目就在当前列表里（hit）则肯定属于该列表作用域，否则跳过。
    const scopeAllows =
      params !== undefined &&
      !params.foldedOnly &&
      !params.starredOnly &&
      !params.mutedOnly &&
      !params.viewId &&
      (params.folderId ? hit : true);
    const updateRecommendation =
      recommended &&
      adjustRecommendation &&
      scopeAllows &&
      (hit || matchesRecommendedScope(params, entry));
    if (!hit && !updateRecommendation) continue;
    const updatedAt = query.state.dataUpdatedAt;
    queryClient.setQueryData<EntriesPages>(
      query.queryKey,
      (old) => {
        if (!old) return old;
        const next: EntriesPages = {
          ...old,
          pages: hit
            ? old.pages.map((page) => ({
                ...page,
                entries: page.entries.map((item) =>
                  item.id === id ? { ...item, ...patch } : item,
                ),
              }))
            : old.pages,
        };
        if (!updateRecommendation) return next;
        if (old.recommendation) {
          next.recommendation = decrementRecommendation(
            old.recommendation,
            params,
          );
        }
        if (next.pages.some((page) => page.recommendation)) {
          next.pages = next.pages.map((page) =>
            page.recommendation
              ? {
                  ...page,
                  recommendation: decrementRecommendation(
                    page.recommendation,
                    params,
                  ),
                }
              : page,
          );
        }
        return next;
      },
      { updatedAt },
    );
  }
}

/** 在已缓存的条目列表里找某条（单条缓存不一定在，比如从推荐切换过来没打开过详情）。 */
function findListedEntry(
  queryClient: QueryClient,
  id: string,
): Entry | undefined {
  for (const [, data] of queryClient.getQueriesData<EntriesPages>({
    queryKey: ["entries"],
  })) {
    for (const page of data?.pages ?? []) {
      const hit = page.entries.find((entry) => entry.id === id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** 未读数就地 −1（仅原先未读的条目被标已读时）。 */
function decrementFeedUnread(
  queryClient: QueryClient,
  feedId: string | undefined,
): void {
  if (!feedId) return;
  const data = queryClient.getQueryData<UnreadCountsResponse>([
    "unreadCounts",
  ]);
  if (!data) return;
  const current = data.counts[feedId] ?? 0;
  if (current <= 0) return;
  queryClient.setQueryData<UnreadCountsResponse>(["unreadCounts"], {
    ...data,
    counts: { ...data.counts, [feedId]: current - 1 },
  });
}

/** 推荐计数缓存（切换器角标 / 计数 hook）就地 −1，并同步扣掉对应订阅的 feedCounts。 */
function decrementRecommendedCounts(
  queryClient: QueryClient,
  entry: Entry | undefined,
): void {
  if (!entry) return;
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ["entries", "count"],
  })) {
    const key = query.queryKey;
    if (key.length < 3) continue;
    const third = key[2];
    const params =
      typeof third === "object" && third !== null
        ? (third as EntryListParams)
        : undefined;
    // 新键结构：["entries", "count", "recommended", unreadOnly]（全局推荐计数，不按订阅范围）。
    const isGlobalRecommendedKey = third === "recommended";
    if (!isGlobalRecommendedKey) {
      if (params?.contentType !== "recommended") continue;
      // 只扣未读候选口径的计数缓存（推荐「全部」unreadOnly=false 的条数只是打标，不 −1）。
      if (params.unreadOnly !== true) continue;
      // 订阅/文件夹/筛选视图的计数缓存必须与条目作用域匹配，避免在 f1 反馈把 f2 的计数也扣掉。
      // 文件夹/保存视图/星标/已静音/折叠口径本地无法确定条目归属，保守跳过（由服务端下次重算）。
      if (
        params.folderId ||
        params.viewId ||
        params.starredOnly ||
        params.mutedOnly ||
        params.foldedOnly ||
        (params.feedId && params.feedId !== entry.feedId)
      ) {
        continue;
      }
    } else if (key.length > 3 && key[3] !== true) {
      // 新键第 4 位是 unreadOnly；旧的三段键（无第 4 位）按未读口径兼容。
      continue;
    }
    const data = query.state.data as
      | { count?: number; feedCounts?: Record<string, number> }
      | undefined;
    if (!data || typeof data.count !== "number") continue;
    const next: typeof data = {
      ...data,
      count: Math.max(0, data.count - 1),
    };
    const current = data.feedCounts?.[entry.feedId];
    if (data.feedCounts && typeof current === "number") {
      next.feedCounts = {
        ...data.feedCounts,
        [entry.feedId]: Math.max(0, current - 1),
      };
    }
    queryClient.setQueryData(query.queryKey, next);
  }
}

function patchEntriesStarredStatus(
  queryClient: QueryClient,
  id: string,
  starred: boolean,
): void {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ["entries"],
  })) {
    const data = query.state.data as EntriesPages | undefined;
    if (!data?.pages) continue;
    const hit = data.pages.some((page) =>
      page.entries.some((entry) => entry.id === id),
    );
    if (!hit) continue;
    const updatedAt = query.state.dataUpdatedAt;
    queryClient.setQueryData<EntriesPages>(
      query.queryKey,
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            entries: page.entries.map((entry) =>
              entry.id === id ? { ...entry, starred } : entry,
            ),
          })),
        };
      },
      { updatedAt },
    );
  }
}

/** 回滚同样别把 `dataUpdatedAt` 刷新成「刚更新」，否则会把其它视图的 freshness 弄脏。 */
function restoreEntriesSnapshot(
  queryClient: QueryClient,
  previousEntries: [readonly unknown[], unknown][],
): void {
  for (const [queryKey, data] of previousEntries) {
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: queryKey as readonly unknown[], exact: true });
    const updatedAt = query?.state.dataUpdatedAt;
    queryClient.setQueryData(
      queryKey as readonly unknown[],
      data,
      updatedAt !== undefined ? { updatedAt } : undefined,
    );
  }
}

/**
 * 「全部已读」的作用范围匹配：只对与这次 mutation 同一作用域（订阅 / 文件夹 / 内容类型）的
 * 列表缓存动手，别把别的订阅/文件夹的缓存也标成已读。
 */
function matchesMarkAllScope(
  mark: MarkAllReadParams,
  params: EntryListParams | undefined,
): boolean {
  if (!params) return false;
  if (mark.feedId && params.feedId !== mark.feedId) return false;
  if (mark.folderId && params.folderId !== mark.folderId) return false;
  // 缓存查询没带 contentType 时不能当作「匹配」：否则会把视频/图片等其它内容类型的
  // 未读条目也在本地标成已读，而后端只按 mark.contentType 标，本地与后端不一致。
  if (mark.contentType && params.contentType !== mark.contentType) {
    return false;
  }
  return true;
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}

export function useEntriesInfinite(
  params: Omit<EntryListParams, "offset">,
  enabled = true,
  options: EntriesInfiniteQueryOptions = {},
) {
  return useInfiniteQuery({
    ...entriesInfiniteQueryOptions(params, options),
    enabled,
    // 视图切换优先复用缓存：5 分钟内切回不重拉；新鲜度靠刷新后的头部同步 /
    // 激活同步与显式 invalidate，不靠 30s 一次的整窗重取（见 ENTRIES_LIST_STALE_MS）。
    staleTime: ENTRIES_LIST_STALE_MS,
    // 多页已加载的列表 stale 后挂载不再整窗重拉（已加载的每一页都会串行重取）。
    // 只放开「单页（重拉成本低）」与「被显式失效（编辑订阅 / 插件动作等）」的查询。
    refetchOnMount: (query) => {
      if (query.state.isInvalidated) return true;
      const data = query.state.data as { pages?: unknown[] } | undefined;
      const pageCount = Array.isArray(data?.pages) ? data.pages.length : 0;
      return pageCount <= 1;
    },
  });
}

export function useEntry(id: string | null) {
  return useQuery({
    queryKey: ["entry", id],
    queryFn: ({ signal }) => getEntry(id!, signal),
    enabled: id !== null,
    staleTime: 60_000,
  });
}

export function useUnreadCounts() {
  return useQuery({
    queryKey: ["unreadCounts"],
    queryFn: getUnreadCounts,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/**
 * 当前列表口径下的「共 N 条」。分页参数被剥掉，多个页共用一份缓存；
 * 只用于右上角浮标的「序号 / 总数」标识，不参与列表渲染。
 */
export function useEntryCount(params: EntryListParams, enabled = true) {
  const countParams = {
    feedId: params.feedId,
    folderId: params.folderId,
    viewId: params.viewId,
    contentType: params.contentType,
    unreadOnly: params.unreadOnly,
    starredOnly: params.starredOnly,
    hasThumbnail: params.hasThumbnail,
    includeMuted: params.includeMuted,
    mutedOnly: params.mutedOnly,
    foldedOnly: params.foldedOnly,
  };
  return useQuery({
    queryKey: ["entries", "count", countParams],
    queryFn: () => countEntries(countParams),
    staleTime: 30_000,
    enabled,
  });
}

/** 推荐未读候选数（GET /api/entries/count?contentType=recommended&unreadOnly=true），供切换器角标。 */
export function useRecommendedCount(unreadOnly = true) {
  return useQuery({
    queryKey: ["entries", "count", "recommended", unreadOnly],
    queryFn: () =>
      countEntries({ contentType: "recommended", unreadOnly }),
    staleTime: 30_000,
  });
}

interface MarkAsReadOptions {
  id: string;
  read: boolean;
  /** Skip invalidating entries query (for lightbox to avoid list refresh during viewing) */
  skipInvalidate?: boolean;
}

interface MarkManyAsReadOptions {
  ids: string[];
  read: boolean;
  skipInvalidate?: boolean;
}

export function useMarkAsRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, read }: MarkAsReadOptions) =>
      updateEntryReadStatus(id, read),

    // Optimistic update: immediately update UI before API call completes
    onMutate: async ({ id, read }) => {
      // Cancel outgoing refetches to avoid overwriting optimistic update
      await queryClient.cancelQueries({ queryKey: ["entry", id] });
      await queryClient.cancelQueries({ queryKey: ["entries"] });

      // Snapshot previous values for rollback
      const previousEntry = queryClient.getQueryData<Entry>(["entry", id]);
      const previousEntries = queryClient.getQueriesData<{
        pages: { entries: Entry[] }[];
      }>({
        queryKey: ["entries"],
      });

      // Optimistically update single entry cache
      queryClient.setQueryData(["entry", id], (old: Entry | undefined) => {
        if (!old) return old;
        return { ...old, read };
      });

      // Optimistically update entries list cache（只碰含该条目的列表）
      patchEntriesReadStatus(queryClient, new Set([id]), read);

      // 先记「已读但先别消失」再发请求：即使是在点开条目时 markAsRead({skipInvalidate:true})，
      // 或紧接着列表被刷新 / 推荐自动重判重拉，已读条目也要按原位留在列表里，离开列表才摘。
      if (read) {
        deferUnreadRemovals(queryClient, new Set([id]));
        patchDeferredEntry(id, { read: true });
      }

      return { previousEntry, previousEntries };
    },

    onSuccess: (_, { id, read, skipInvalidate }) => {
      // Always update unread counts immediately
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      // issue #19：推荐视图角标（useRecommendedCount）等「共 N 条」计数缓存走服务端未读候选口径，
      // 标已读后必须失效 `["entries", "count"]`；只碰计数查询、不碰列表缓存，不影响下面的延迟摘除。
      // 必须放在 skipInvalidate 早退之前 —— 点开条目 / 滚动标已读走的就是 skipInvalidate:true。
      if (read) {
        queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
      }
      // 47-1：手动标已读时**不要当场把条目从「只看未读」列表里摘掉**。
      // 留到离开这个列表（resetKey 变）时由 useScrollMarkRead 统一清理；
      // 期间任何一次重拉丢掉的条目由 mergeDeferredRemovals 按原位插回。
      // 只标已读才需要「留」；标未读不影响列表归属，照旧刷新。
      // 注意 defer 必须放在 skipInvalidate 返回之前，否则打开正文的路径（skipInvalidate:true）
      // 一遇到列表重拉就丢条目。
      if (read) {
        deferUnreadRemovals(queryClient, new Set([id]));
        // 乐观更新在 onMutate 已把各缓存里的 read 置真，这里再确保 deferred 快照同步。
        patchDeferredEntry(id, { read: true });
      }
      // viewCounts 靠 useViewCounts 自带 120s 自动刷，这里不手动 invalidate
      if (skipInvalidate) return;
      if (read) return;
      queryClient.invalidateQueries({ queryKey: ["entries"] });
    },

    onError: (_, { id }, context) => {
      // Rollback to previous values on error
      if (context?.previousEntry) {
        queryClient.setQueryData(["entry", id], context.previousEntry);
      }
      if (context?.previousEntries) {
        restoreEntriesSnapshot(queryClient, context.previousEntries);
      }
    },
  });
}

export function useMarkManyAsRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ ids, read }: MarkManyAsReadOptions) => {
      const uniqueIds = uniqueStrings(ids);
      if (uniqueIds.length === 0) return;
      await updateManyEntryReadStatus(uniqueIds, read);
    },

    onMutate: async ({ ids, read }) => {
      const uniqueIds = uniqueStrings(ids);
      await Promise.all(
        uniqueIds.map((id) =>
          queryClient.cancelQueries({ queryKey: ["entry", id] }),
        ),
      );
      await queryClient.cancelQueries({ queryKey: ["entries"] });

      const previousEntriesById = new Map(
        uniqueIds.map(
          (id) => [id, queryClient.getQueryData<Entry>(["entry", id])] as const,
        ),
      );
      const previousEntries = queryClient.getQueriesData<{
        pages: { entries: Entry[] }[];
      }>({
        queryKey: ["entries"],
      });
      const idSet = new Set(uniqueIds);

      for (const id of uniqueIds) {
        queryClient.setQueryData(["entry", id], (old: Entry | undefined) => {
          if (!old) return old;
          return { ...old, read };
        });
      }

      patchEntriesReadStatus(queryClient, idSet, read);
      if (read) {
        deferUnreadRemovals(queryClient, idSet);
        for (const id of uniqueIds) patchDeferredEntry(id, { read: true });
      }

      return { previousEntriesById, previousEntries };
    },

    onSuccess: (_, { ids, read, skipInvalidate }) => {
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      // issue #19：批量标已读（滚动标已读等）同样要失效推荐计数等计数缓存，且必须在 skipInvalidate 早退之前。
      if (read) {
        queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
      }
      // 47-1 同理：「批量标已读」也不要当场把条目从「只看未读」摘掉 ——
      // 与单条标已读一致，留到离开列表时由 useScrollMarkRead 统一清理。
      if (read) {
        const idSet = new Set(uniqueStrings(ids));
        deferUnreadRemovals(queryClient, idSet);
        for (const id of idSet) patchDeferredEntry(id, { read: true });
      }
      // viewCounts 靠 useViewCounts 自带 120s 自动刷，这里不手动 invalidate
      if (skipInvalidate) return;
      if (read) return;
      queryClient.invalidateQueries({ queryKey: ["entries"] });
    },

    onError: (_, { ids }, context) => {
      const uniqueIds = uniqueStrings(ids);
      for (const id of uniqueIds) {
        const previousEntry = context?.previousEntriesById.get(id);
        if (previousEntry) {
          queryClient.setQueryData(["entry", id], previousEntry);
        }
      }
      if (context?.previousEntries) {
        restoreEntriesSnapshot(queryClient, context.previousEntries);
      }
    },
  });
}

/**
 * 兜底清理：把「只看未读」缓存里**所有已读（read === true）**的条目一次性摘掉。
 *
 * 为什么需要它：延迟摘除（`deferRemoval`）只对**记过账**的 id 生效。但「点开条目」
 * 路径（`EntryContent` 卸载走 `deferUnreadRemovals`）和「滚动标已读批次还没落账就导航」
 * 的竞态，都会出现「服务端已标已读、乐观更新也把缓存里的 read 置真，却没进 deferred 记账」
 * 的条目。这类条目留在 unreadOnly 缓存里，回到列表时就变成「已读却不消失」，只有刷新
 * 或重拉才会清（用户报的 BUG：「分享」读完 → 点回内容类型视图 → 再回「分享」不消失）。
 *
 * 语义：任何时候**离开**一个列表，unreadOnly 缓存里都不该再出现已读条目。所以在
 * `useScrollMarkRead` 的 flush effect（resetKey 变 = 离开列表）里调用它，按 read 字段
 * 扫一遍所有 unreadOnly 查询，把已读条目统一摘掉 —— 不依赖具体 id 记账，覆盖所有路径。
 */
export function useRemoveReadEntriesFromUnreadList() {
  const queryClient = useQueryClient();

  return useCallback(() => {
    const queries = queryClient.getQueriesData<{
      pages: { entries: Entry[]; hasMore?: boolean }[];
    }>({
      queryKey: ["entries"],
    });

    for (const [queryKey, data] of queries) {
      const params = queryKey[1] as EntryListParams | undefined;
      // 1) 只处理「只看未读」的查询：非 unreadOnly 列表本来就可以有已读条目。
      // 2) 推荐折叠页脚查询（foldedOnly + recommended）在服务端排除 interested / not_interested：
      //    点击反馈当场保留原位的条目，离开列表时也要从这里收口，否则重进列表还在折叠条数里。
      const isRecommendedFolded =
        params?.foldedOnly === true && params.contentType === "recommended";
      if ((!params?.unreadOnly && !isRecommendedFolded) || !data) continue;

      let changed = false;
      const pages = data.pages.map((page) => {
        const kept = page.entries.filter((entry) =>
          isRecommendedFolded
            ? !entry.interested && !entry.notInterested
            : !entry.read,
        );
        if (kept.length === page.entries.length) return page;
        changed = true;
        return { ...page, entries: kept };
      });

      if (changed) {
        queryClient.setQueryData(queryKey, { ...data, pages });
      }
    }

    // 顺带把「仅星标」缓存里已取消星标的条目一并摘掉（离开列表的兜底清理，
    // 与已读的那条对称；取消星标当场不消失，正是靠这里在离开时收口）。
    removeUnstarredFromStarredList(queryClient);
  }, [queryClient]);
}

/** Remove specific entries from unreadOnly list cache (for delayed removal) */
export function useRemoveFromUnreadList() {
  const queryClient = useQueryClient();

  return useCallback(
    (
      idsToRemove: Set<string>,
      options?: { releaseDeferred?: boolean },
    ) => {
      // 明确摘除（例如图片视图滚动已读即时移除 / 离开列表清理）时，一并撤掉「先别摘」记账；
      // 推荐 / 全部混排里的灯箱关闭传 releaseDeferred:false，保留 deferred 让条目留在原位。
      if (options?.releaseDeferred !== false) {
        releaseDeferredRemoval(idsToRemove);
      }
      const queries = queryClient.getQueriesData<{
        pages: { entries: Entry[]; hasMore: boolean }[];
      }>({
        queryKey: ["entries"],
      });

      for (const [queryKey, data] of queries) {
        // Only process unreadOnly queries
        const params = queryKey[1] as EntryListParams | undefined;
        if (!params?.unreadOnly || !data) continue;

        const updatedData = {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            entries: page.entries.filter((entry) => !idsToRemove.has(entry.id)),
          })),
        };

        queryClient.setQueryData(queryKey, updatedData);
      }
    },
    [queryClient],
  );
}

export function useMarkAllAsRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: MarkAllReadParams) => markAllAsRead(params),
    onSuccess: (_data, markParams) => {
      // 标全部已读同样**不**当场摘条目：
      //   - 普通视图（unreadOnly=false）就地 patch read=true，未读圆点随之消失（不重拉、不摘行）；
      //   - 「只看未读」视图额外记账（defer），离开列表时再统一摘掉，列表当场不跳动。
      // 只处理与本次作用域（订阅/文件夹/内容类型）匹配的缓存，别误标别的源。
      const deferredIds = new Set<string>();
      const queries = queryClient.getQueriesData<{
        pages: { entries: Entry[] }[];
      }>({ queryKey: ["entries"] });
      for (const [queryKey, data] of queries) {
        // issue #19：`getQueriesData(["entries"])` 按前缀也会命中 `["entries", "count", ...]`
        // 等没有 pages 的查询（推荐计数键第 2 段是字符串 "count"）；不跳过会在这里抛
        // TypeError 中断整个 onSuccess，连 unreadCounts / 计数失效都执行不到。
        if (!data || !Array.isArray(data.pages)) continue;
        const params = queryKey[1] as EntryListParams | undefined;
        if (!matchesMarkAllScope(markParams, params)) continue;
        const unreadIds = new Set<string>();
        for (const page of data.pages) {
          for (const entry of page.entries) {
            if (!entry.read) unreadIds.add(entry.id);
          }
        }
        if (unreadIds.size === 0) continue;
        const pages = data.pages.map((page) => ({
          ...page,
          entries: page.entries.map((entry) =>
            unreadIds.has(entry.id) ? { ...entry, read: true } : entry,
          ),
        }));
        queryClient.setQueryData(queryKey, { ...data, pages });
        if (params?.unreadOnly) {
          for (const id of unreadIds) deferredIds.add(id);
        }
      }
      if (deferredIds.size > 0) {
        deferUnreadRemovals(queryClient, deferredIds);
        for (const id of deferredIds) patchDeferredEntry(id, { read: true });
      }
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      // 已读/星标都是视图条件里会用到的字段，命中数要跟着刷新
      queryClient.invalidateQueries({ queryKey: ["viewCounts"] });
      // issue #19：批量「全部已读」同样会让推荐未读候选数变化，计数缓存一并失效。
      queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
    },
  });
}

export function useMarkAsStarred() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, starred }: { id: string; starred: boolean }) =>
      updateEntryStarred(id, starred),

    // 乐观更新：点星标的瞬间就把单条缓存与列表行改成新状态，不等接口返回
    onMutate: async ({ id, starred }) => {
      // 先取消在途的请求，避免它们回来覆盖乐观更新
      await queryClient.cancelQueries({ queryKey: ["entry", id] });
      await queryClient.cancelQueries({ queryKey: ["entries"] });

      // 快照旧值，出错时回滚
      const previousEntry = queryClient.getQueryData<Entry>(["entry", id]);
      const previousEntries = queryClient.getQueriesData<{
        pages: { entries: Entry[] }[];
      }>({
        queryKey: ["entries"],
      });

      // 单条条目缓存
      queryClient.setQueryData(["entry", id], (old: Entry | undefined) => {
        if (!old) return old;
        return { ...old, starred };
      });

      // 列表无限查询缓存：把匹配条目的 starred 就地 patch（不重拉），保留各查询 updatedAt
      patchEntriesStarredStatus(queryClient, id, starred);

      return { previousEntry, previousEntries };
    },

    onSuccess: (_, { id, starred }) => {
      // 47-1：若这条正被「先别摘」记着，同步快照里的星标态，
      // 免得列表重拉时 mergeDeferredRemovals 用旧快照把星标盖回去。
      patchDeferredEntry(id, { starred });
      // 星标数量徽标走 entries count 接口：失效计数缓存，让各列表口径的星标数即时刷新。
      queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
      // viewCounts 靠 useViewCounts 自带 120s 自动刷，这里不手动 invalidate
      //
      // ⚠️ 默认**不要** invalidateQueries(["entries"])：星标本身不改变「只看未读 / 全部」的
      // 列表归属（unreadOnly 只按已读态过滤）。整表重拉会把刚在正文里自动标成已读、
      // 仅靠 deferred 机制留住的条目换掉 —— 条目随之消失、列表跳动（用户报的 BUG）。
      // 可见行的星标态已由上面的乐观 patch 更新，无需再重拉。
      //
      // 例外：取消星标（starred===false）时「仅星标」视图（starredOnly 过滤）需要重拉，
      // 否则乐观 patch 只把该行 starred 改成 false，行仍留在星标列表里直到手动刷新。
      // 只对 starredOnly===true 的 entries 查询 invalidate，其它视图一律不动，避免重新引入消失 bug。
      if (!starred) {
        // 取消星标时**不要**当场把条目从「仅星标」列表里摘掉：与已读同一套「先别消失」语义，
        // 记账后留到离开列表时由 useScrollMarkRead 清理（`removeUnstarredFromStarredList`）。
        deferStarredRemovals(queryClient, new Set([id]));
      }
    },

    onError: (_, { id }, context) => {
      // 出错回滚到旧值
      if (context?.previousEntry) {
        queryClient.setQueryData(["entry", id], context.previousEntry);
      }
      if (context?.previousEntries) {
        restoreEntriesSnapshot(queryClient, context.previousEntries);
      }
    },
  });
}

/**
 * 阅读反馈（感兴趣 / 不感兴趣，可撤销）：乐观更新单条与所有含该条目的列表缓存，失败回滚。
 * 置真时同时标已读（与另一项互斥）：所有列表里该条即显示已读，未读数与推荐计数就地 −1。
 * **任何视图（推荐 / 已读 / 未读 / 图片 / 视频 / 播客等）里点击都不摘除条目**：只更新反馈标记
 * 与已读态；之后列表重拉若服务端不再返回该条，由 deferred-removal 按原位插回。离开列表后
 * 才按 unreadOnly / 推荐口径自然过滤。撤销时只清反馈标记，已读状态不回退。
 */
function useEntryFeedbackMutation(field: "interested" | "notInterested") {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, value }: { id: string; value: boolean }) => {
      if (field === "interested") {
        await setEntryInterested(id, value);
      } else {
        await setEntryNotInterested(id, value);
      }
    },

    onMutate: async ({ id, value }) => {
      const seq = nextFeedbackMutationSeq(id);
      await queryClient.cancelQueries({ queryKey: ["entry", id] });
      await queryClient.cancelQueries({ queryKey: ["entries"] });

      const previousEntry = queryClient.getQueryData<Entry>(["entry", id]);
      const previousEntries = queryClient.getQueriesData<EntriesPages>({
        queryKey: ["entries"],
      });
      const previousUnreadCounts =
        queryClient.getQueryData<UnreadCountsResponse>(["unreadCounts"]);
      const previousCounts = queryClient.getQueriesData({
        queryKey: ["entries", "count"],
      });

      const deferredBefore = getDeferredEntry(id);
      const deferredBeforeScopes = deferredScopesForEntry(id);
      const base =
        previousEntry ?? findListedEntry(queryClient, id) ?? deferredBefore;
      const wasRead = base?.read ?? false;
      const becomesRead = value && !wasRead;
      // 只有推荐未读候选池里的条目被标已读，才应扣推荐候选数 / 未读计数。
      const adjustRecommendation =
        becomesRead && isUnreadRecommendationCandidate(base);
      const previousSnapshot: Partial<Entry> | undefined = base
        ? {
            read: base.read,
            interested: base.interested,
            notInterested: base.notInterested,
            moreLike: base.moreLike,
          }
        : undefined;

      // 与后端 SetInterested / SetNotInterested 一致：置推荐/不推荐时同时清掉「多看这类」。
      const patch: Partial<Entry> =
        field === "interested"
          ? value
            ? { interested: true, notInterested: false, moreLike: false, read: true }
            : { interested: false }
          : value
            ? { notInterested: true, interested: false, moreLike: false, read: true }
            : { notInterested: false };

      queryClient.setQueryData(["entry", id], (old: Entry | undefined) => {
        if (!old) return old;
        return { ...old, ...patch };
      });
      patchEntryFeedback(queryClient, id, patch, adjustRecommendation, base);
      // 与普通视图 22-3 一致：反馈（value=true）会同时标已读，先把该条记入「先别摘」，
      // 之后任何视图重拉丢掉它时按所在列表的原位插回；撤销（value=false）不改已读态，
      // 不新增记账，只同步更新已有快照。deferListedEntryRemoval 会按每个含该条目的缓存
      // 列表各自的 scope 记账，重拉后各列表只合并自己的记录。
      if (value) {
        deferListedEntryRemoval(queryClient, id, getActiveEntryListQueryKey());
      }
      const addedDeferredScopes = value
        ? deferredScopesForEntry(id).filter(
            (scope) => !deferredBeforeScopes.includes(scope),
          )
        : [];
      // 已记下「先别摘」的条目同步更新快照，避免重拉时用旧反馈态插回。
      patchDeferredEntry(id, patch);
      if (becomesRead) decrementFeedUnread(queryClient, base?.feedId);
      if (adjustRecommendation) {
        decrementRecommendedCounts(queryClient, base);
      }

      return {
        previousEntry,
        previousEntries,
        previousUnreadCounts,
        previousCounts,
        previousSnapshot,
        addedDeferredScopes,
        seq,
      };
    },

    onSuccess: (_, { id, value }, context) => {
      settleFeedbackMutationSeq(id, context?.seq);
      if (!value) return;
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      // 折叠条数也失效：展开时页脚由 deferred / foldedFooterVisible 保留，不会因计数变化被收起；
      // 离开后再回来能看到最新折叠条数，不会残留旧缓存数字。
      queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
      // 不重拉当前列表：点击只改反馈/已读态，条目留在原位。推荐候选数 / 未读列表总数已由
      // patchEntryFeedback 就地按候选池口径修正；重拉会把推荐重排或把条目从原位置带走。
      // decided（已判定数）无法仅凭 Entry 推断，保留到下次服务端重拉校正。
    },

    onError: (_, { id }, context) => {
      // 同一 id 又发了更新的 mutation：旧请求失败时不用旧快照覆盖新请求的乐观状态。
      if (context?.seq !== undefined && !isLatestFeedbackMutation(id, context.seq)) {
        return;
      }
      settleFeedbackMutationSeq(id, context?.seq);
      if (context?.previousEntry) {
        queryClient.setQueryData(["entry", id], context.previousEntry);
      }
      // 单条缓存不一定存在（从列表直接点），也要把 deferred 快照里的乐观字段回滚。
      if (context?.previousSnapshot) {
        patchDeferredEntry(id, context.previousSnapshot);
      }
      if (context?.previousEntries) {
        restoreEntriesSnapshot(queryClient, context.previousEntries);
      }
      if (context?.previousUnreadCounts) {
        queryClient.setQueryData(
          ["unreadCounts"],
          context.previousUnreadCounts,
        );
      }
      if (context?.previousCounts) {
        restoreEntriesSnapshot(queryClient, context.previousCounts);
      }
      // 只撤销本次新记的 (id, scope) 记账，保留其它列表更早的记账。
      for (const scope of context?.addedDeferredScopes ?? []) {
        deleteDeferredEntryForScope(id, scope);
      }
    },
  });
}

/** 感兴趣（可撤销）：置真同时标已读（正信号）；只打标不移出列表，留原位显示已读态。 */
export function useSetInterested() {
  return useEntryFeedbackMutation("interested");
}

/** 不感兴趣（可撤销）：置真同时标已读（负信号）；只打标不移出列表，留原位显示已读态。 */
export function useSetNotInterested() {
  return useEntryFeedbackMutation("notInterested");
}

/** 多看这类：置真同时标已读、清感兴趣/不感兴趣，但和推荐/不推荐一样不摘除条目；置假只清自身。 */
export function useMoreLikeEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, value }: { id: string; value: boolean }) =>
      setEntryMoreLike(id, value),
    onMutate: async ({ id, value }) => {
      const seq = nextFeedbackMutationSeq(id);
      await queryClient.cancelQueries({ queryKey: ["entry", id] });
      await queryClient.cancelQueries({ queryKey: ["entries"] });

      const previousEntry = queryClient.getQueryData<Entry>(["entry", id]);
      const previousEntries = queryClient.getQueriesData<EntriesPages>({
        queryKey: ["entries"],
      });
      const previousUnreadCounts =
        queryClient.getQueryData<UnreadCountsResponse>(["unreadCounts"]);
      const previousCounts = queryClient.getQueriesData({
        queryKey: ["entries", "count"],
      });

      const deferredBefore = getDeferredEntry(id);
      const deferredBeforeScopes = deferredScopesForEntry(id);
      const base =
        previousEntry ?? findListedEntry(queryClient, id) ?? deferredBefore;
      const wasRead = base?.read ?? false;
      const becomesRead = value && !wasRead;
      const adjustRecommendation =
        becomesRead && isUnreadRecommendationCandidate(base);
      const previousSnapshot: Partial<Entry> | undefined = base
        ? {
            read: base.read,
            interested: base.interested,
            notInterested: base.notInterested,
            moreLike: base.moreLike,
          }
        : undefined;

      const patch: Partial<Entry> = value
        ? {
            moreLike: true,
            read: true,
            interested: false,
            notInterested: false,
          }
        : { moreLike: false };

      queryClient.setQueryData(["entry", id], (old: Entry | undefined) => {
        if (!old) return old;
        return { ...old, ...patch };
      });
      patchEntryFeedback(queryClient, id, patch, adjustRecommendation, base);
      if (value) {
        deferListedEntryRemoval(queryClient, id, getActiveEntryListQueryKey());
      }
      const addedDeferredScopes = value
        ? deferredScopesForEntry(id).filter(
            (scope) => !deferredBeforeScopes.includes(scope),
          )
        : [];
      patchDeferredEntry(id, patch);
      if (becomesRead) decrementFeedUnread(queryClient, base?.feedId);
      if (adjustRecommendation) {
        decrementRecommendedCounts(queryClient, base);
      }

      return {
        previousEntry,
        previousEntries,
        previousUnreadCounts,
        previousCounts,
        previousSnapshot,
        addedDeferredScopes,
        seq,
      };
    },
    onSuccess: (_, { id, value }, context) => {
      settleFeedbackMutationSeq(id, context?.seq);
      if (!value) return;
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
      // 与推荐/不推荐一致：不重拉推荐列表，避免把刚点「多看这类」的条目从原位带走。
    },
    onError: (_, { id }, context) => {
      if (context?.seq !== undefined && !isLatestFeedbackMutation(id, context.seq)) {
        return;
      }
      settleFeedbackMutationSeq(id, context?.seq);
      if (context?.previousEntry) {
        queryClient.setQueryData(["entry", id], context.previousEntry);
      }
      if (context?.previousSnapshot) {
        patchDeferredEntry(id, context.previousSnapshot);
      }
      if (context?.previousEntries) {
        restoreEntriesSnapshot(queryClient, context.previousEntries);
      }
      if (context?.previousUnreadCounts) {
        queryClient.setQueryData(
          ["unreadCounts"],
          context.previousUnreadCounts,
        );
      }
      if (context?.previousCounts) {
        restoreEntriesSnapshot(queryClient, context.previousCounts);
      }
      for (const scope of context?.addedDeferredScopes ?? []) {
        deleteDeferredEntryForScope(id, scope);
      }
    },
  });
}
