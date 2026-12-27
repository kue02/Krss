import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "@/components/ui/select";
import { showToast } from "@/stores/toast-store";
import { fetchProviders, selectProvider } from "./api";
import type { PluginProvider } from "./types";
import { SyncSourceStatusPanel } from "./SyncSourceStatusPanel";

/** 同步源 Provider 的 kind 约定值（总计划 §2.1）。 */
const SYNC_SOURCE_KIND = "sync.source";

/**
 * Provider 选择区（P4-4，已安装插件页全局区）。
 *
 * 按 kind 分组列出当前可用 Provider，用户切换后落库；插件停用 / 卸载导致 Provider 消失后，
 * 后端解析选中项时回落空，这里的下拉随之显示「未选择」。无可用 Provider 时给空态提示。
 */
const REF_SEP = "::";

export function ProvidersSection() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<PluginProvider[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [savingKind, setSavingKind] = useState<string | null>(null);

  const refresh = async () => {
    try {
      setProviders(await fetchProviders());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoaded(true);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, PluginProvider[]>();
    for (const provider of providers) {
      const list = map.get(provider.kind) ?? [];
      list.push(provider);
      map.set(provider.kind, list);
    }
    return [...map.entries()];
  }, [providers]);

  // kind 友好名：约定值翻人话，未知 kind 原样回退。
  const kindLabel = (kind: string) =>
    kind === SYNC_SOURCE_KIND ? t("plugins.kind_sync_source") : kind;


  if (failed || !loaded) return null;

  if (providers.length === 0) {
    return (
      <div className="space-y-3 px-1.5 py-2">
        <p data-slot="providers-empty" className="text-xs text-muted-foreground">
          {t("plugins.providers_empty")}
        </p>
        <SyncSourceStatusPanel />
      </div>
    );
  }

  const choose = async (kind: string, raw: string) => {
    if (!raw) return;
    const sep = raw.indexOf(REF_SEP);
    if (sep < 0) return;
    const pluginId = raw.slice(0, sep);
    const id = raw.slice(sep + REF_SEP.length);
    setSavingKind(kind);
    try {
      await selectProvider(kind, pluginId, id);
      await refresh();
    } catch (error) {
      showToast(
        `${t("plugins.providers_save_failed")}：${error instanceof Error ? error.message : ""}`,
      );
    } finally {
      setSavingKind(null);
    }
  };

  return (
    <div data-slot="providers" className="space-y-3 px-1.5 py-2">
      {groups.map(([kind, list]) => {
        const selected = list.find((item) => item.selected);
        const value = selected ? `${selected.pluginId}${REF_SEP}${selected.id}` : "";
        const options = list.map((item) => ({
          value: `${item.pluginId}${REF_SEP}${item.id}`,
          label: item.label || item.id,
        }));
        return (
          <div key={kind} className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-xs text-foreground">
              {kindLabel(kind)}
            </span>
            <Select
              ariaLabel={kind}
              className="max-w-sm"
              value={value}
              options={options}
              placeholder={t("plugins.providers_none")}
              disabled={savingKind === kind}
              onChange={(next) => void choose(kind, next)}
            />
          </div>
        );
      })}
      <SyncSourceStatusPanel />
    </div>
  );
}
