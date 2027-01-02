import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, LoaderCircle, Plus, X } from "lucide-react";
import {
  createRecommendConstraint,
  deleteRecommendConstraint,
  getRecommendFeedbackOptions,
  listRecommendConstraints,
} from "@/api";
import type {
  Entry,
  EntryListParams,
  FeedbackOptions,
  RecommendConstraint,
  RecommendConstraintDimension,
} from "@/types/api";
import { queryClient } from "@/lib/queryClient";
import { showToast } from "@/stores/toast-store";
import { useFeedbackAdjustStore } from "@/stores/feedback-adjust-store";
import { cn } from "@/lib/utils";

/**
 * 「调整少看范围」行内面板（k 2027-01-02：不要弹框）。
 *
 * - 默认态就是「仅这篇」：不选任何附加项即只保留不感兴趣标记，不写任何少看约束；
 * - 该篇已有的受控标签 / 作者 / 订阅作为可点 chip：点一下立即写成少看约束，
 *   再点一次撤销；不临时生成标签、不做多选 + 应用；
 * - 挂在每个条目底部（各列表视图自行挂载），由 `useFeedbackAdjustStore` 控制
 *   同一时间只展开一条；无遮罩、不锁焦点、不挡列表其它区域。
 */
interface TrayOption {
  key: string;
  dimension: RecommendConstraintDimension;
  value: string;
  label: string;
  /** chip 上展示的完整文案（少看作者 / 订阅 / 标签 ...） */
  text: string;
}

const constraintKey = (
  dimension: RecommendConstraintDimension,
  value: string,
): string => `${dimension}:${value}`;

function buildOptions(options: FeedbackOptions | null, t: (key: string, vars?: Record<string, unknown>) => string): TrayOption[] {
  if (!options) return [];
  const result: TrayOption[] = [];
  const author = options.author;
  if (author && author.key) {
    result.push({
      key: constraintKey("author", author.key),
      dimension: "author",
      value: author.key,
      label: author.label,
      text: t("feedback.adjust_author", { author: author.label }),
    });
  }
  if (options.feed && options.feed.id) {
    result.push({
      key: constraintKey("feed", options.feed.id),
      dimension: "feed",
      value: options.feed.id,
      label: options.feed.title,
      text: t("feedback.adjust_feed", { feed: options.feed.title }),
    });
  }
  for (const tag of options.tags ?? []) {
    result.push({
      key: constraintKey("tag", tag.id),
      dimension: "tag",
      value: tag.id,
      label: tag.name,
      text: t("feedback.adjust_tag", { tag: tag.name }),
    });
  }
  return result;
}

function invalidateRecommended() {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      if (query.queryKey[0] !== "entries") return false;
      const params = query.queryKey[1];
      return (
        typeof params === "object" &&
        params !== null &&
        (params as EntryListParams).contentType === "recommended"
      );
    },
  });
  void queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
}

