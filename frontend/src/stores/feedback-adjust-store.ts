import { create } from "zustand";

/**
 * 「调整少看范围」行内面板的当前展开条目。
 *
 * 同一时间只允许一篇条目的行内面板展开（列表里多处各自挂 `FeedbackAdjustTray`，
 * 靠 entry.id 判定是否显示自己的那一个）；「调整」按钮点击即切换，
 * 撤销不感兴趣 / 收起 / Esc 关闭。
 */
interface FeedbackAdjustState {
  activeEntryId: string | null;
  toggle: (entryId: string) => void;
  close: (entryId?: string) => void;
}

export const useFeedbackAdjustStore = create<FeedbackAdjustState>((set) => ({
  activeEntryId: null,
  toggle: (entryId) =>
    set((state) => ({
      activeEntryId: state.activeEntryId === entryId ? null : entryId,
    })),
  close: (entryId) =>
    set((state) =>
      entryId === undefined || state.activeEntryId === entryId
        ? { activeEntryId: null }
        : state,
    ),
}));
