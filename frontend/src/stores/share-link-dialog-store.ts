import { create } from "zustand";
import type { ShareDialogPreset } from "@/lib/share-links";

/**
 * 全局「分享链接」对话框的打开状态（issue #26）。
 *
 * 唤起入口分散在订阅 / 文件夹 / 智能文件夹的右键菜单里，而右键菜单一点就卸载，
 * 所以按本项目惯例（filter-editor-store / image-preview-store）用一个 zustand store
 * 承载打开状态与预设范围，对话框本身挂在 App 顶层。
 */
interface ShareLinkDialogStore {
  open: boolean;
  /** 预设的分享目标（目标类型 / id / key / 订阅数组 / 展示名）；关闭时清空 */
  preset: ShareDialogPreset | null;
  openShareLinkDialog: (preset: ShareDialogPreset) => void;
  closeShareLinkDialog: () => void;
}

export const useShareLinkDialogStore = create<ShareLinkDialogStore>((set) => ({
  open: false,
  preset: null,
  openShareLinkDialog: (preset) => set({ open: true, preset }),
  closeShareLinkDialog: () => set({ open: false, preset: null }),
}));
