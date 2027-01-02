import { create } from "zustand";

/**
 * 「调整少看范围」行内面板的当前展开实例。
 *
 * 同一时间只允许一个行内面板展开；key 由「宿主实例作用域 + entry.id」组成，
 * 避免同一条目同时出现在背景列表与搜索弹窗（或多份渲染）时互相误关、
 * 重复渲染面板或产生重复 DOM id。
 */
export function makeFeedbackAdjustKey(scope: string, entryId: string): string {
  return `${scope}:${entryId}`;
}

/** 面板 DOM id（供按钮 aria-controls 引用；去掉非字母数字字符） */
export function feedbackAdjustTrayId(key: string): string {
  return `feedback-adjust-tray-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

interface FeedbackAdjustState {
  activeKey: string | null;
  toggle: (key: string) => void;
  /** 不传 key 清空；传 key 只在当前展开项就是它时关闭 */
  close: (key?: string) => void;
}

export const useFeedbackAdjustStore = create<FeedbackAdjustState>((set) => ({
  activeKey: null,
  toggle: (key) =>
    set((state) => ({
      activeKey: state.activeKey === key ? null : key,
    })),
  close: (key) =>
    set((state) =>
      key === undefined || state.activeKey === key
        ? { activeKey: null }
        : state,
    ),
}));
