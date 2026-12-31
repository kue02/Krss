import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Spinner } from "@heroui/react";
import {
  Activity,
  BookOpenText,
  FlaskConical,
  Lightbulb,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  applyRecommendRuleSuggestion,
  createRecommendShadowRule,
  deleteRecommendShadowRule,
  diagnoseRecommendEntry,
  enableRecommendShadowRule,
  generateRecommendBriefing,
  getRecommendBriefing,
  listRecommendRuleSuggestions,
  listRecommendShadowRules,
  listTags,
} from "@/api";
import type {
  RecommendBriefing,
  RecommendDiagnosis,
  RecommendRuleSuggestion,
  RecommendShadowRule,
  Tag,
} from "@/types/api";
import { useFeeds } from "@/hooks/useFeeds";
import { SectionCard, SettingRow } from "@/components/settings/settings-primitives";
import { formatDateTime } from "@/lib/table-utils";
import { showToast } from "@/stores/toast-store";

const inputClass =
  "h-8 min-w-0 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function effectLabelKey(effect: string): string {
  switch (effect) {
    case "more":
      return "more";
    case "less":
      return "less";
    case "focus":
      return "focus";
    case "ignore":
      return "ignore";
    default:
      return effect;
  }
}

function dimensionLabelKey(dimension: string): string {
  switch (dimension) {
    case "feed":
      return "feed";
    case "author":
      return "author";
    case "tag":
      return "tag";
    default:
      return dimension;
  }
}

export function RecommendInsightsSettings() {
  return (
    <div className="space-y-4">
      <RuleSuggestionsCard />
      <ShadowRulesCard />
      <BriefingCard />
      <DiagnosisCard />
    </div>
  );
}

