import type { Entry } from "@/types/api";
import type { QueryClient } from "@tanstack/react-query";
import { flattenUniqueEntries } from "@/lib/entry-pagination";

/** 查询键的稳定字符串口径：deferred 记账按它归属到具体列表，避免跨视图插入。 */
export function deferredScopeKey(queryKey: readonly unknown[]): string {
  return JSON.stringify(queryKey);
}

/**
 * 20-3 / 22-3：**「先别消失」的那些已读条目要在列表刷新后继续留着**。
 *
 * 20-3 做的是「标成已读后不立刻摘掉，等离开这个列表（`resetKey` 变）再摘」
 * （`useScrollMarkRead` 的 `deferRemoval`）—— 那部分只挡住了「摘除」这一条路。
 * 但列表内容来自 react-query 的 `["entries"]` 查询，**任何一次重拉都会把已读条目换掉**：
 * 自动刷新跑完（`useRefreshStatus` 变更 `lastRefreshedAt` → `invalidateQueries(["entries"])`）、
 * 手动点刷新、窗口重新聚焦（默认 `refetchOnWindowFocus`）、>30s 陈旧后的重挂载……
 * 重拉回来的「只看未读」分页里没有这些条目，它们就整批从 DOM 里消失、列表往上顶 ——
 * 用户看到的就是「这个功能失效了」。真机量：未读列表滚 6400px（100 条，0 条当场消失），
 * 触发一次刷新后重拉 → **100 条里消失 46 条**、scrollHeight 13613 → 13431。
 *
 * 办法：标已读、并且要「先别摘」的那一刻，把条目对象和它当时的**下标**记在这里；
 * 渲染前把「服务端这次没返回、但我们记着」的条目按下标插回去 ——
 * 只要没离开这个列表，看到的顺序和之前一模一样。离开列表时（`resetKey` 变）
 * 由 `useScrollMarkRead` 清空这里并真正从缓存里摘掉，这就是用户要的语义。
 *
 * 为什么放模块级：`useScrollMarkRead` 知道「哪些 id 推迟摘除」，`EntryList` 才知道
 * 「渲染哪些条目」，两边隔着一个 hook 边界。这里同 `scroll-key.ts` 的
 * `entryListScrollPositions` 一样用模块级存储；每个列表查询按 scope 各自记账，
 * 渲染时只合并本列表 scope 的记录，避免把其它缓存视图的条目插进来。
 */
interface DeferredEntry {
  id: string;
  entry: Entry;
  /** 记录时它在渲染列表里的下标（重拉丢条目后按下标插回原位） */
  index: number;
  /**
   * 归属的列表查询键（`deferredScopeKey(queryKey)`）。
   * 同一条目可能同时留在多个已缓存列表里（例如全局未读 / 订阅未读 / 推荐未读），
   * 每个列表各自记一份、只合并到自己的渲染列表；未带 scope 的旧调用方保持全局兜底。
   */
  scope?: string;
}

function deferredStorageKey(id: string, scope: string | undefined): string {
  return `${scope ?? ""}\u0000${id}`;
}

const deferredEntries = new Map<string, DeferredEntry>();
const listeners = new Set<() => void>();
let version = 0;

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** 记下「这条已读但先别摘」：`entry` 传已读态的那份（列表上要显示成已读） */
export function deferEntryRemoval(
  id: string,
  entry: Entry,
  index: number,
  scope?: string,
): void {
  deferredEntries.set(deferredStorageKey(id, scope), {
    id,
    entry,
    index,
    scope,
  });
  emit();
}

/** 读取一条已记下「先别摘」的快照（单条 / 列表缓存都不在时，反馈仍能拿到真实已读/反馈态）。 */
export function getDeferredEntry(id: string): Entry | undefined {
  for (const item of deferredEntries.values()) {
    if (item.id === id) return item.entry;
  }
  return undefined;
}

/** 某条当前记在哪些列表 scope 下（用于失败回滚只撤销本次新增的 scope）。 */
export function deferredScopesForEntry(id: string): Array<string | undefined> {
  const scopes: Array<string | undefined> = [];
  for (const item of deferredEntries.values()) {
    if (item.id === id) scopes.push(item.scope);
  }
  return scopes;
}

/** 只撤销某条在指定列表 scope 下的「先别摘」记录（保留其它列表的记录）。 */
export function deleteDeferredEntryForScope(
  id: string,
  scope: string | undefined,
): void {
  if (deferredEntries.delete(deferredStorageKey(id, scope))) emit();
}

/**
 * 更新一条已记下「先别摘」的条目的字段（如已读/星标）。
 *
 * 场景：条目先被手动标已读 → 记进 deferred；随后又被加星，
 * 若只 refetch 列表，`mergeDeferredRemovals` 会拿旧的快照插回，
 * 星标态就丢了。这里原地 patch 快照再 emit，保证列表看到的是最新态。
 * 该 id 没被记下时什么都不做。
 */
