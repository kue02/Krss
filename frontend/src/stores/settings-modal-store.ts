import { create } from "zustand";
import type { SettingsTabDeepLink } from "@/components/settings/SettingsModal";
import type { ListViewType } from "@/types/api";

/**
 * 设置弹窗的开关。
 *
 * 原来开关是 Sidebar 里的 useState，弹窗「内部」关不掉它 —— 而自动化页里
 * 「查看已静音条目」这类跳转需要「切视图 + 关设置」一起发生。放进 store 后两边都能改。
 *
 * `initialTab` 是「打开时落在哪一页」的一次性指令（`openWithTab` 设置、打开时
 * 由 `consumeInitialTab` 读取并清空，否则下次手动打开设置还会跳到那一页）。
 * `appearanceRequest` 是外观页内部的二级深链（落到「视图」子标签 + 指定视图面板），
 * 由 `AppearanceSettings` 挂载时读取，并在已挂载时按 `nonce` 变化实时响应；
 * 关设置或普通方式打开设置时清空，避免下次手动打开再跳走。
 */
export interface AppearanceRequest {
  view: ListViewType;
  nonce: number;
}

/** 每次「布局和外观…」都换 nonce：同一视图重复请求也能重新跳到对应面板 */
let appearanceRequestNonce = 0;

interface SettingsModalStore {
  open: boolean;
  setOpen: (open: boolean) => void;
  close: () => void;
  initialTab: SettingsTabDeepLink | null;
  openWithTab: (tab: SettingsTabDeepLink) => void;
  consumeInitialTab: () => SettingsTabDeepLink | null;
  /** 外观页二级深链：要定位到的视图面板（带 nonce，便于订阅方识别重复请求） */
  appearanceRequest: AppearanceRequest | null;
  /** 打开设置并直达「外观 → 视图」，可选附带要定位的视图面板 */
  openAppearance: (view?: ListViewType) => void;
}

export const useSettingsModalStore = create<SettingsModalStore>((set, get) => ({
  open: false,
  setOpen: (open) =>
    set(open ? { open: true } : { open: false, appearanceRequest: null }),
  close: () => set({ open: false, appearanceRequest: null }),
  initialTab: null,
  openWithTab: (tab) =>
    set({ open: true, initialTab: tab, appearanceRequest: null }),
  consumeInitialTab: () => {
    const { initialTab } = get();
    if (initialTab !== null) set({ initialTab: null });
    return initialTab;
  },
  appearanceRequest: null,
  openAppearance: (view) =>
    set({
      open: true,
      initialTab: "appearance",
      appearanceRequest: {
        view: view ?? "article",
        nonce: ++appearanceRequestNonce,
      },
    }),
}));

/**
 * 个人资料弹窗的开关。
 *
 * 2026-09-20（移动端设置滑不动）：资料弹窗原来是 Sidebar 里的 useState，
 * 弹窗组件也挂在 Sidebar 树下。移动端 Sidebar 装在 Sheet 里 —— Sheet 一关
 * （关侧栏、切订阅都会关），Sidebar 卸载，弹窗跟着被卸载。所以开关与组件
 * 一起搬到 App 顶层（见 `App()`），与 Sheet 平级，不随侧栏卸载。
 */
interface ProfileModalStore {
  open: boolean;
  setOpen: (open: boolean) => void;
  close: () => void;
}

export const useProfileModalStore = create<ProfileModalStore>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  close: () => set({ open: false }),
}));
