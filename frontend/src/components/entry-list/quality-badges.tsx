import { useState, type HTMLAttributes, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Chip, Popover } from "@heroui/react";
import { PencilLine } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQualityStore } from "@/stores/quality-store";
import { showActionToast, showKeyedToast, showToast } from "@/stores/toast-store";
import type {
  EntryQualityFlagEvidence,
  EntryQualityItem,
  QualityFeedbackAction,
} from "@/types/settings";
import { cn } from "@/lib/utils";
import { useQualityFeedback } from "./useQualityFeedback";

/** 质量分 → HeroUI Chip 语义色：≥75 好（绿）/ 40–74 中（黄）/ <40 差（红）。 */
export type QualityTone = "success" | "warning" | "danger";
export function qualityTone(score: number): QualityTone {
  if (score >= 75) return "success";
  if (score >= 40) return "warning";
  return "danger";
}

/** 0–1 概率 / 0–100 百分数 → 一位小数的百分比文本。 */
function percent(value?: number): string | null {
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  const raw = value <= 1 ? value * 100 : value;
  return String(Math.round(raw * 10) / 10);
}

/**
 * 固定五类内容形态 → 分类定义 i18n key。
 * 「推广软文」是旧版分类，仅用于解释历史记录，不再作为新分类产出；旧库记录仍可能带该值，前端不能崩。
 */
const CATEGORY_DEF_KEYS: Record<string, string> = {
  货真价实的干货: "entry.quality_cat_def_value",
  新闻资讯: "entry.quality_cat_def_news",
  教程: "entry.quality_cat_def_tutorial",
  评测: "entry.quality_cat_def_review",
  观点评论: "entry.quality_cat_def_opinion",
  推广软文: "entry.quality_cat_def_promo",
};

/** 纠错可选的固定五类内容形态（与后端 set_category 对齐，不再含推广软文）。 */
const QUALITY_CATEGORIES = [
  "货真价实的干货",
  "新闻资讯",
  "教程",
  "评测",
  "观点评论",
] as const;

/** 纠错原因 code → i18n key。 */
const REASON_OPTIONS: { key: string; labelKey: string }[] = [
  { key: "low_info", labelKey: "entry.quality_feedback_reason_low_info" },
  { key: "clickbait", labelKey: "entry.quality_feedback_reason_clickbait" },
  { key: "soft_ad", labelKey: "entry.quality_feedback_reason_soft_ad" },
  { key: "category_mismatch", labelKey: "entry.quality_feedback_reason_category_mismatch" },
  { key: "other", labelKey: "entry.quality_feedback_reason_other" },
];

function reasonLabelKey(reason?: string): string | undefined {
  return REASON_OPTIONS.find((option) => option.key === reason)?.labelKey;
}

/** 悬浮分类标签：为什么归到这一类——定义 + 各选项概率 + 置信度。 */
export function CategoryWhy({ item }: { item: EntryQualityItem }) {
  const { t } = useTranslation();
  const category = item.category?.trim() ?? "";
  const evidence = item.details?.categoryEvidence;
  const defKey = CATEGORY_DEF_KEYS[category];
  const probabilities = evidence?.probabilities
    ? Object.entries(evidence.probabilities)
        .filter(
          (entry): entry is [string, number] =>
            typeof entry[1] === "number" && percent(entry[1]) !== null,
        )
        .sort((a, b) => b[1] - a[1])
    : [];
  const confidence = percent(evidence?.confidence);

  return (
    <div className="space-y-1.5 text-left">
      <div className="text-xs font-semibold">
        {t("entry.quality_cat_why_title", { category })}
      </div>
      {defKey ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground/80">
            {t("entry.quality_cat_def_label")}
          </span>
          {t(defKey)}
        </div>
      ) : null}
      {probabilities.length > 0 ? (
        <div className="space-y-0.5 border-t border-border/50 pt-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("entry.quality_cat_probs")}
          </div>
          {probabilities.map(([name, value]) => (
            <div key={name} className="flex items-baseline justify-between gap-3 text-[11px]">
              <span className="text-muted-foreground">{name}</span>
              <span className="shrink-0 tabular-nums">{percent(value)}%</span>
            </div>
          ))}
        </div>
      ) : null}
      {confidence ? (
        <div className="text-[11px] text-muted-foreground">
          {t("entry.quality_cat_conf", { conf: confidence })}
        </div>
      ) : null}
      {!evidence ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t("entry.quality_cat_no_detail")}
        </div>
      ) : null}
    </div>
  );
}

