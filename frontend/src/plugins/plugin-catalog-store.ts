import type { PluginMeta } from "./types";

const STALE_MS = 5 * 60 * 1000;

let snapshot: PluginMeta[] | undefined;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** 写入最新插件目录快照（fetchPlugins / 任意刷新拿到整份清单时同步） */
export function setPluginCatalogSnapshot(list: PluginMeta[] | undefined) {
  snapshot = list;
  fetchedAt = Date.now();
  emit();
}

function ensureCatalogLoaded() {
  // 单测环境不发起网络请求，直接走无目录回退
  if (import.meta.env.MODE === "test") return;
  const now = Date.now();
  if (inflight) return;
  if (snapshot && now - fetchedAt < STALE_MS) return;
  inflight = import("./api")
    .then(({ fetchPlugins }) => fetchPlugins())
    .then((list) => {
      snapshot = list;
      fetchedAt = Date.now();
      emit();
    })
    .catch(() => {
      // 失败也记时间，避免每次挂载都重试；保留旧快照
      fetchedAt = Date.now();
    })
    .finally(() => {
      inflight = null;
    });
}

export function subscribePluginCatalog(listener: () => void) {
  listeners.add(listener);
  ensureCatalogLoaded();
  return () => {
    listeners.delete(listener);
  };
}

export function getPluginCatalogSnapshot() {
  return snapshot;
}
