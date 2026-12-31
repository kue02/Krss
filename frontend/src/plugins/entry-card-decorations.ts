import { useEffect, useSyncExternalStore } from "react";
import { request } from "@/api";

/**
 * 条目卡片视觉装饰的前端批量管理器（宿主通用能力，契约 `entry.card.decorate`）。
 *
 * 宿主不解释「为什么」要装饰：判定全归插件（如内容保护插件把需要隐藏的订阅整卡模糊），
 * 前端只按条目 id 批量向 `GET /api/entries/card-decorations?ids=...` 取装饰状态并渲染。
 *
 * 状态机（每个条目一条）：
 * - `unknown`：装饰还没取回；卡片内容先占位（`opacity-0`），不闪现。
 * - `clear`：无装饰，正常显示；批量请求失败也降级到 `clear`（避免内容永远不可见），
 *   下一次订阅 / 失效后允许重新请求。
 * - `blur`：整卡模糊（当前唯一的装饰 kind）。
 *
 * 取数策略：组件按 entryId 订阅；同一 tick 内所有订阅 id 合并成一次请求，按 ≤200 分片；
 * 模块级缓存；`invalidateEntryCardDecorations()` 清缓存并重取当前仍在订阅的 id。
 *
 * 不用 react-query：挂点散在列表 / 网格 / 推荐 / 通知 / 搜索等角落，既有单测大多没包
 * QueryClientProvider；模块级小仓 + `useSyncExternalStore` 让挂点对宿主零要求。
 */

export type EntryCardDecorationState = "unknown" | "clear" | "blur";

/** 单批请求条数上限（与后端契约一致） */
const PAGE_SIZE = 200;
/** 同 tick 合并窗口：下一宏任务一起发，避免一屏上百张卡各打一次请求 */
const FLUSH_DELAY_MS = 0;

interface CardDecorationsResponse {
  decorations?: Record<string, { kind?: string }>;
}

const stateByEntryId = new Map<string, EntryCardDecorationState>();
/** 当前仍挂载订阅的 entryId 集合 */
const subscriptions = new Set<string>();
/** 等待下一批 flush 的 entryId */
const pending = new Set<string>();
const listeners = new Set<() => void>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inflight = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 同步查询：某个条目当前的装饰状态（滚动自动已读等非 React 场景用）。 */
export function getEntryCardDecorationState(
  entryId: string | undefined,
): EntryCardDecorationState {
  if (!entryId) return "clear";
  return stateByEntryId.get(entryId) ?? "unknown";
}

function markPending(entryId: string): void {
  if (stateByEntryId.get(entryId) === "blur") return;
  pending.add(entryId);
  scheduleFlush();
}

function scheduleFlush(): void {
  if (flushTimer !== null || inflight > 0) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, FLUSH_DELAY_MS);
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function fetchChunk(ids: string[]): Promise<Map<string, EntryCardDecorationState>> {
  const query = new URLSearchParams({ ids: ids.join(",") });
  const data = await request<CardDecorationsResponse>(
    `/api/entries/card-decorations?${query.toString()}`,
  );
  const decorations = data?.decorations ?? {};
  const next = new Map<string, EntryCardDecorationState>();
  for (const id of ids) {
    const entry = decorations[id];
    next.set(id, entry?.kind === "blur" ? "blur" : "clear");
  }
  return next;
}

async function flush(): Promise<void> {
  if (pending.size === 0 || inflight > 0) return;
  const ids = Array.from(pending);
  pending.clear();
  inflight += 1;
  try {
    const chunks = chunk(ids, PAGE_SIZE);
  await Promise.all(
      chunks.map(async (part) => {
        try {
          const next = await fetchChunk(part);
          for (const [id, state] of next) stateByEntryId.set(id, state);
        } catch {
          // 失败降级：这批 id 按「无装饰」显示，避免内容永远被遮住；
          // 缓存仍保留为可重取状态，invalidate / 下次订阅会重新请求。
          for (const id of part) stateByEntryId.set(id, "clear");
        }
      }),
    );
    emit();
  } finally {
    inflight -= 1;
    // flush 期间又有新订阅进来：再排一轮
    if (pending.size > 0) scheduleFlush();
  }
}

/** 订阅一个条目；返回取消订阅函数。 */
function subscribeEntry(entryId: string): () => void {
  subscriptions.add(entryId);
  markPending(entryId);
  return () => {
    subscriptions.delete(entryId);
  };
}

/**
 * 清掉卡片装饰缓存并重取当前仍在订阅的条目。
 * 插件动作回 `refresh:["decorations"]`、插件启停 / 卸载后调用 —— 标记 / 开关一变，
 * 列表模糊状态要立刻跟上，不能等下一次自然重拉。
 */
export function invalidateEntryCardDecorations(): void {
  stateByEntryId.clear();
  pending.clear();
  for (const entryId of subscriptions) pending.add(entryId);
  emit();
  scheduleFlush();
}

/** 测试用：把仓清回「还没拉过」的初始状态。 */
export function resetEntryCardDecorations(): void {
  stateByEntryId.clear();
  subscriptions.clear();
  pending.clear();
  listeners.clear();
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  inflight = 0;
}

/** React 订阅：某个条目当前的装饰状态。entryId 缺省（如订阅预览）视为无装饰。 */
export function useEntryCardDecoration(
  entryId: string | undefined,
): EntryCardDecorationState {
  useEffect(() => {
    if (!entryId) return;
    return subscribeEntry(entryId);
  }, [entryId]);
  return useSyncExternalStore(
    subscribe,
    () => getEntryCardDecorationState(entryId),
    () => getEntryCardDecorationState(entryId),
  );
}
