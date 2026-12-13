import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { showToast } from "@/stores/toast-store";
import { fetchPluginGrants, savePluginGrants } from "./api";
import { toGrantsInput, type GrantEntry, type PluginGrants } from "./grants";
import { refreshPluginAreas } from "./useAreas";

/**
 * K0 · F3 插件页的授权开关（「声明 ≠ 授权」）。
 *
 * 插件在 manifest 里**声明**它要什么能力 / 出网域名；用户在这里逐条决定**给不给**。
 * 开关状态一变，`areas` 贡献表就会变（贡献级 `requirePermissions` 没授权的贡献宿主不下发），
 * 所以保存成功后要 `refreshPluginAreas()`，挂点才会立刻零残留。
 *
 * 零残留：读不到授权（老后端没这个接口 / 503）就整块不渲染 —— 宿主退回「声明即放行」的旧行为，
 * 这时给用户看一组点不动的开关只会误导。
 *
 * 不依赖 react-query：插件页的既有单测没有包 `QueryClientProvider`，这里只是一次读 + 一次写，
 * 自带状态机足够（与 `useAreas` 同一取舍）。
 */

interface GrantGroupProps {
  title: string;
  entries: GrantEntry[];
  disabled: boolean;
  onToggle: (value: string, granted: boolean) => void;
}

function GrantGroup({ title, entries, disabled, onToggle }: GrantGroupProps) {
  const { t } = useTranslation();
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      {entries.map((entry) => (
        <div
          key={entry.value}
          className="flex items-center justify-between gap-3"
          data-slot="plugin-grant-row"
          data-grant={entry.value}
        >
          <div className="min-w-0">
            <p className="truncate text-sm text-foreground">{entry.value}</p>
            {/* 这条授权是谁写的：升级播种（老库带过来的）还是用户手动开的 */}
            <p className="text-[11px] text-muted-foreground/70">
              {entry.granted
                ? t(`plugin_grants.source.${entry.source ?? "user"}`)
                : t("plugin_grants.ungranted")}
            </p>
          </div>
          <HeroSwitch
            aria-label={entry.value}
            isSelected={entry.granted}
            isDisabled={disabled}
            onChange={(checked: boolean) => onToggle(entry.value, checked)}
          />
        </div>
      ))}
    </div>
  );
}

export interface PluginGrantsPanelProps {
  pluginId: string;
}

export function PluginGrantsPanel({ pluginId }: PluginGrantsPanelProps) {
  const { t } = useTranslation();
  const [data, setData] = useState<PluginGrants | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // 开关先动（乐观），后端回执回来再对齐；失败回滚
  const [draft, setDraft] = useState<PluginGrants | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => fetchPluginGrants(pluginId))
      .then((grants) => {
        if (!alive) return;
        setData(grants);
        setDraft(grants);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [pluginId]);

  if (loading) {
    return (
      <p className="border-t border-border/50 px-3.5 py-2 text-xs text-muted-foreground">
        {t("plugin_grants.loading")}
      </p>
    );
  }
  if (failed || !draft) return null;

  const empty = draft.capabilityEntries.length === 0 && draft.hostEntries.length === 0;
  const locked = draft.builtin || saving;

  const toggle = (group: "capability" | "host", value: string, granted: boolean) => {
    const patch = (entries: GrantEntry[]) =>
      entries.map((entry) =>
        entry.value === value
          ? { ...entry, granted, source: granted ? ("user" as const) : null }
          : entry,
      );
    const next: PluginGrants =
      group === "capability"
        ? { ...draft, capabilityEntries: patch(draft.capabilityEntries) }
        : { ...draft, hostEntries: patch(draft.hostEntries) };
    setDraft(next);
    setSaving(true);
    Promise.resolve()
      .then(() => savePluginGrants(pluginId, toGrantsInput(next)))
      .then(async (saved) => {
        setData(saved);
        setDraft(saved);
        // 授权变了 ⇒ 哪些贡献该下发也变了
        await refreshPluginAreas();
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        showToast(`${t("plugin_grants.save_failed")}：${reason}`);
        setDraft(data);
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="space-y-3 border-t border-border/50 px-3.5 py-3" data-slot="plugin-grants">
      <div>
        <div className="text-sm font-medium">{t("plugin_grants.title")}</div>
        <p className="mt-0.5 text-[11px] text-muted-foreground/70">
          {draft.builtin ? t("plugin_grants.builtin") : t("plugin_grants.hint")}
        </p>
      </div>
      {empty ? (
        <p className="text-xs text-muted-foreground">{t("plugin_grants.empty")}</p>
      ) : (
        <>
          <GrantGroup
            title={t("plugin_grants.capabilities")}
            entries={draft.capabilityEntries}
            disabled={locked}
            onToggle={(value, granted) => toggle("capability", value, granted)}
          />
          <GrantGroup
            title={t("plugin_grants.hosts")}
            entries={draft.hostEntries}
            disabled={locked}
            onToggle={(value, granted) => toggle("host", value, granted)}
          />
        </>
      )}
    </div>
  );
}
