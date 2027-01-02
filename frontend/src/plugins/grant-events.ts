/**
 * 插件授权变更事件：宿主效果生效门控要知道「owner 插件的授权被撤/重新授予」。
 *
 * 授权写入口只有设置页的 `savePluginGrants`（api.ts）。它成功后广播本事件，
 * 避免渲染层和插件页各自维护一套授权状态。
 */
const GRANTS_CHANGED_EVENT = "krss:plugin-grants-changed";

export function notifyPluginGrantsChanged(pluginId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ pluginId: string }>(GRANTS_CHANGED_EVENT, {
      detail: { pluginId },
    }),
  );
}

/** 订阅授权变更；回调参数为发生变更的插件 id（未知时为 undefined）。 */
export function subscribePluginGrantsChanged(
  listener: (pluginId?: string) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event): void => {
    const detail = (event as CustomEvent<{ pluginId?: string }>).detail;
    listener(detail?.pluginId);
  };
  window.addEventListener(GRANTS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(GRANTS_CHANGED_EVENT, handler);
}
