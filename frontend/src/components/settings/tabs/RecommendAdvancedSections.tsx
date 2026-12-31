import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Spinner } from "@heroui/react";
import { BrainCircuit, RefreshCw, Search, Database } from "lucide-react";
import {
  diagnoseRecommendEntry,
  getRecommendMemoryStatus,
  refreshRecommendMemory,
} from "@/api";
import type {
  MemoryStatus,
  RecommendDiagnosis,
} from "@/types/api";
import {
  clearPluginProvider,
  fetchProviders,
  selectProvider,
  MEMORY_PROVIDER_KIND,
} from "@/plugins/api";
import type { PluginProvider } from "@/plugins/types";
import { SectionCard, SettingRow } from "@/components/settings/settings-primitives";
import { Select } from "@/components/ui/select";
import { PluginLogo } from "@/plugins/plugin-icon";
import { showToast } from "@/stores/toast-store";
import { formatDateTime } from "@/lib/table-utils";
import { cn } from "@/lib/utils";

const PROVIDER_SEP = "::";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * 条目诊断（设置 → 高级）：输入 entryId 调 GET /api/recommend/diagnose，
 * 展示新结构：进入 / 未进入、得分拆解、命中的少看约束、外部记忆命中与跳过原因。
 */
export function EntryDiagnosisSection() {
  const { t } = useTranslation();
  const [entryId, setEntryId] = useState("");
  const [diagnosis, setDiagnosis] = useState<RecommendDiagnosis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    const id = entryId.trim();
    if (!id || loading) return;
    setLoading(true);
    setError(null);
    setDiagnosis(null);
    try {
      const result = await diagnoseRecommendEntry(id);
      setDiagnosis(result);
    } catch (e) {
      setError(errorText(e, t("recommend_settings.diagnosis_failed")));
    } finally {
      setLoading(false);
    }
  }, [entryId, loading, t]);

  return (
    <SectionCard
      icon={<Search className="size-4" aria-hidden="true" />}
      title={t("recommend_settings.diagnosis_title")}
      description={t("recommend_settings.diagnosis_desc")}
    >
      <div className="space-y-3 px-1 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="text"
            value={entryId}
            onChange={(event) => setEntryId(event.target.value)}
            placeholder={t("recommend_settings.diagnosis_placeholder")}
            aria-label={t("recommend_settings.diagnosis_placeholder")}
            className="h-9 min-w-[180px] flex-1 text-sm"
          />
          <Button
            size="sm"
            variant="primary"
            isDisabled={loading || !entryId.trim()}
            onPress={() => void run()}
          >
            {loading ? <Spinner size="sm" /> : null}
            {t("recommend_settings.diagnosis_run")}
          </Button>
        </div>

        {error ? (
          <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        {diagnosis ? (
          <div className="space-y-3 text-sm">
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">
                {diagnosis.entryTitle || t("recommend_settings.diagnosis_untitled")}
              </div>
              {diagnosis.entryAuthor ? (
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {t("recommend_settings.diagnosis_author", {
                    author: diagnosis.entryAuthor,
                  })}
                </div>
              ) : null}
              <div className="mt-0.5 text-xs text-muted-foreground">
                {diagnosis.recommended
                  ? t("recommend_settings.diagnosis_in", {
                      position: diagnosis.position ?? "—",
                    })
                  : t("recommend_settings.diagnosis_out")}
              </div>
              {diagnosis.entryTags && diagnosis.entryTags.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {diagnosis.entryTags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-secondary/60 px-2 py-0.5 text-[11px] text-foreground/85"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {typeof diagnosis.score === "number" && (
                <span>{t("recommend_settings.diagnosis_score", { score: diagnosis.score.toFixed(2) })}</span>
              )}
              {typeof diagnosis.source === "number" && (
                <span>{t("recommend_settings.diagnosis_source", { source: diagnosis.source })}</span>
              )}
              {diagnosis.interestBucket ? (
                <span>{t("recommend_settings.diagnosis_bucket", { bucket: diagnosis.interestBucket })}</span>
              ) : null}
              {diagnosis.slot ? (
                <span>{t("recommend_settings.diagnosis_slot", { slot: diagnosis.slot })}</span>
              ) : null}
            </div>

            {diagnosis.reasons && diagnosis.reasons.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("recommend_settings.diagnosis_reasons")}
                </div>
                <ul className="flex flex-wrap gap-1.5">
                  {diagnosis.reasons.map((reason) => (
                    <li
                      key={reason.label}
                      className="rounded-full bg-secondary/60 px-2 py-0.5 text-xs text-foreground/85"
                    >
                      {reason.label}
                      {reason.impact ? ` · ${reason.impact}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {diagnosis.constraintHits && diagnosis.constraintHits.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("recommend_settings.diagnosis_constraints")}
                </div>
                <ul className="space-y-1">
                  {diagnosis.constraintHits.map((constraint) => (
                    <li
                      key={`${constraint.dimension}:${constraint.value}`}
                      className="flex flex-wrap gap-x-2 text-xs text-muted-foreground"
                    >
                      <span>
                        {t(`recommend_settings.constraint_dimension_${constraint.dimension}`)}
                      </span>
                      <span className="text-foreground/85">{constraint.label || constraint.value}</span>
                      {typeof diagnosis.constraintMultiplier === "number" && (
                        <span>×{diagnosis.constraintMultiplier.toFixed(2)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {diagnosis.externalMemory && diagnosis.externalMemory.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("recommend_settings.diagnosis_memory_hit")}
                  {typeof diagnosis.memoryBonus === "number" && (
                    <span className="ml-1.5 text-foreground/85">
                      +{diagnosis.memoryBonus.toFixed(2)}
                    </span>
                  )}
                </div>
                <ul className="space-y-1">
                  {diagnosis.externalMemory.map((hit) => (
                    <li
                      key={hit.id}
                      className="flex flex-wrap gap-x-2 text-xs text-muted-foreground"
                    >
                      <span className="text-foreground/85">{hit.title}</span>
                      {hit.source ? <span className="text-muted-foreground/70">{hit.source}</span> : null}
                      <span className="tabular-nums">+{hit.bonus.toFixed(2)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {diagnosis.skipReasons && diagnosis.skipReasons.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  {t("recommend_settings.diagnosis_skip_reasons")}
                </div>
                <ul className="space-y-1">
                  {diagnosis.skipReasons.map((reason) => (
                    <li key={reason} className="text-xs text-muted-foreground">
                      {reason}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {(() => {
              const trace = diagnosis.trace ?? diagnosis.breakdown;
              if (!trace || trace.length === 0) return null;
              return (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-foreground">
                    {t("recommend_settings.diagnosis_breakdown")}
                  </div>
                  <ul className="space-y-1">
                    {trace.map((item) => (
                      <li
                        key={item.key}
                        className="flex flex-wrap gap-x-2 text-xs text-muted-foreground"
                      >
                        <span className="text-foreground/85">{item.label}</span>
                        {typeof item.delta === "number" && (
                          <span className="tabular-nums">
                            {item.delta >= 0 ? "+" : ""}
                            {item.delta.toFixed(2)}
                          </span>
                        )}
                        {typeof item.multiplier === "number" && (
                          <span className="tabular-nums">×{item.multiplier.toFixed(2)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}
          </div>
        ) : null}
      </div>
    </SectionCard>
  );
}

/**
 * 外部记忆（设置 → 高级）：选择 / 清除已安装的 memory Provider，
 * 展示未配置 / 已连接 / 上次召回 / 缓存 / 错误，可手动刷新。
 */
export function MemoryProviderSection() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<PluginProvider[]>([]);
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [list, memory] = await Promise.all([
        fetchProviders(MEMORY_PROVIDER_KIND).catch(() => []),
        getRecommendMemoryStatus().catch(() => null),
      ]);
      setProviders(list);
      setStatus(memory);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRefresh = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refreshRecommendMemory().catch(() => undefined);
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.memory_refresh_failed")));
    } finally {
      setBusy(false);
    }
  }, [busy, refresh, t]);

  const current = status?.provider
    ? providers.find(
        (p) => p.pluginId === status.provider!.pluginId && p.id === status.provider!.id,
      )
    : undefined;

  const selectValue = current
    ? `${current.pluginId}${PROVIDER_SEP}${current.id}`
    : "";

  const handleSelect = async (next: string) => {
    if (busy) return;
    if (!next) {
      await handleClear();
      return;
    }
    const sep = next.indexOf(PROVIDER_SEP);
    if (sep < 0) return;
    const pluginId = next.slice(0, sep);
    const id = next.slice(sep + PROVIDER_SEP.length);
    setBusy(true);
    try {
      await selectProvider(MEMORY_PROVIDER_KIND, pluginId, id);
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.memory_save_failed")));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await clearPluginProvider(MEMORY_PROVIDER_KIND);
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.memory_clear_failed")));
    } finally {
      setBusy(false);
    }
  };

  const connected = status?.configured && status.connected;

  return (
    <SectionCard
      icon={<Database className="size-4" aria-hidden="true" />}
      title={t("recommend_settings.memory_title")}
      description={t("recommend_settings.memory_desc")}
      action={
        <Button
          size="sm"
          variant="outline"
          isDisabled={busy || loading}
          onPress={() => void handleRefresh()}
          aria-label={t("recommend_settings.memory_refresh")}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </Button>
      }
    >
      <div className="space-y-3 px-1 py-2.5">
        <SettingRow label={t("recommend_settings.memory_provider")}>
          <Select
            ariaLabel={t("recommend_settings.memory_provider")}
            className="max-w-xs"
            value={selectValue}
            onChange={(next) => void handleSelect(next)}
            disabled={busy || loading}
            options={[
              { value: "", label: t("recommend_settings.memory_none") },
              ...providers.map((p) => ({
                value: `${p.pluginId}${PROVIDER_SEP}${p.id}`,
                label: p.label || p.id,
                icon: <PluginLogo icon={p.icon} className="size-4 object-contain" />,
              })),
            ]}
          />
          {status?.configured ? (
            <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void handleClear()}>
              {t("recommend_settings.memory_clear")}
            </Button>
          ) : null}
        </SettingRow>

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" />
            {t("recommend_settings.loading")}
          </div>
        ) : (
          <div className="space-y-1.5 rounded-field border border-border/60 bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <BrainCircuit className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span
                className={cn(
                  "font-medium",
                  connected ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {status?.configured
                  ? connected
                    ? t("recommend_settings.memory_connected")
                    : t("recommend_settings.memory_not_connected")
                  : t("recommend_settings.memory_not_configured")}
              </span>
              {status?.provider?.label ? <span>· {status.provider.label}</span> : null}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>
                {t("recommend_settings.memory_last_used", {
                  time: status?.lastRecallAt ? formatDateTime(status.lastRecallAt) : "—",
                })}
              </span>
              <span>
                {t("recommend_settings.memory_cached", {
                  count: status?.itemCount ?? 0,
                })}
              </span>
              {status?.cacheExpiresAt ? (
                <span>
                  {t("recommend_settings.memory_cache_expires", {
                    time: formatDateTime(status.cacheExpiresAt),
                  })}
                </span>
              ) : null}
            </div>
            {status?.lastError ? (
              <p className="text-destructive">{status.lastError}</p>
            ) : null}
            {!status?.configured && providers.length === 0 ? (
              <p>{t("recommend_settings.memory_no_plugin")}</p>
            ) : null}
          </div>
        )}
      </div>
    </SectionCard>
  );
}
