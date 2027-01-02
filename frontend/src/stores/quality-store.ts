import { create } from "zustand";
import type { EntryQualityItem } from "@/types/settings";

/**
 * 列表 / 正文的 AI 质量标签缓存（issue #12 阶段二）。
 *
 * 由 `useListQualityLabels` 批量拉取后写进来，卡片 / 正文只读这里，避免每项各发一次请求。
 * key 是 entryId（字符串），未打分的条目不会出现在 labels 里 —— 卡片据此「不显示任何东西」。
 */
interface QualityState {
  labels: Record<string, EntryQualityItem>;
  setLabels: (items: Record<string, EntryQualityItem>) => void;
  setLabel: (entryId: string, item: EntryQualityItem) => void;
}

/** 判断 incoming 是否比 current 旧：两者都带 updatedAt 且 incoming 更早时丢弃，防乱序轮询覆盖新值。 */
function isOlderQuality(
  current: EntryQualityItem | undefined,
  incoming: EntryQualityItem,
): boolean {
  if (!current?.updatedAt || !incoming.updatedAt) return false;
  const currentMs = Date.parse(current.updatedAt);
  const incomingMs = Date.parse(incoming.updatedAt);
  if (Number.isNaN(currentMs) || Number.isNaN(incomingMs)) return false;
  return incomingMs < currentMs;
}

export const useQualityStore = create<QualityState>((set) => ({
  labels: {},
  setLabels: (items) =>
    set((state) => {
      const next = { ...state.labels };
      let changed = false;
      for (const [entryId, item] of Object.entries(items)) {
        if (isOlderQuality(next[entryId], item)) continue;
        next[entryId] = item;
        changed = true;
      }
      return changed ? { labels: next } : state;
    }),
  // 人工纠错/重新评分响应是权威结果，强制覆盖。
  setLabel: (entryId, item) =>
    set((state) => ({ labels: { ...state.labels, [entryId]: item } })),
}));
