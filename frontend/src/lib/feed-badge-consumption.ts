import { useSyncExternalStore } from "react";

/** 已消费的一次性徽标：feedId → badgeKey → 当时的状态 token（changedAt|revision） */
type ConsumedStore = Record<string, Record<string, string>>;

const STORAGE_KEY = "krss.feedBadgeConsumed.v1";

function normalizeStore(raw: unknown): ConsumedStore {
  if (!raw || typeof raw !== "object") return {};
  const out: ConsumedStore = {};
  for (const [feedId, badges] of Object.entries(raw as Record<string, unknown>)) {
    if (!feedId || !badges || typeof badges !== "object") continue;
    const clean: Record<string, string> = {};
    for (const [key, token] of Object.entries(badges as Record<string, unknown>)) {
      if (key && typeof token === "string" && token) clean[key] = token;
    }
    if (Object.keys(clean).length > 0) out[feedId] = clean;
  }
  return out;
}

function readStore(): ConsumedStore {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return normalizeStore(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeStore(store: ConsumedStore) {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(store).length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 隐私模式 / 配额满时忽略：消费状态在本次页面会话内仍生效
  }
}

let snapshot: ConsumedStore = readStore();
const listeners = new Set<() => void>();

function emit(next: ConsumedStore) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function subscribeFeedBadgeConsumed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFeedBadgeConsumedSnapshot(): ConsumedStore {
  return snapshot;
}

/** 当前快照（不用 hook 的地方用） */
export function useFeedBadgeConsumed(): ConsumedStore {
  return useSyncExternalStore(
    subscribeFeedBadgeConsumed,
    getFeedBadgeConsumedSnapshot,
    getFeedBadgeConsumedSnapshot,
  );
}

/**
 * 把若干个一次性徽标记为已消费（token 必须等于当时的 changedAt|revision，状态一变自然失效）。
 * 返回是否真的写入了新状态（没有变化时不触发订阅者重渲染）。
 */
export function consumeFeedBadges(
  feedId: string | undefined,
  entries: ReadonlyArray<{ key: string; token: string }>,
): boolean {
  if (!feedId || entries.length === 0) return false;
  const current = snapshot[feedId] ?? {};
  let changed = false;
  const nextBadges: Record<string, string> = { ...current };
  for (const entry of entries) {
    if (!entry.key || !entry.token) continue;
    if (nextBadges[entry.key] === entry.token) continue;
    nextBadges[entry.key] = entry.token;
    changed = true;
  }
  if (!changed) return false;
  emit({ ...snapshot, [feedId]: nextBadges });
  writeStore(snapshot);
  return true;
}

/** 测试用：重置模块缓存与订阅者（不改 localStorage，避免跨用例污染真实环境）。 */
export function resetFeedBadgeConsumedForTest(store: ConsumedStore = {}) {
  snapshot = normalizeStore(store);
  listeners.forEach((listener) => listener());
}