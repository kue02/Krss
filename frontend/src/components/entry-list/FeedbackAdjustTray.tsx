import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Plus, X } from "lucide-react";
import { Button, Chip, Spinner } from "@heroui/react";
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
import {
  feedbackAdjustTrayId,
  makeFeedbackAdjustKey,
  useFeedbackAdjustStore,
} from "@/stores/feedback-adjust-store";
import { cn } from "@/lib/utils";

/**
 * 「调整少看范围」行内面板（k 2027-01-02：不要弹框）。
 *
 * - 默认态就是「仅这篇」：不选任何附加项即只保留不感兴趣标记，不写任何少看约束；
 * - 该篇已有的受控标签 / 作者 / 订阅作为可点 chip：点一下立即写成少看约束，
 *   再点一次撤销；不临时生成标签、不做多选 + 应用；
 * - 挂在每个条目底部（各列表视图自行挂载），由 `useFeedbackAdjustStore` 控制
 *   同一时间只展开一条；无遮罩、不锁焦点、不挡列表其它区域。
 * - `adjustScope` 必须与同一行的 `EntryFeedbackButtons` 一致：同一条目同时出现在
 *   背景列表与搜索弹窗等多处时，面板按实例区分，不会互相关闭或重复渲染。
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

function buildOptions(
  options: FeedbackOptions | null,
  t: (key: string, vars?: Record<string, unknown>) => string,
): TrayOption[] {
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

/**
 * 同实例挂载计数：StrictMode 会「挂载 → 清理 → 再挂载」，
 * 卸载关闭必须延后到微任务并确认没有重挂载，否则条件挂载的面板展开即自关。
 */
const mountedTrayCounts = new Map<string, number>();

function retainTray(key: string) {
  mountedTrayCounts.set(key, (mountedTrayCounts.get(key) ?? 0) + 1);
}

function releaseTray(key: string) {
  const next = (mountedTrayCounts.get(key) ?? 0) - 1;
  if (next > 0) {
    mountedTrayCounts.set(key, next);
    return;
  }
  mountedTrayCounts.delete(key);
  queueMicrotask(() => {
    if ((mountedTrayCounts.get(key) ?? 0) > 0) return;
    const state = useFeedbackAdjustStore.getState();
    if (state.activeKey === key) state.close(key);
  });
}

function focusAdjustTrigger(key: string) {
  const triggers =
    document.querySelectorAll<HTMLElement>("[data-feedback-adjust-trigger]");
  for (const trigger of triggers) {
    if (trigger.dataset.feedbackAdjustTrigger === key) {
      trigger.focus({ preventScroll: true });
      return;
    }
  }
}

