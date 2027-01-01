import { useSettingsModalStore } from "@/stores/settings-modal-store";

/** 沙箱插件请求宿主做的导航目标（与 bridge / SandboxFrame 同口径）。 */
export type PluginNavigateTarget = {
  viewId?: string;
  entryId?: string;
  settings?: boolean;
};

export interface PluginNavigateDeps {
  /** 选中条目（主内容区列表上下文；面板 / 页面模态框这类没有列表的入口可不传） */
  selectEntry?: (entryId: string) => void;
  /** 切到同插件的另一个视图；宿主先补 owner 前缀再交给路由 */
  openView?: (viewId: string) => void;
}

/**
 * 主视图 / 面板 / 页面模态框共用的 navigate 处理器。
 *
 * 优先级与 bridge 协议一致：entryId → settings → viewId（`handleNavigate` 同序）。
 * 没有列表上下文的入口只接 settings 这条 store 调用；entryId / viewId 在该上下文
 * 没有对应依赖时静默忽略，与旧「没接 onNavigate 就丢掉」的行为一致。
 */
export function createPluginNavigate(deps: PluginNavigateDeps) {
  return (target: PluginNavigateTarget): void => {
    if (target.entryId) {
      deps.selectEntry?.(target.entryId);
      return;
    }
    if (target.settings) {
      useSettingsModalStore.getState().openWithTab("plugins");
      return;
    }
    if (target.viewId) {
      deps.openView?.(target.viewId);
    }
  };
}