export function patchDeferredEntry(id: string, patch: Partial<Entry>): void {
  let changed = false;
  for (const [key, current] of deferredEntries) {
    if (current.id !== id) continue;
    deferredEntries.set(key, {
      ...current,
      entry: { ...current.entry, ...patch },
    });
    changed = true;
  }
  if (changed) emit();
}

/** 明确要从列表里摘掉这条时，同时撤销「先别摘」记账（例如滚动已读即时移除）。 */
export function releaseDeferredRemoval(ids: Iterable<string>): void {
  const idSet = new Set(ids);
  if (idSet.size === 0) return;
  let changed = false;
  for (const [key, current] of deferredEntries) {
    if (!idSet.has(current.id)) continue;
    deferredEntries.delete(key);
    changed = true;
  }
  if (changed) emit();
}

/** 离开这个列表时清空（配合把 id 从缓存里摘掉） */
export function clearDeferredRemovals(): void {
  if (deferredEntries.size === 0) return;
  deferredEntries.clear();
  emit();
}

export function hasDeferredRemovals(): boolean {
  return deferredEntries.size > 0;
}

/** 已记下的 id（测试与调试用；同一条目可能按多个列表 scope 各记一份，去重返回） */
export function deferredRemovalIds(): string[] {
  return Array.from(
    new Set(Array.from(deferredEntries.values(), (item) => item.id)),
  );
}

/**
 * 24-1：点开条目看的那条「已读但先别摘」也走这里。
 *
 * 调用方是 `EntryContent` 的卸载清理：它只知道「哪些 id 被标成已读」，
 * 条目本体与下标从 `["entries"]` 缓存里现找（只看 `unreadOnly` 的查询——
 * 只有那些查询会把已读条目换掉）。找不到（重拉已经换掉）或此刻是未读
 * （用户又手动切了回来）就跳过，本来就不用留。
 */
export function deferUnreadRemovals(
  queryClient: QueryClient,
  ids: Set<string>,
): void {
  if (ids.size === 0) return;
  const queries = queryClient.getQueriesData<{
    pages: { entries: Entry[] }[];
  }>({
    queryKey: ["entries"],
  });

  for (const [queryKey, data] of queries) {
    const params = queryKey[1] as { unreadOnly?: boolean } | undefined;
    if (!params?.unreadOnly || !data) continue;
    const scope = deferredScopeKey(queryKey);
    const rawEntries = flattenUniqueEntries(data.pages);
    // 下标要按「同列表合并 deferred 后的展示顺序」算：前一个已读条目已被重拉移除时，
    // 它在 raw cache 里不存在，直接用 raw 下标会让后续条目的插回位置整体前移、顺序错位。
    const displayEntries = mergeDeferredRemovals(rawEntries, scope);
    const displayIndex = new Map(
      displayEntries.map((entry, index) => [entry.id, index]),
    );
    for (const entry of rawEntries) {
      if (!ids.has(entry.id)) continue;
      const single = queryClient.getQueryData<Entry>(["entry", entry.id]);
      const read = single ? single.read : entry.read;
      // 已读态那份记下来，列表上要显示成已读
      if (read) {
        deferEntryRemoval(
          entry.id,
          { ...(single ?? entry), read: true },
          displayIndex.get(entry.id) ?? 0,
          scope,
        );
      }
    }
  }
}

/**
 * 「推荐 / 不推荐」只打标 + 标已读，不从任何列表里摘掉当前条目。
 *
 * 与 `deferUnreadRemovals` 只照顾 unreadOnly 查询不同，反馈在推荐「全部」、普通「全部」、
 * 图片 / 视频 / 播客等非未读查询里同样可能触发重拉（推荐重排、窗口聚焦刷新、调整少看写入）。
 * 对每个当前确实含该条目的已缓存列表（主列表、折叠页脚、其它缓存的视图列表）分别按它自己的
 * 展示顺序与 scope 记一份；重拉把它换掉后由 `mergeDeferredRemovals` 按各自 scope 原位插回，
 * 不会把折叠条目插进主列表，也不会因为只猜了一个 scope 而漏保当前列表。
 * `_activeQueryKey` 仅为兼容既有调用签名保留，不再用于猜 scope。
 */
export function deferListedEntryRemoval(
  queryClient: QueryClient,
  id: string,
  _activeQueryKey?: readonly unknown[] | null,
): void {
  const queries = queryClient.getQueriesData<{
    pages?: { entries?: Entry[] }[];
  }>({
    queryKey: ["entries"],
  });

  // 同一条目可能同时留在多个已缓存列表里（全局未读 / 订阅未读 / 推荐未读 / 折叠页脚 / 推荐全部）。
  // 不能靠「猜一个 active query」只记一个 scope：折叠页脚里的条目不在主列表缓存中，或者旧缓存
  // 先创建时，猜错 scope 会让当前列表重拉后仍丢掉条目。这里对每个确实包含该条目的缓存列表
  // 各自按自己的展示顺序记一份；渲染时每个列表只合并自己 scope 的记录，互不污染。
  for (const [queryKey, data] of queries) {
    if (!data || !Array.isArray(data.pages)) continue;
    const rawEntries = flattenUniqueEntries(
      data.pages.map((page) => ({ entries: page.entries ?? [] })),
    );
    if (!rawEntries.some((entry) => entry.id === id)) continue;

    const scope = deferredScopeKey(queryKey);
    // 只按本 scope 已记的记录算展示下标（同一次调用里其它 scope 的记录不会合并进来）。
    const displayEntries = mergeDeferredRemovals(rawEntries, scope);
    const index = displayEntries.findIndex((entry) => entry.id === id);
    const current = displayEntries[index];
    if (!current || index < 0) continue;

    const single = queryClient.getQueryData<Entry>(["entry", id]);
    deferEntryRemoval(
      id,
      single ? { ...current, ...single } : current,
      index,
      scope,
    );
  }
}

