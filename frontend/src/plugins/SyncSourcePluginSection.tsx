import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@heroui/react";
import { showToast } from "@/stores/toast-store";
import { fetchProviders, fetchSyncSourceStatus, selectProvider } from "./api";
import type { PluginMeta, PluginProvider } from "./types";
import { PluginIcon } from "./icons";
import { Select } from "@/components/ui/select";
import { SyncSourceStatusPanel } from "./SyncSourceStatusPanel";

/** Provider kind 约定值（总计划 §2.1）。 */
export const SYNC_SOURCE_KIND = "sync.source";

/** Provider 选择值里 pluginId 与 provider id 的分隔符（与既有 Provider 选择口径一致）。 */
const REF_SEP = "::";

/**
 * 挂在声明了 `sync.source` 权限的插件卡片内部的通用同步源区块。
 *
 * 不写死任何具体插件：区块内容由后端下发的 Provider 清单与同步状态决定。
 *  - 当前生效的同步源插件卡片：渲染完整状态面板（上次同步 / 尝试 / 错误 / 警告 / 待同步变更 / 立即同步）；
 *  - 其余声明了该权限的卡片：只提供切换入口（带图标 + 显示名的 Provider 选项 / 设为当前按钮），
 *    不展示别的插件的同步详情；
 *  - 后端只有一个 Provider 时自动生效，前端不出选择器。
 *
 * `kind` 预留：当前只接 `sync.source`，结构按 kind 通用，方便其它 Provider 类复用同一组件。
 */
export function SyncSourcePluginSection({
  plugin,
  kind = SYNC_SOURCE_KIND,
}: {
  plugin: PluginMeta;
  kind?: string;
}) {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<PluginProvider[]>([]);
  const [statusPluginId, setStatusPluginId] = useState("");
  const [statusConfigured, setStatusConfigured] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  const myProviders = useMemo(
    () => providers.filter((p) => p.pluginId === plugin.id),
    [providers, plugin.id],
  );
  const othersExist = providers.some((p) => p.pluginId !== plugin.id);

  const refresh = useCallback(async () => {
    try {
      const [list, status] = await Promise.all([
        fetchProviders(kind),
        fetchSyncSourceStatus(),
      ]);
      setProviders(list);
      setStatusPluginId(status.pluginId);
      setStatusConfigured(status.configured);
    } catch {
      // Provider / 状态读不到：选择区按空态兜底；状态面板自身另有失败重试入口
    }
  }, [kind]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const isActive = statusConfigured && statusPluginId === plugin.id;
  const belongsToThis = statusPluginId === plugin.id;
  const activeProvider = myProviders.find((p) => p.selected);

  const choose = async (provider: PluginProvider) => {
    if (savingId) return;
    setSavingId(provider.id);
    try {
      await selectProvider(kind, provider.pluginId, provider.id);
      await refresh();
    } catch (error) {
      showToast(
        `${t("plugins.providers_save_failed")}：${
          error instanceof Error ? error.message : ""
        }`,
      );
    } finally {
      setSavingId(null);
    }
  };

  const renderSelect =
    othersExist || myProviders.length > 1;

  return (
    <div className="space-y-2.5 border-t border-border/50 px-3.5 py-3">
      {!belongsToThis && (
        <div className="flex items-center gap-2">
          <PluginIcon
            name={plugin.icon}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {plugin.name}
          </span>
        </div>
      )}

      {!plugin.enabled && (
        <p
          data-slot="sync-plugin-paused"
          className="rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
        >
          {t("plugins.sync_paused_preserved", { plugin: plugin.name })}
        </p>
      )}

      {belongsToThis ? (
        <SyncSourceStatusPanel
          icon={plugin.icon}
          name={plugin.name}
          active={isActive}
          pluginEnabled={plugin.enabled}
        />
      ) : myProviders.length === 0 ? (
        plugin.enabled && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("plugins.sync_manage_hint")}
          </p>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {renderSelect && (
            <Select
              ariaLabel={plugin.name}
              className="max-w-xs"
              value={
                activeProvider
                  ? `${activeProvider.pluginId}${REF_SEP}${activeProvider.id}`
                  : ""
              }
              options={myProviders.map((p) => ({
                value: `${p.pluginId}${REF_SEP}${p.id}`,
                label: p.label || p.id,
                icon: <PluginIcon name={p.icon} className="size-4" />,
              }))}
              disabled={savingId !== null}
              onChange={(next) => {
                const sep = next.indexOf(REF_SEP);
                if (sep < 0) return;
                const id = next.slice(sep + REF_SEP.length);
                const target = myProviders.find((p) => p.id === id);
                if (target) void choose(target);
              }}
            />
          )}
          <Button
            size="sm"
            variant="outline"
            isDisabled={savingId !== null}
            onPress={() => {
              const target = activeProvider ?? myProviders[0];
              if (target) void choose(target);
            }}
          >
            {t("plugins.sync_source_set_active")}
          </Button>
        </div>
      )}
    </div>
  );
}