function RuleSuggestionsCard() {
  const { t } = useTranslation();
  const [items, setItems] = useState<RecommendRuleSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await listRecommendRuleSuggestions();
      setItems(response.items ?? []);
    } catch (error) {
      setFailed(true);
      showToast(errorText(error, t("recommend_settings.suggestions_load_failed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const apply = async (item: RecommendRuleSuggestion) => {
    setBusyId(item.id);
    try {
      await applyRecommendRuleSuggestion({
        dimension: item.dimension,
        value: item.value,
        effect: item.effect,
      });
      showToast(t("recommend_settings.suggestion_applied"));
      await load();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.suggestion_apply_failed")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SectionCard
      icon={<Lightbulb className="size-4" />}
      title={t("recommend_settings.suggestions_title")}
      description={t("recommend_settings.suggestions_desc")}
      descriptionMode="inline"
    >
      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Spinner size="sm" />
        </div>
      ) : failed ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
          <span>{t("recommend_settings.suggestions_load_failed")}</span>
          <Button size="sm" variant="ghost" onPress={() => void load()}>
            <RefreshCw className="size-3.5" />
            {t("actions.retry")}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="px-1 py-3 text-xs text-muted-foreground">
          {t("recommend_settings.suggestions_empty")}
        </p>
      ) : (
        <div className="divide-y divide-border/50">
          {items.map((item) => (
            <SettingRow
              key={item.id}
              label={`${item.label} · ${t(
                `recommend_settings.dimension_${dimensionLabelKey(item.dimension)}`,
                { defaultValue: item.dimension },
              )}`}
              hint={item.reason}
            >
              <div className="flex shrink-0 items-center gap-2">
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                  {t(`recommend_settings.effect_${effectLabelKey(item.effect)}`, {
                    defaultValue: item.effect,
                  })}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  isDisabled={busyId !== null}
                  onPress={() => void apply(item)}
                >
                  {busyId === item.id ? <Spinner size="sm" /> : null}
                  {t("recommend_settings.suggestion_apply")}
                </Button>
              </div>
            </SettingRow>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function ShadowRulesCard() {
  const { t } = useTranslation();
  const { data: feeds = [] } = useFeeds();
  const [rules, setRules] = useState<RecommendShadowRule[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [dimension, setDimension] = useState<"feed" | "author" | "tag">("author");
  const [value, setValue] = useState("");
  const [effect, setEffect] = useState("more");
  const [name, setName] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [ruleResponse, tagResponse] = await Promise.all([
        listRecommendShadowRules(),
        listTags(false).catch(() => ({ tags: [] as Tag[] })),
      ]);
      setRules(ruleResponse.items ?? []);
      setTags(tagResponse.tags ?? []);
    } catch (error) {
      setFailed(true);
      showToast(errorText(error, t("recommend_settings.shadow_load_failed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const effectOptions = useMemo(
    () =>
      dimension === "tag"
        ? ["focus", "less", "ignore"]
        : ["more", "less"],
    [dimension],
  );

  useEffect(() => {
    setEffect(dimension === "tag" ? "focus" : "more");
    setValue("");
  }, [dimension]);

  const changeDimension = (next: "feed" | "author" | "tag") => {
    setDimension(next);
    setValue("");
    setEffect(next === "tag" ? "focus" : "more");
  };

  const create = async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      await createRecommendShadowRule({
        name: name.trim(),
        dimension,
        value: trimmed,
        effect,
      });
      setName("");
      setValue("");
      showToast(t("recommend_settings.shadow_created"));
      await load();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.shadow_create_failed")));
    } finally {
      setCreating(false);
    }
  };

  const enable = async (rule: RecommendShadowRule) => {
    setBusyId(rule.id);
    try {
      await enableRecommendShadowRule(rule.id);
      showToast(t("recommend_settings.shadow_enabled"));
      await load();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.shadow_enable_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (rule: RecommendShadowRule) => {
    setBusyId(rule.id);
    try {
      await deleteRecommendShadowRule(rule.id);
      showToast(t("recommend_settings.shadow_deleted"));
      await load();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.shadow_delete_failed")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SectionCard
      icon={<FlaskConical className="size-4" />}
      title={t("recommend_settings.shadow_title")}
      description={t("recommend_settings.shadow_desc")}
      descriptionMode="inline"
    >
      <div className="space-y-2 px-1 py-2">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[110px_minmax(0,1fr)_120px_120px]">
          <select
            value={dimension}
            onChange={(event) =>
              changeDimension(event.target.value as "feed" | "author" | "tag")
            }
            aria-label={t("recommend_settings.shadow_dimension")}
            className={inputClass}
          >
            <option value="author">
              {t("recommend_settings.dimension_author")}
            </option>
            <option value="feed">{t("recommend_settings.dimension_feed")}</option>
            <option value="tag">{t("recommend_settings.dimension_tag")}</option>
          </select>
          {dimension === "author" ? (
            <input
              type="text"
              value={value}
              maxLength={80}
              placeholder={t("recommend_settings.shadow_author_placeholder")}
              onChange={(event) => setValue(event.target.value)}
              className={inputClass}
            />
          ) : dimension === "feed" ? (
            <select
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-label={t("recommend_settings.shadow_value")}
              className={inputClass}
            >
              <option value="">{t("recommend_settings.shadow_feed_placeholder")}</option>
              {feeds.map((feed) => (
                <option key={feed.id} value={String(feed.id)}>
                  {feed.title}
                </option>
              ))}
            </select>
          ) : (
            <select
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-label={t("recommend_settings.shadow_value")}
              className={inputClass}
            >
              <option value="">{t("recommend_settings.shadow_tag_placeholder")}</option>
              {tags.map((tag) => (
                <option key={tag.id} value={String(tag.id)}>
                  {tag.name}
                </option>
              ))}
            </select>
          )}
          <select
            value={effect}
            onChange={(event) => setEffect(event.target.value)}
            aria-label={t("recommend_settings.shadow_effect")}
            className={inputClass}
          >
            {effectOptions.map((option) => (
              <option key={option} value={option}>
                {t(`recommend_settings.effect_${effectLabelKey(option)}`, {
                  defaultValue: option,
                })}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={name}
            maxLength={80}
            placeholder={t("recommend_settings.shadow_name_placeholder")}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="outline"
            isDisabled={creating || !value.trim()}
            onPress={() => void create()}
          >
            {creating ? <Spinner size="sm" /> : <Plus className="size-3.5" />}
            {t("recommend_settings.shadow_create")}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Spinner size="sm" />
        </div>
      ) : failed ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
          <span>{t("recommend_settings.shadow_load_failed")}</span>
          <Button size="sm" variant="ghost" onPress={() => void load()}>
            <RefreshCw className="size-3.5" />
            {t("actions.retry")}
          </Button>
        </div>
      ) : rules.length === 0 ? (
        <p className="px-1 py-3 text-xs text-muted-foreground">
          {t("recommend_settings.shadow_empty")}
        </p>
      ) : (
        <div className="divide-y divide-border/50">
          {rules.map((rule) => {
            const pct = Math.round((rule.agreement ?? 0) * 100);
            const active = rule.status === "active";
            return (
              <div
                key={rule.id}
                className="flex flex-wrap items-start justify-between gap-2 px-1 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-foreground">
                      {rule.name || rule.label}
                    </span>
                    <span className="rounded-full bg-default-100 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t(
                        `recommend_settings.dimension_${dimensionLabelKey(rule.dimension)}`,
                        { defaultValue: rule.dimension },
                      )}
                      {" · "}
                      {t(`recommend_settings.effect_${effectLabelKey(rule.effect)}`, {
                        defaultValue: rule.effect,
                      })}
                    </span>
                    <span
                      className={
                        active
                          ? "rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success"
                          : "rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-foreground"
                      }
                    >
                      {active
                        ? t("recommend_settings.shadow_status_active")
                        : t("recommend_settings.shadow_status_shadow")}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("recommend_settings.shadow_progress", {
                      matches: rule.matches,
                      labeled: rule.labeled,
                      pct,
                    })}
                    {" · "}
                    {t("recommend_settings.shadow_samples", {
                      positive: rule.positive,
                      negative: rule.negative,
                    })}
                  </p>
                  {!active && !rule.ready ? (
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {t("recommend_settings.shadow_not_ready")}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {!active ? (
                    <Button
                      size="sm"
                      variant="outline"
                      isDisabled={!rule.ready || busyId !== null}
                      onPress={() => void enable(rule)}
                    >
                      {busyId === rule.id ? <Spinner size="sm" /> : null}
                      {t("recommend_settings.shadow_enable")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={busyId !== null}
                    onPress={() => void remove(rule)}
                    aria-label={t("recommend_settings.shadow_delete")}
                  >
                    <Trash2 className="size-3.5" />
                    {t("actions.delete")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SectionCard>
  );
}

function BriefingCard() {
  const { t } = useTranslation();
  const [briefing, setBriefing] = useState<RecommendBriefing | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setBriefing(await getRecommendBriefing());
    } catch {
      setBriefing({ available: false });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const generate = async (force: boolean) => {
    setGenerating(true);
    try {
      setBriefing(await generateRecommendBriefing(force));
      showToast(t("recommend_settings.briefing_generated"));
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.briefing_failed")));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <SectionCard
      icon={<BookOpenText className="size-4" />}
      title={t("recommend_settings.briefing_title")}
      description={t("recommend_settings.briefing_desc")}
      descriptionMode="inline"
    >
      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Spinner size="sm" />
        </div>
      ) : briefing?.available && briefing.content ? (
        <div className="space-y-2 px-1 py-2">
          <div className="whitespace-pre-wrap break-words rounded-field border border-border/60 bg-secondary/20 px-3 py-2.5 text-sm leading-relaxed text-foreground/90">
            {briefing.content}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {briefing.generatedAt
                ? t("recommend_settings.briefing_generated_at", {
                    time: formatDateTime(briefing.generatedAt),
                  })
                : ""}
            </span>
            <Button
              size="sm"
              variant="outline"
              isDisabled={generating}
              onPress={() => void generate(true)}
            >
              {generating ? <Spinner size="sm" /> : <RefreshCw className="size-3.5" />}
              {t("recommend_settings.briefing_regenerate")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-3">
          <p className="text-xs text-muted-foreground">
            {t("recommend_settings.briefing_empty")}
          </p>
          <Button
            size="sm"
            variant="outline"
            isDisabled={generating}
            onPress={() => void generate(false)}
          >
            {generating ? <Spinner size="sm" /> : null}
            {t("recommend_settings.briefing_generate")}
          </Button>
        </div>
      )}
    </SectionCard>
  );
}

function DiagnosisCard() {
  const { t } = useTranslation();
  const [entryId, setEntryId] = useState("");
  const [diagnosis, setDiagnosis] = useState<RecommendDiagnosis | null>(null);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    const id = entryId.trim();
    if (!id) return;
    setLoading(true);
    try {
      setDiagnosis(await diagnoseRecommendEntry(id));
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.diagnosis_failed")));
    } finally {
      setLoading(false);
    }
  };

  return (
    <SectionCard
      icon={<Activity className="size-4" />}
      title={t("recommend_settings.diagnosis_title")}
      description={t("recommend_settings.diagnosis_desc")}
      descriptionMode="inline"
    >
      <div className="flex flex-wrap items-center gap-2 px-1 py-2">
        <input
          type="text"
          inputMode="numeric"
          value={entryId}
          placeholder={t("recommend_settings.diagnosis_placeholder")}
          onChange={(event) => setEntryId(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void run();
          }}
          className={`${inputClass} flex-1`}
        />
        <Button
          size="sm"
          variant="outline"
          isDisabled={loading || !entryId.trim()}
          onPress={() => void run()}
        >
          {loading ? <Spinner size="sm" /> : null}
          {t("recommend_settings.diagnosis_run")}
        </Button>
      </div>
      {diagnosis ? (
        <div className="space-y-2 px-1 pb-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-foreground">
              {diagnosis.entryTitle || t("recommend_settings.diagnosis_untitled")}
            </span>
            <span
              className={
                diagnosis.recommended
                  ? "rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success"
                  : "rounded-full bg-default-100 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
              }
            >
              {diagnosis.recommended
                ? t("recommend_settings.diagnosis_in", {
                    position: diagnosis.position ?? "-",
                  })
                : t("recommend_settings.diagnosis_out")}
            </span>
          </div>
          {diagnosis.recommended ? (
            <p className="text-muted-foreground">
              {t("recommend_settings.diagnosis_score", {
                score: (diagnosis.score ?? 0).toFixed(3),
                source: (diagnosis.source ?? 0).toFixed(2),
              })}
              {diagnosis.interestBucket ? (
                <>
                  {" · "}
                  {t("recommend_settings.diagnosis_bucket", {
                    bucket: diagnosis.interestBucket,
                  })}
                </>
              ) : null}
              {diagnosis.slot ? (
                <>
                  {" · "}
                  {t("recommend_settings.diagnosis_slot", { slot: diagnosis.slot })}
                </>
              ) : null}
            </p>
          ) : null}
          {diagnosis.skipReasons && diagnosis.skipReasons.length > 0 ? (
            <ul className="space-y-1 rounded-field border border-border/60 bg-secondary/20 px-3 py-2 text-muted-foreground">
              {diagnosis.skipReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : null}
          {diagnosis.reasons && diagnosis.reasons.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {diagnosis.reasons.map((reason) => (
                <span
                  key={`${reason.type}-${reason.label}`}
                  className="rounded-full bg-default-100 px-1.5 py-0.5 text-[11px] text-foreground/80"
                >
                  {reason.label}
                </span>
              ))}
            </div>
          ) : null}
          {diagnosis.trace && diagnosis.trace.length > 0 ? (
            <ul className="divide-y divide-border/50 rounded-field border border-border/60">
              {diagnosis.trace.map((item) => (
                <li
                  key={item.key}
                  className="flex items-center justify-between gap-3 px-3 py-1.5"
                >
                  <span className="text-foreground/85">{item.label}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {typeof item.delta === "number" && item.delta !== 0
                      ? `${item.delta > 0 ? "+" : ""}${item.delta.toFixed(3)}`
                      : ""}
                    {typeof item.multiplier === "number" && item.multiplier !== 0
                      ? ` ×${item.multiplier.toFixed(2)}`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </SectionCard>
  );
}
