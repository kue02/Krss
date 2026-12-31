import { create } from "zustand";
import { ApiError, getSimilarEntries } from "@/api";
import { showToast } from "@/stores/toast-store";
import type { Entry } from "@/types/api";

/**
 * 正文「找相似」（issue #23，参考 GithubStarsManager 的整列表替换交互）。
 *
 * 不是弹层：点条目详情里的「找相似」后，中栏条目列表整体换成相似结果，
 * 顶部锚点横幅写明与哪篇相似，并提供「返回原列表」一键还原。
 * 相似结果里点开另一篇还能继续「找相似」——链式替换（chainDepth 记录层数），
 * 重置一次回到最初的普通列表。切换侧栏订阅 / 搜索跳转等会由列表组件自动退出。
 */
interface SimilarViewState {
  active: boolean;
  anchor: Entry | null;
  entries: Entry[];
  loading: boolean;
  /** 链式找相似：第几层（1 = 第一次找相似） */
  chainDepth: number;
  /** 成功返回 true；失败会 toast 并返回 false，调用方据此决定是否跳转 */
  openSimilar: (anchor: Entry, limit?: number) => Promise<boolean>;
  reset: () => void;
}

export const useSimilarViewStore = create<SimilarViewState>((set, get) => ({
  active: false,
  anchor: null,
  entries: [],
  loading: false,
  chainDepth: 0,

  openSimilar: async (anchor: Entry, limit = 12) => {
    if (get().loading) return false;
    set({ loading: true });
    try {
      const res = await getSimilarEntries(anchor.id, limit);
      set((state) => ({
        active: true,
        anchor,
        entries: res.entries,
        loading: false,
        chainDepth: state.active ? state.chainDepth + 1 : 1,
      }));
      return true;
    } catch (err) {
      set({ loading: false });
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "找相似失败";
      showToast(message);
      return false;
    }
  },

  reset: () =>
    set({ active: false, anchor: null, entries: [], loading: false, chainDepth: 0 }),
}));