/** 悬浮警示标签：为什么判疑似推广 / 标题党——判定标准 + 概率（无有效概率时不显示伪置信度）。 */
export function FlagWhy({
  labelKey,
  defKey,
  evidence,
  probSource,
}: {
  labelKey: string;
  defKey: string;
  evidence?: EntryQualityFlagEvidence;
  probSource?: string;
}) {
  const { t } = useTranslation();
  const prob = percent(evidence?.noul);
  const confidence = percent(evidence?.confidence);
  return (
    <div className="space-y-1.5 text-left">
      <div className="text-xs font-semibold">
        {t("entry.quality_flag_why_title", { label: t(labelKey) })}
      </div>
      <div className="text-[11px] leading-relaxed text-muted-foreground">
        <span className="font-medium text-foreground/80">
          {t("entry.quality_flag_def_label")}
        </span>
        {t(defKey)}
      </div>
      {prob ? (
        <div className="text-[11px] text-muted-foreground">
          {t("entry.quality_flag_prob", { prob })}
        </div>
      ) : null}
      {confidence ? (
        <div className="text-[11px] text-muted-foreground">
          {t("entry.quality_flag_conf", { conf: confidence })}
        </div>
      ) : null}
      {!prob && (evidence || probSource === "boolean-only" || probSource === "invalid") ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t("entry.quality_flag_bool_only")}
        </div>
      ) : null}
      {!prob && !evidence && probSource !== "boolean-only" && probSource !== "invalid" ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t("entry.quality_flag_no_detail")}
        </div>
      ) : null}
    </div>
  );
}

/** rubric 五个维度：key 与后端 qualityRubricDimensions 一致，labelKey 走 i18n。 */
const QUALITY_DIMENSIONS: { key: string; labelKey: string }[] = [
  { key: "value", labelKey: "entry.quality_dim_value" },
  { key: "originality", labelKey: "entry.quality_dim_originality" },
  { key: "relevance", labelKey: "entry.quality_dim_relevance" },
  { key: "readability", labelKey: "entry.quality_dim_readability" },
  { key: "promotion", labelKey: "entry.quality_dim_promotion" },
];

/**
 * 徽章嵌在可点卡片里：这一下既不能开详情，也不能触发卡片长按菜单 / 选中。
 * Chip 渲染成 <span>（默认），不会造成 <button> 嵌套。
 */
function stopCardInteraction(event: SyntheticEvent) {
  event.stopPropagation();
}

function WarningChip({
  labelKey,
  defKey,
  evidence,
  probSource,
}: {
  labelKey: string;
  defKey: string;
  evidence?: EntryQualityFlagEvidence;
  probSource?: string;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Chip size="sm" variant="soft" color="warning" className="h-5 px-2">
            <Chip.Label className="text-[11px] leading-[14px] font-medium">
              {t(labelKey)}
            </Chip.Label>
          </Chip>
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="start"
        className="max-w-[320px] whitespace-normal rounded-xl px-3 py-2.5 text-left"
      >
        <FlagWhy labelKey={labelKey} defKey={defKey} evidence={evidence} probSource={probSource} />
      </TooltipContent>
    </Tooltip>
  );
}