export function FeedbackAdjustTray({
  entry,
  className,
  adjustScope = "default",
}: {
  entry: Entry;
  className?: string;
  /** 与同一行 EntryFeedbackButtons 的 adjustScope 保持一致 */
  adjustScope?: string;
}) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const adjustKey = makeFeedbackAdjustKey(adjustScope, entry.id);
  const trayId = feedbackAdjustTrayId(adjustKey);
  const active = useFeedbackAdjustStore((state) => state.activeKey === adjustKey);
  const close = useFeedbackAdjustStore((state) => state.close);
  const rootRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const pendingRef = useRef<Set<string>>(new Set());
  const [options, setOptions] = useState<FeedbackOptions | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<Record<string, RecommendConstraint>>({});
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});

  // 加载可选项 + 当前生效的少看约束：两者任一失败都进入可重试错误态。
  // 约束列表失败不能当成「没有已应用约束」，否则点已生效 chip 会把约束续期而不是撤销。
  const load = useCallback(() => {
    const seq = ++requestSeqRef.current;
    setStatus("loading");
    setError(null);
    setOptions(null);
    setApplied({});
    setPendingKeys({});
    void (async () => {
      try {
        const [data, list] = await Promise.all([
          getRecommendFeedbackOptions(entry.id),
          listRecommendConstraints(),
        ]);
        if (seq !== requestSeqRef.current) return;
        const existingApplied: Record<string, RecommendConstraint> = {};
        for (const item of list.items ?? []) {
          existingApplied[constraintKey(item.dimension, item.value)] = item;
        }
        setOptions(data);
        setApplied(existingApplied);
        setStatus("ready");
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(
          err instanceof Error && err.message
            ? err.message
            : tRef.current("feedback.options_load_failed"),
        );
        setStatus("error");
      }
    })();
  }, [entry.id]);

  // 打开时拉取；收起 / 切条目 / 卸载时让在途请求失效，再次展开从 loading 开始（不闪旧数据）
  useEffect(() => {
    if (!active) {
      requestSeqRef.current += 1;
      // 只在确有状态时重置，避免未展开的面板每次渲染都触发一次重渲染
      setOptions((prev) => (prev === null ? prev : null));
      setError((prev) => (prev === null ? prev : null));
      setStatus((prev) => (prev === "idle" ? prev : "idle"));
      setApplied((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      setPendingKeys((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [active, load]);

  // 面板卸载（虚拟滚动 / 关闭搜索弹窗 / 条目移除）时收起本实例；延后检查以兼容 StrictMode
  useEffect(() => {
    retainTray(adjustKey);
    return () => releaseTray(adjustKey);
  }, [adjustKey]);

  // 打开后把焦点交给面板（不锁焦点），并把面板滚入视口
  useEffect(() => {
    if (!active) return;
    const frame = window.requestAnimationFrame(() => {
      rootRef.current?.focus({ preventScroll: true });
      rootRef.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active]);

  useEffect(() => {
    if (!active || status !== "ready") return;
    const frame = window.requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, status]);

  const closeAndRestoreFocus = useCallback(() => {
    close(adjustKey);
    focusAdjustTrigger(adjustKey);
  }, [close, adjustKey]);

  // Esc 在焦点仍停留于「调整」按钮 / 面板外时也要能收起当前面板
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [active, closeAndRestoreFocus]);

  const toggleOption = async (option: TrayOption) => {
    if (pendingRef.current.has(option.key)) return;
    const seq = requestSeqRef.current;
    pendingRef.current.add(option.key);
    setPendingKeys((prev) => ({ ...prev, [option.key]: true }));
    try {
      const existing = applied[option.key];
      if (existing) {
        await deleteRecommendConstraint(existing.id);
        if (requestSeqRef.current === seq) {
          setApplied((prev) => {
            const next = { ...prev };
            delete next[option.key];
            return next;
          });
        }
      } else {
        const created = await createRecommendConstraint({
          dimension: option.dimension,
          value: option.value,
          label: option.label,
        });
        if (created && requestSeqRef.current === seq) {
          setApplied((prev) => ({ ...prev, [option.key]: created }));
        }
      }
      invalidateRecommended();
    } catch (err) {
      showToast(
        err instanceof Error && err.message
          ? err.message
          : t("feedback.adjust_failed"),
      );
    } finally {
      pendingRef.current.delete(option.key);
      if (requestSeqRef.current === seq) {
        setPendingKeys((prev) => {
          const next = { ...prev };
          delete next[option.key];
          return next;
        });
      }
    }
  };

  if (!active) return null;

  const effectiveStatus = status === "idle" ? "loading" : status;
  const trayOptions = buildOptions(options, t);

  return (
    <div
      ref={rootRef}
      id={trayId}
      data-testid="feedback-adjust-tray"
      role="region"
      aria-label={t("feedback.adjust_title")}
      tabIndex={-1}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[10px] border border-border/60 bg-secondary/30 px-2.5 py-2 text-xs text-muted-foreground focus:outline-none",
        className,
      )}
    >
      <Chip
        size="sm"
        variant="soft"
        color="accent"
        title={t("feedback.adjust_tray_default_hint")}
        aria-label={`${t("feedback.adjust_tray_default")}：${t("feedback.adjust_tray_default_hint")}`}
        className="h-5 shrink-0 px-2"
      >
        <Chip.Label className="inline-flex items-center gap-1 text-[11px] leading-[14px] font-medium">
          <Check className="size-3" aria-hidden />
          {t("feedback.adjust_tray_default")}
        </Chip.Label>
      </Chip>

      {effectiveStatus === "loading" && (
        <span className="inline-flex items-center gap-1.5">
          <Spinner size="sm" className="size-3.5" aria-hidden />
          {t("feedback.options_loading")}
        </span>
      )}

      {effectiveStatus === "error" && (
        <span role="alert" className="inline-flex min-w-0 items-center gap-2 text-destructive">
          <span className="min-w-0 break-words">{error}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="feedback-adjust-retry"
            onPress={() => load()}
            className="h-5 min-h-0 shrink-0 rounded-full border border-border/60 px-2 py-0 text-[11px] font-normal text-primary hover:bg-item-hover"
          >
            {t("actions.retry")}
          </Button>
        </span>
      )}

      {effectiveStatus === "ready" && (
        <>
          {trayOptions.length === 0 ? (
            <span className="text-muted-foreground/80">
              {t("feedback.adjust_tray_empty")}
            </span>
          ) : (
            <>
              <span className="shrink-0 text-muted-foreground/80">
                {t("feedback.adjust_tray_more")}
              </span>
              {trayOptions.map((option) => {
                const isApplied = Boolean(applied[option.key]);
                const isPending = Boolean(pendingKeys[option.key]);
                const hint = t(
                  isApplied
                    ? "feedback.adjust_chip_applied_hint"
                    : "feedback.adjust_chip_hint",
                );
                const accessibleLabel = `${option.text} · ${hint}`;
                return (
                  <span
                    key={option.key}
                    title={accessibleLabel}
                    aria-busy={isPending}
                    className="inline-flex min-w-0 max-w-full shrink"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`feedback-adjust-option-${option.dimension}-${option.value}`}
                      aria-pressed={isApplied}
                      aria-label={accessibleLabel}
                      isDisabled={isPending}
                      onPress={() => {
                        void toggleOption(option);
                      }}
                      className={cn(
                        "h-6 min-h-0 min-w-0 max-w-full shrink gap-1 rounded-full border px-2 py-0 text-[11px] font-normal transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60",
                        isApplied
                          ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                          : "border-border/60 bg-background/70 text-foreground/85 hover:bg-item-hover hover:text-foreground",
                      )}
                    >
                      {isPending ? (
                        <>
                          <Spinner size="sm" className="size-3 shrink-0" aria-hidden />
                          <span className="sr-only">{t("feedback.options_loading")}</span>
                        </>
                      ) : isApplied ? (
                        <Check className="size-3 shrink-0" aria-hidden />
                      ) : (
                        <Plus className="size-3 shrink-0" aria-hidden />
                      )}
                      <span className="min-w-0 truncate">{option.text}</span>
                    </Button>
                  </span>
                );
              })}
            </>
          )}
        </>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="feedback-adjust-close"
        aria-label={t("actions.collapse")}
        onPress={closeAndRestoreFocus}
        className="ml-auto h-6 min-h-0 shrink-0 gap-1 rounded-full px-1.5 py-0 text-[11px] font-normal text-muted-foreground hover:bg-item-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <X className="size-3.5" aria-hidden />
        {t("actions.collapse")}
      </Button>
    </div>
  );
}
