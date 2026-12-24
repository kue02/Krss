import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Disclosure } from "@heroui/react";
import { showToast } from "@/stores/toast-store";
import { HeroSwitch } from "@/components/ui/hero-switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { fetchPluginGrants, savePluginGrants } from "./api";
import { refreshPluginAreas } from "./useAreas";
import {
  emptyGrants,
  type GrantEntry,
  type PluginGrants,
} from "./grants";

/**
 * 插件授权面板（已安装卡片内）。
 *
 * 默认折起：标题行带「已授权 n / 共 m」摘要，展开后每条单行（说明 + 原始词 + 开关），
 * 收进 tooltip 的只有授权来源。读不到授权时整块不渲染（不给用户一组点不动的开关）。
 */
export function PluginGrantsPanel({ pluginId }: { pluginId: string }) {
  const { t, i18n } = useTranslation();
  const [grants, setGrants] = useState<PluginGrants>(() => emptyGrants(pluginId));
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchPluginGrants(pluginId)
      .then((result) => {
        if (cancelled) return;
        setGrants(result);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pluginId]);

  if (failed) return null;
  if (!loaded) return null;

  const total = grants.capabilityEntries.length + grants.hostEntries.length;
  // 内置插件不逐条授权，声明即视为已授予（与开关禁用态一致）。
  const grantedCount = grants.builtin
    ? total
    : [...grants.capabilityEntries, ...grants.hostEntries].filter((row) => row.granted).length;

  const persist = async (old: PluginGrants, next: PluginGrants) => {
    setSaving(true);
    try {
      const saved = await savePluginGrants(pluginId, {
        capabilities: next.capabilityEntries
          .filter((row) => row.granted && !row.unknown)
          .map((row) => row.value),
        hosts: next.hostEntries.filter((row) => row.granted).map((row) => row.value),
      });
      setGrants(saved);
      // 授权变了 ⇒ 贡献级 requirePermissions 的下发结果也变了：重新拉一次 areas 贡献表
      // （必须走 useAreas 的 refreshPluginAreas，才会更新模块级缓存并通知各挂点）。
      await refreshPluginAreas();
    } catch (error) {
      showToast(
        `${t("plugin_grants.save_failed")}：${error instanceof Error ? error.message : ""}`,
      );
      // 失败回滚到保存前的状态，不保留乐观翻转。
      setGrants(old);
    } finally {
      setSaving(false);
    }
  };

  const toggleEntry = (kind: "capability" | "host", value: string) => {
    if (grants.builtin || saving) return;
    const patch = (rows: GrantEntry[]): GrantEntry[] =>
      rows.map((row) =>
        row.value === value ? { ...row, granted: !row.granted } : row,
      );
    const old = grants;
    const next: PluginGrants = {
      ...grants,
      capabilityEntries:
        kind === "capability" ? patch(grants.capabilityEntries) : grants.capabilityEntries,
      hostEntries: kind === "host" ? patch(grants.hostEntries) : grants.hostEntries,
    };
    void persist(old, next);
  };

  const describe = (entry: GrantEntry): string => {
    const lang = i18n.language?.startsWith("en") ? "en" : "zh";
    if (entry.description) {
      return lang === "en"
        ? entry.description.en || entry.description.zh
        : entry.description.zh || entry.description.en;
    }
    const i18nKey = `plugins.permission_${entry.value}`;
    const translated = t(i18nKey);
    return translated === i18nKey ? entry.value : translated;
  };

  const renderRow = (kind: "capability" | "host", entry: GrantEntry) => {
    const disabled = grants.builtin || entry.unknown;
    const sourceLabel = entry.source ? t(`plugin_grants.source.${entry.source}`) : t("plugin_grants.ungranted");
    const isHost = kind === "host";
    const isWildcard = isHost && entry.value === "*";
    // 能力词：人话说明为主、原始词为次级小字；域名：直接显示域名（通配 * 换成说明 + 星号），不重复渲染两遍。
    const label = entry.unknown
      ? t("plugin_grants.unknown")
      : isHost
        ? isWildcard
          ? t("plugin_grants.wildcard_host")
          : entry.value
        : describe(entry);
    const showCode = !isHost || isWildcard;
    return (
      <div
        key={`${kind}:${entry.value}`}
        data-slot="plugin-grant-row"
        data-grant={entry.value}
        className={cn(
          "flex h-8 items-center gap-2 rounded-md px-2",
          disabled ? "opacity-70" : "",
        )}
      >
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                aria-label={sourceLabel}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <span className="truncate text-xs text-foreground">{label}</span>
                {showCode && (
                  <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                    {entry.value}
                  </span>
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent>{sourceLabel}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <HeroSwitch
          isSelected={entry.granted}
          isDisabled={disabled || saving}
          onChange={() => toggleEntry(kind, entry.value)}
          aria-label={label}
        />
      </div>
    );
  };

  return (
    <div data-slot="plugin-grants" className="mt-2">
      <Disclosure className="rounded-xl border border-border bg-card">
        <Disclosure.Heading>
          <Disclosure.Trigger
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
            aria-label={t("plugin_grants.title")}
          >
            <span className="text-xs font-medium">{t("plugin_grants.title")}</span>
            <span className="text-[10.5px] tabular-nums text-muted-foreground">
              {t("plugin_grants.summary", { granted: grantedCount, total })}
            </span>
            <Disclosure.Indicator className="ml-auto size-4 text-muted-foreground" />
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body className="px-3 pb-3">
            <p className="mb-2 text-[10.5px] text-muted-foreground">
              {t("plugin_grants.hint")}
            </p>
            {grants.builtin && (
              <p className="mb-2 text-[10.5px] text-muted-foreground">
                {t("plugin_grants.builtin")}
              </p>
            )}
            {total === 0 ? (
              <p className="text-xs text-muted-foreground">{t("plugin_grants.empty")}</p>
            ) : (
              <div className="space-y-2">
                {grants.capabilityEntries.length > 0 && (
                  <section>
                    <h4 className="mb-1 text-[10.5px] font-medium text-muted-foreground">
                      {t("plugin_grants.capabilities")}
                    </h4>
                    <div className="space-y-0.5">
                      {grants.capabilityEntries.map((entry) => renderRow("capability", entry))}
                    </div>
                  </section>
                )}
                {grants.hostEntries.length > 0 && (
                  <section>
                    <h4 className="mb-1 text-[10.5px] font-medium text-muted-foreground">
                      {t("plugin_grants.hosts")}
                    </h4>
                    <div className="max-h-40 space-y-0.5 overflow-y-auto">
                      {grants.hostEntries.map((entry) => renderRow("host", entry))}
                    </div>
                  </section>
                )}
              </div>
            )}
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </div>
  );
}