/** 悬浮面板：逐维分 + 权重 + 合成公式 + 证据。 */
export function QualityWhy({ item }: { item: EntryQualityItem }) {
  const { t } = useTranslation();
  const details = item.details;
  const dimensions = details?.dimensions ?? {};
  const weights = details?.weights ?? {};
  const max = details?.dimensionsMax ?? 4;
  const dimScore = (key: string): number | null => {
    const raw = dimensions[key];
    if (typeof raw === "number") return raw;
    if (raw && typeof raw.score === "number") return raw.score;
    return null;
  };
  const rows = QUALITY_DIMENSIONS.filter((dim) => dimScore(dim.key) !== null);
  const rejectedCount = details?.evidenceRejected?.length ?? 0;
  const version = details?.scoreVersion || details?.rubric;
  const correction = item.correction;

  return (
    <div className="space-y-1.5 text-left">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-semibold">{t("entry.quality_why_title")}</span>
        <span className="text-sm font-semibold tabular-nums">
          {t("entry.quality_score", { score: item.quality })}
        </span>
      </div>
      {rows.length > 0 ? (
        <>
          <div className="space-y-0.5">
            {rows.map((dim) => (
              <div key={dim.key} className="flex items-baseline justify-between gap-3 text-[11px]">
                <span className="text-muted-foreground">{t(dim.labelKey)}</span>
                <span className="shrink-0 tabular-nums">
                  {dimScore(dim.key)}/{max}
                  {typeof weights[dim.key] === "number"
                    ? ` · ${t("entry.quality_why_weight", {
                        weight: Math.round((weights[dim.key] ?? 0) * 100),
                      })}`
                    : ""}
                </span>
              </div>
            ))}
          </div>
          <div className="border-t border-border/50 pt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {typeof details?.weighted === "number" ? (
              <div>{t("entry.quality_why_weighted", { score: details.weighted })}</div>
            ) : null}
            {typeof details?.overall === "number" ? (
              <div>{t("entry.quality_why_overall", { score: details.overall })}</div>
            ) : null}
            {details?.source === "overall-only" ? (
              <div>{t("entry.quality_why_overall_only")}</div>
            ) : typeof details?.final === "number" ? (
              <div>{t("entry.quality_why_final", { score: details.final })}</div>
            ) : null}
            {details?.reason ? <div className="mt-1">{details.reason}</div> : null}
          </div>
        </>
      ) : (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t("entry.quality_why_none")}
        </div>
      )}
      {details?.evidence?.length ? (
        <div className="space-y-0.5 border-t border-border/50 pt-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("entry.quality_why_evidence")}
          </div>
          {details.evidence.slice(0, 3).map((quote, index) => (
            <div key={index} className="text-[11px] leading-snug text-foreground/80">
              “{quote}”
            </div>
          ))}
        </div>
      ) : null}
      {rejectedCount > 0 ? (
        <div className="text-[11px] leading-relaxed text-warning">
          {t("entry.quality_why_evidence_rejected", { count: rejectedCount })}
        </div>
      ) : details?.evidenceGrounded === false ? (
        <div className="text-[11px] leading-relaxed text-warning">
          {t("entry.quality_why_evidence_rejected_generic")}
        </div>
      ) : null}
      {details?.evidenceCapApplied ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {t("entry.quality_why_evidence_capped")}
        </div>
      ) : null}
      {version ? (
        <div className="text-[11px] text-muted-foreground">
          {t("entry.quality_why_version", { version })}
        </div>
      ) : null}
      {correction?.corrected ? (
        <div className="text-[11px] leading-relaxed text-primary/90">
          {t("entry.quality_why_corrected", {
            score: item.quality,
            original: correction.original?.quality ?? "—",
          })}
        </div>
      ) : null}
      {correction?.reason ? (
        <div className="text-[11px] text-muted-foreground">
          {reasonLabelKey(correction.reason)
            ? t(reasonLabelKey(correction.reason)!)
            : correction.reason}
        </div>
      ) : null}
      {correction?.note ? (
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          {correction.note}
        </div>
      ) : null}
    </div>
  );
}

/** 纠错面板里的紧凑小按钮。 */
function FeedbackChip({
  label,
  active,
  disabled,
  testId,
  onPress,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  testId?: string;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onPress();
      }}
      className={cn(
        "h-6 rounded-full border border-border/60 px-2.5 text-[11px] transition-colors",
        active
          ? "border-primary/50 bg-primary/10 text-primary"
          : "text-muted-foreground hover:bg-item-hover hover:text-foreground",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      {label}
    </button>
  );
}

