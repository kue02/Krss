/**
 * 宿主效果生效门控：归属插件在当前设备是否「已启用且仍持有该效果所需能力」。
 *
 * 只读宿主侧状态，不要求插件配合：
 * - 插件启用态来自目录快照（`usePluginCatalogLite`，启停/卸载返回整份清单时会同步更新）；
 * - 授权来自 `GET /api/plugins/:id/grants`（内置插件视为全授予），授权保存后经 grant events 重查；
 * - 查不到目录 / 查不到授权一律按未生效处理（fail-closed）。
 *
 * 旧数据没有 owner 时按「启用且声明了该能力的插件恰好只有一个」推断候选；0 个或多个都不生效。
 */
import { useEffect, useMemo, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { fetchPluginGrants } from "./api";
import { subscribePluginGrantsChanged } from "./grant-events";
import { usePluginCatalogLite } from "./usePluginCatalog";
import type { PluginMeta } from "./types";

function declaresCapability(plugin: PluginMeta, capability: string): boolean {
  return Array.isArray(plugin.permissions) && plugin.permissions.includes(capability);
}

export function useHostEffectOwnerActive(
  owner: string | undefined,
  capability: string,
  enabled = true,
): boolean {
  // 未登录时没有插件态可言（也不该为效果去拉 /api/plugins）：登录后才订阅目录并重算。
  const authenticated = useAuthStore((state) => state.state) === "authenticated";
  const plugins = usePluginCatalogLite(enabled && authenticated);

  const candidate = useMemo<PluginMeta | undefined>(() => {
    if (!enabled || !authenticated || !plugins) return undefined;
    if (owner) {
      const plugin = plugins.find((item) => item.id === owner);
      return plugin?.enabled ? plugin : undefined;
    }
    const matching = plugins.filter(
      (item) => item.enabled && declaresCapability(item, capability),
    );
    return matching.length === 1 ? matching[0] : undefined;
  }, [enabled, authenticated, plugins, owner, capability]);

  const [grantsEpoch, setGrantsEpoch] = useState(0);
  // 授权结果连同「哪次查询」一起存：候选切换 / 授权事件 / 重查期间 key 不匹配，
  // 派生结果自动回到未授权（fail-closed），不需要在 effect 里同步 setState。
  const [grant, setGrant] = useState<{ key: string; granted: boolean } | null>(
    null,
  );

  useEffect(() => {
    return subscribePluginGrantsChanged((pluginId) => {
      // 没有 pluginId 的广播按全量失效处理（保守）；有则只匹配当前候选。
      if (!pluginId || pluginId === candidate?.id) {
        setGrantsEpoch((epoch) => epoch + 1);
      }
    });
  }, [candidate?.id]);

  const candidateId = candidate?.id;
  const candidateNeedsGrants = Boolean(candidate && !candidate.builtin);
  const grantKey = candidateNeedsGrants && candidateId
    ? `${candidateId}\u0000${capability}\u0000${grantsEpoch}`
    : null;

  useEffect(() => {
    if (!candidateNeedsGrants || !candidateId) return;
    let cancelled = false;
    const key = `${candidateId}\u0000${capability}\u0000${grantsEpoch}`;
    fetchPluginGrants(candidateId)
      .then((grants) => {
        if (cancelled) return;
        const ok =
          grants.builtin ||
          grants.granted.includes(capability) ||
          grants.capabilityEntries.some(
            (entry) => entry.value === capability && entry.granted,
          );
        setGrant({ key, granted: ok });
      })
      .catch(() => {
        if (!cancelled) setGrant({ key, granted: false });
      });
    return () => {
      cancelled = true;
    };
  }, [candidateId, candidateNeedsGrants, capability, grantsEpoch]);

  const granted = candidate
    ? candidate.builtin ||
      (grantKey !== null && grant?.key === grantKey && grant.granted)
    : false;
  return Boolean(candidate && granted);
}