export function FeedbackAdjustTray({
  entry,
  className,
}: {
  entry: Entry;
  className?: string;
}) {
  const { t } = useTranslation();
  const active = useFeedbackAdjustStore((state) => state.activeEntryId === entry.id);
  const close = useFeedbackAdjustStore((state) => state.close);
  const rootRef = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState<FeedbackOptions | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<Record<string, RecommendConstraint>>({});
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});
  const pendingRef = useRef<Set<string>>(new Set());

  // 加载可选项 + 当前生效的少看约束（回显已应用的 chip；约束列表失败不阻塞选项展示）
  const load = useCallback(() => {
    let cancelled = false;
    setStatus("loading");
    setError(null);
    setOptions(null);
    setApplied({});
    setPendingKeys({});
    pendingRef.current.clear();
    void (async () => {
      try {
        const data = await getRecommendFeedbackOptions(entry.id);
        let existing: RecommendConstraint[] = [];
        try {
          existing = (await listRecommendConstraints()).items ?? [];
        } catch {
          // 约束列表只是回显已应用状态；失败不阻塞可选项展示
          existing = [];
        }
        if (cancelled) return;
        const existingApplied: Record<string, RecommendConstraint> = {};
        for (const item of existing) {
          existingApplied[constraintKey(item.dimension, item.value)] = item;
        }
        setOptions(data);
        setApplied(existingApplied);
        setStatus("ready");
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error && err.message ? err.message : t("feedback.options_load_failed"));
        setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [entry.id, t]);

  // 打开时（重新）拉取；关闭 / 切条目不做事，下次展开由 load 重置并重拉
  useEffect(() => {
    if (!active) return;
    return load();
  }, [active, load]);

  // 条目卸载（滚动虚拟化 / 切列表 / 条目被移除）时收起本面板，避免下次挂载自动展开
  useEffect(
    () => () => {
      const state = useFeedbackAdjustStore.getState();
      if (state.activeEntryId === entry.id) state.close(entry.id);
    },
    [entry.id],
  );

  // 面板在长条目底部展开时主动滚入视口
  useEffect(() => {
    if (!active) return;
    const frame = window.requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, status]);

  const trayOptions = buildOptions(options, t);

  const toggleOption = async (option: TrayOption) => {
    if (pendingRef.current.has(option.key)) return;
    pendingRef.current.add(option.key);
    setPendingKeys((prev) => ({ ...prev, [option.key]: true }));
    try {
      const existing = applied[option.key];
      if (existing) {
        await deleteRecommendConstraint(existing.id);
        setApplied((prev) => {
          const next = { ...prev };
          delete next[option.key];
          return next;
        });
      } else {
        const created = await createRecommendConstraint({
          dimension: option.dimension,
          value: option.value,
          label: option.label,
        });
        if (created) {
          setApplied((prev) => ({ ...prev, [option.key]: created }));
        }
      }
      invalidateRecommended();
    } catch (err) {
      showToast(
        err instanceof Error && err.message ? err.message : t("feedback.adjust_failed"),
      );
    } finally {
      pendingRef.current.delete(option.key);
      setPendingKeys((prev) => {
        const next = { ...prev };
        delete next[option.key];
        return next;
      });
    }
  };

  if (!active) return null;

  return (
    <div
      ref={rootRef}
      id={`feedback-adjust-tray-${entry.id}`}
      data-testid="feedback-adjust-tray"
      role="region"
      aria-label={t("feedback.adjust_title")}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close(entry.id);
        }
      }}
      className={cn(
        "flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[10px] border border-border/60 bg-secondary/30 px-2.5 py-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <span
        title={t("feedback.adjust_tray_default_hint")}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary"
      >
        <Check className="size-3" aria-hidden />
        {t("feedback.adjust_tray_default")}
      </span>

      {status === "loading" && (
        <span className="inline-flex items-center gap-1.5">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
          {t("feedback.options_loading")}
        </span>
      )}

      {status === "error" && (
        <span role="alert" className="inline-flex min-w-0 items-center gap-2 text-destructive">
          <span className="min-w-0 break-words">{error}</span>
          <button
            type="button"
            data-testid="feedback-adjust-retry"
            onClick={() => {
              load();
            }}
            className="shrink-0 cursor-pointer rounded-full border border-border/60 px-2 py-0.5 text-primary underline-offset-2 hover:underline"
          >
            {t("actions.retry")}
          </button>
        </span>
      )}

      {status === "ready" && (
        <>
          {trayOptions.length > 0 && (
            <span className="shrink-0 text-muted-foreground/80">
              {t("feedback.adjust_tray_more")}
            </span>
          )}
          {trayOptions.map((option) => {
            const isApplied = Boolean(applied[option.key]);
            const isPending = Boolean(pendingKeys[option.key]);
            return (
              <button
                key={option.key}
                type="button"
                data-testid={`feedback-adjust-option-${option.dimension}-${option.value}`}
                aria-pressed={isApplied}
                disabled={isPending}
                title={
                  isApplied
                    ? t("feedback.adjust_chip_applied_hint")
                    : t("feedback.adjust_chip_hint")
                }
                onClick={(event) => {
                  event.stopPropagation();
                  void toggleOption(option);
                }}
                className={cn(
                  "inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60",
                  isApplied
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border/60 bg-background/70 text-foreground/85 hover:bg-item-hover hover:text-foreground",
                )}
              >
                {isPending ? (
                  <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden />
                ) : isApplied ? (
                  <Check className="size-3 shrink-0" aria-hidden />
                ) : (
                  <Plus className="size-3 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 truncate">{option.text}</span>
              </button>
            );
          })}
        </>
      )}

      <button
        type="button"
        data-testid="feedback-adjust-close"
        aria-label={t("actions.collapse")}
        onClick={(event) => {
          event.stopPropagation();
          close(entry.id);
        }}
        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-muted-foreground transition-colors duration-150 hover:bg-item-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <X className="size-3.5" aria-hidden />
        {t("actions.collapse")}
      </button>
    </div>
  );
}