/** 人工纠错 Popover 面板：一键调整分 / 分类 / 推广标题党，补充原因，撤销或恢复 AI 原判。 */
function QualityFeedbackPanel({
  entryId,
  label,
}: {
  entryId: string;
  label: EntryQualityItem;
}) {
  const { t } = useTranslation();
  const { busy, apply } = useQualityFeedback(entryId);
  const [annotateVisible, setAnnotateVisible] = useState(false);
  const [reason, setReason] = useState<string | undefined>(label.correction?.reason);
  const [note, setNote] = useState(label.correction?.note ?? "");
  const [noteSaved, setNoteSaved] = useState(false);

  const correction = label.correction;
  const fail = () =>
    showKeyedToast("quality-feedback-failed", t("entry.quality_feedback_failed"), {
      tone: "danger",
    });

  const undo = async (feedbackId: number) => {
    const res = await apply("undo", { feedbackId });
    if (res) showToast(t("entry.quality_feedback_toast_undo"));
    else fail();
  };

  const toastMessage = (
    action: QualityFeedbackAction,
    category: string | undefined,
    res: { item: EntryQualityItem },
    before: number,
  ): string => {
    switch (action) {
      case "too_high":
        return t("entry.quality_feedback_toast_too_high", {
          from: before,
          to: res.item.quality,
        });
      case "too_low":
        return t("entry.quality_feedback_toast_too_low", {
          from: before,
          to: res.item.quality,
        });
      case "not_ad":
        return t("entry.quality_feedback_toast_not_ad");
      case "not_clickbait":
        return t("entry.quality_feedback_toast_not_clickbait");
      case "set_category":
        return t("entry.quality_feedback_toast_category", { category });
      default:
        return t("entry.quality_feedback_toast_restore");
    }
  };

  const runAction = async (
    action: QualityFeedbackAction,
    extra?: { category?: string },
  ) => {
    const before = label.quality;
    const res = await apply(action, extra);
    if (!res) {
      fail();
      return;
    }
    setAnnotateVisible(true);
    setNoteSaved(false);
    showActionToast(
      toastMessage(action, extra?.category, res, before),
      t("feedback.undo"),
      () => void undo(res.feedbackId),
    );
  };

  const restore = async () => {
    const res = await apply("restore_ai");
    if (!res) {
      fail();
      return;
    }
    showActionToast(
      t("entry.quality_feedback_toast_restore"),
      t("feedback.undo"),
      () => void undo(res.feedbackId),
    );
  };

  const annotate = async (nextReason: string | undefined, nextNote?: string) => {
    const res = await apply("annotate", { reason: nextReason, note: nextNote });
    if (res) setNoteSaved(true);
    else fail();
  };

  const pickReason = (key: string) => {
    if (reason === key) return;
    setReason(key);
    void annotate(key, note.trim() || undefined);
  };

  const saveNote = () => {
    const trimmed = note.trim();
    if (!reason && !trimmed) return;
    void annotate(reason, trimmed || undefined);
  };

  const oneClickActions = [
    { action: "too_high" as const, labelKey: "entry.quality_feedback_too_high" },
    { action: "too_low" as const, labelKey: "entry.quality_feedback_too_low" },
    ...(label.isAd
      ? [{ action: "not_ad" as const, labelKey: "entry.quality_feedback_not_ad" }]
      : []),
    ...(label.isClickbait
      ? [
          {
            action: "not_clickbait" as const,
            labelKey: "entry.quality_feedback_not_clickbait",
          },
        ]
      : []),
  ];

  return (
    <div
      className="space-y-2.5 text-left"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
    >
      <div>
        <div className="text-xs font-semibold">
          {t("entry.quality_feedback_title")}
        </div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {t("entry.quality_feedback_current", {
            score: label.quality,
            category: label.category,
          })}
        </div>
        {correction?.original ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("entry.quality_feedback_original", {
              score: correction.original.quality,
              category: correction.original.category,
            })}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {oneClickActions.map(({ action, labelKey }) => (
          <FeedbackChip
            key={action}
            testId={`quality-feedback-${action}`}
            label={t(labelKey)}
            disabled={busy !== null}
            onPress={() => void runAction(action)}
          />
        ))}
      </div>

      <div className="space-y-1">
        <div className="text-[11px] font-medium text-muted-foreground">
          {t("entry.quality_feedback_category_title")}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {QUALITY_CATEGORIES.map((cat) => (
            <FeedbackChip
              key={cat}
              testId={`quality-feedback-category-${cat}`}
              label={cat}
              active={cat === label.category}
              disabled={busy !== null || cat === label.category}
              onPress={() => void runAction("set_category", { category: cat })}
            />
          ))}
        </div>
      </div>

      {correction?.corrected ? (
        <FeedbackChip
          testId="quality-feedback-restore"
          label={t("entry.quality_feedback_restore")}
          disabled={busy !== null}
          onPress={() => void restore()}
        />
      ) : null}

      {annotateVisible || correction?.corrected ? (
        <div className="space-y-1.5 border-t border-border/50 pt-2">
          <div className="text-[11px] font-medium text-muted-foreground">
            {t("entry.quality_feedback_reason_title")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {REASON_OPTIONS.map((opt) => (
              <FeedbackChip
                key={opt.key}
                label={t(opt.labelKey)}
                active={reason === opt.key}
                disabled={busy !== null}
                onPress={() => pickReason(opt.key)}
              />
            ))}
          </div>
          <div className="flex gap-1.5">
            <input
              value={note}
              placeholder={t("entry.quality_feedback_note_placeholder")}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") saveNote();
              }}
              className="h-6 min-w-0 flex-1 rounded-full border border-border/60 bg-transparent px-2.5 text-[11px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-primary/40"
            />
            <FeedbackChip
              label={t("actions.save")}
              disabled={busy !== null}
              onPress={saveNote}
            />
          </div>
          {noteSaved ? (
            <div className="text-[11px] text-success">
              {t("entry.quality_feedback_note_saved")}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 从 details.probSource 取指定判定字段的概率来源（兼容旧版纯字符串）。 */
function probSourceOf(
  source: string | Record<string, string> | undefined,
  field: "is_ad" | "is_clickbait",
): string | undefined {
  if (!source) return undefined;
  if (typeof source === "string") return source;
  return source[field];
}

/**
 * 文章上的 AI 质量标记（issue #12 阶段二 B）：已打分才显示，未打分返回 null。
 * 质量分徽章（语义分档）+ 分类 Chip + 疑似推广 / 疑似标题党警示 Chip。
 * 悬浮质量分徽章 → 弹出「为什么是这个分」的分项依据。
 */
export function QualityBadges({
  entryId,
  className,
}: {
  entryId: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = useQualityStore((state) => state.labels[entryId]);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  if (!label || label.error) return null;

  const category = label.category?.trim();
  return (
    <span
      data-entry-quality=""
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      onClick={stopCardInteraction}
      onPointerDown={stopCardInteraction}
      onTouchStart={stopCardInteraction}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Chip
              size="sm"
              variant="soft"
              color={qualityTone(label.quality)}
              className="h-5 px-2"
            >
              <Chip.Label className="text-[11px] leading-[14px] font-medium tabular-nums">
                {t("entry.quality_score", { score: label.quality })}
              </Chip.Label>
            </Chip>
          </span>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="start"
          className="max-w-[340px] whitespace-normal rounded-xl px-3 py-2.5 text-left"
        >
          <QualityWhy item={label} />
        </TooltipContent>
      </Tooltip>
      {category ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Chip size="sm" variant="soft" color="default" className="h-5 px-2">
                <Chip.Label className="text-[11px] leading-[14px] font-medium">
                  {category}
                </Chip.Label>
              </Chip>
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="start"
            className="max-w-[320px] whitespace-normal rounded-xl px-3 py-2.5 text-left"
          >
            <CategoryWhy item={label} />
          </TooltipContent>
        </Tooltip>
      ) : null}
      {label.isAd ? (
        <WarningChip
          labelKey="entry.quality_ad"
          defKey="entry.quality_ad_def"
          evidence={label.details?.adEvidence}
          probSource={probSourceOf(label.details?.probSource, "is_ad")}
        />
      ) : null}
      {label.isClickbait ? (
        <WarningChip
          labelKey="entry.quality_clickbait"
          defKey="entry.quality_clickbait_def"
          evidence={label.details?.clickbaitEvidence}
          probSource={probSourceOf(label.details?.probSource, "is_clickbait")}
        />
      ) : null}
      <Popover.Root isOpen={feedbackOpen} onOpenChange={setFeedbackOpen}>
        <Popover.Trigger
          render={(triggerProps) => {
            const rest = triggerProps as HTMLAttributes<HTMLButtonElement>;
            return (
              <button
                type="button"
                data-testid="quality-feedback-trigger"
                aria-label={t("entry.quality_feedback_trigger")}
                data-corrected={label.correction?.corrected || undefined}
                {...rest}
                onClick={(event) => {
                  event.stopPropagation();
                  rest.onClick?.(event);
                }}
                className={cn(
                  "relative inline-flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-item-hover hover:text-foreground",
                  label.correction?.corrected && "text-primary",
                  rest.className,
                )}
              >
                <PencilLine className="size-3" />
                {label.correction?.corrected ? (
                  <span className="absolute right-0 top-0 size-1 rounded-full bg-primary" />
                ) : null}
              </button>
            );
          }}
        />
        <Popover.Content
          placement="bottom start"
          className="w-72 max-w-[calc(100vw-2rem)] p-3"
        >
          <QualityFeedbackPanel entryId={entryId} label={label} />
        </Popover.Content>
      </Popover.Root>
    </span>
  );
}