/**
 * 把「这次查询没返回、但记着要留着」的条目按下标插回列表。
 * 没有任何缺失时**原样返回**（保持引用不变，免得白触发一轮渲染）。
 */
export function mergeDeferredRemovals(
  entries: Entry[],
  scope?: string,
): Entry[] {
  if (deferredEntries.size === 0) return entries;

  const present = new Set(entries.map((entry) => entry.id));
  // 同一条目可能同时按多个 scope 记了多份；当前列表只取匹配自身 scope 的那份，
  // 若匹配到未带 scope 的旧记录与带 scope 的记录，按 id 去重避免重复插回。
  const missing = new Map<string, DeferredEntry>();
  for (const item of deferredEntries.values()) {
    if (present.has(item.id)) continue;
    // 调用方传了 scope：只合并该列表自己的记录（未带 scope 的旧记录不再全局放行，
    // 否则会把主列表条目插进同一页面同时渲染的折叠页脚等其它 scope 列表）。
    // 调用方没传 scope（测试 / 兼容路径）时保留旧的「合并全部」行为。
    if (scope !== undefined && item.scope !== scope) {
      continue;
    }
    const existing = missing.get(item.id);
    if (!existing || (existing.scope === undefined && item.scope !== undefined)) {
      missing.set(item.id, item);
    }
  }
  if (missing.size === 0) return entries;

  const missingList = Array.from(missing.values()).sort(
    (a, b) => a.index - b.index,
  );
  const merged = entries.slice();
  for (const item of missingList) {
    const at = Math.min(Math.max(item.index, 0), merged.length);
    merged.splice(at, 0, item.entry);
  }
  return merged;
}

export function subscribeDeferredRemovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDeferredRemovalsVersion(): number {
  return version;
}

/** 测试用：清掉模块级状态 */
export function resetDeferredRemovals(): void {
  deferredEntries.clear();
  listeners.clear();
  version = 0;
}


/**
 * 「取消星标」后先别让条目从「仅星标」列表里消失（需求：涉及已读/星标的动作都不当场消失）。
 *
 * 与已读不同，星标只影响 `starredOnly` 查询的归属。把被取消星标的条目按下标记下来，
 * 列表重拉丢了再 `mergeDeferredRemovals` 插回；离开列表时由
 * `removeUnstarredFromStarredList` 真正摘掉。
 */
export function deferStarredRemovals(
  queryClient: QueryClient,
  ids: Set<string>,
): void {
  if (ids.size === 0) return;
  const queries = queryClient.getQueriesData<{
    pages: { entries: Entry[] }[];
  }>({
    queryKey: ["entries"],
  });

  for (const [queryKey, data] of queries) {
    const params = queryKey[1] as { starredOnly?: boolean } | undefined;
    if (!params?.starredOnly || !data) continue;
    const scope = deferredScopeKey(queryKey);
    let index = 0;
    for (const entry of flattenUniqueEntries(data.pages)) {
      if (ids.has(entry.id)) {
        const single = queryClient.getQueryData<Entry>(["entry", entry.id]);
        const starred = single ? single.starred : entry.starred;
        // 记下「已取消星标」的那份：列表上要显示成未星标，但先留在原位。
        if (!starred) {
          deferEntryRemoval(
            entry.id,
            { ...(single ?? entry), starred: false },
            index,
            scope,
          );
        }
      }
      index += 1;
    }
  }
}

/** 离开列表时：把「仅星标」缓存里所有 starred=false 的条目摘掉（与已读的兜底清理对称）。 */
export function removeUnstarredFromStarredList(queryClient: QueryClient): void {
  const queries = queryClient.getQueriesData<{
    pages: { entries: Entry[]; hasMore?: boolean }[];
  }>({
    queryKey: ["entries"],
  });

  for (const [queryKey, data] of queries) {
    const params = queryKey[1] as { starredOnly?: boolean } | undefined;
    if (!params?.starredOnly || !data) continue;

    let changed = false;
    const pages = data.pages.map((page) => {
      const kept = page.entries.filter((entry) => entry.starred);
      if (kept.length === page.entries.length) return page;
      changed = true;
      return { ...page, entries: kept };
    });
    if (changed) queryClient.setQueryData(queryKey, { ...data, pages });
  }
}
