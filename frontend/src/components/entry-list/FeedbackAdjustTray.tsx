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
 *
 * 外层 `FeedbackAdjustTray` 只订阅 `activeKey`，未展开的条目不会创建面板状态、
 * 请求副作用或监听器；只有当前展开的实例才挂载内层内容。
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
    const feedLabel = options.feed.title?.trim() || options.feed.id;
    result.push({
      key: constraintKey("feed", options.feed.id),
      dimension: "feed",
      value: options.feed.id,
      label: feedLabel,
      text: t("feedback.adjust_feed", { feed: feedLabel }),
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
/** 当前实例的刷新入口：旧实例的在途写请求完成后，用它让新展开的面板重新对齐服务端。 */
const trayReloaders = new Map<string, () => void>();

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

function notifyTrayReload(key: string) {
  trayReloaders.get(key)?.();
}

function findAdjustTrigger(key: string): HTMLElement | null {
  const triggers =
    document.querySelectorAll<HTMLElement>("[data-feedback-adjust-trigger]");
  for (const trigger of triggers) {
    if (trigger.dataset.feedbackAdjustTrigger === key) return trigger;
  }
  return null;
}

function focusAdjustTrigger(key: string) {
  findAdjustTrigger(key)?.focus({ preventScroll: true });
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
  const adjustKey = makeFeedbackAdjustKey(adjustScope, entry.id);
  const active = useFeedbackAdjustStore((state) => state.activeKey === adjustKey);
  if (!active) return null;
  return (
    <FeedbackAdjustTrayContent
      entry={entry}
      className={className}
      adjustKey={adjustKey}
      trayId={feedbackAdjustTrayId(adjustKey)}
    />
  );
}

function FeedbackAdjustTrayContent({
  entry,
  className,
  adjustKey,
  trayId,
}: {
  entry: Entry;
  className?: string;
  adjustKey: string;
  trayId: string;
}) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const close = useFeedbackAdjustStore((state) => state.close);
  const rootRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const pendingTokensRef = useRef<Map<string, symbol>>(new Map());
  const [options, setOptions] = useState<FeedbackOptions | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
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
    // 保留仍在途的点选写请求（旧面板写完成后触发本面板重载时，不让同一 chip 短暂重新可点）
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

  // 打开时拉取；卸载时让在途请求失效
  useEffect(() => {
    const pendingTokens = pendingTokensRef.current;
    load();
    return () => {
      requestSeqRef.current += 1;
      pendingTokens.clear();
    };
  }, [load]);

  // 面板卸载（虚拟滚动 / 关闭搜索弹窗 / 条目移除）时收起本实例；延后检查以兼容 StrictMode
  useEffect(() => {
    retainTray(adjustKey);
    return () => releaseTray(adjustKey);
  }, [adjustKey]);

  // 旧实例的在途写请求完成后，让当前重新展开的同 key 面板重新对齐服务端状态。
  useEffect(() => {
    const reloader = () => load();
    trayReloaders.set(adjustKey, reloader);
    return () => {
      if (trayReloaders.get(adjustKey) === reloader) trayReloaders.delete(adjustKey);
    };
  }, [adjustKey, load]);

  // 打开后把焦点交给面板（不锁焦点），并把面板滚入视口
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      rootRef.current?.focus({ preventScroll: true });
      rootRef.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (status !== "ready") return;
    const frame = window.requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [status]);

  const closeAndRestoreFocus = useCallback(() => {
    close(adjustKey);
    focusAdjustTrigger(adjustKey);
  }, [close, adjustKey]);

  // Esc 在焦点属于本面板 / 对应「调整」按钮时收起当前面板。
  // 挂在 window capture：优先于 Radix Dialog 的 document capture（搜索弹窗内先收面板、
  // 不直接关整个弹窗）；但只在焦点确实位于本面板或本实例触发按钮时才处理，
  // 背景面板不会抢其它浮层（Radix 弹窗 / 右键菜单）的 Esc，也放行输入法组词。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) {
        return;
      }
      const target = event.target instanceof Node ? event.target : null;
      const activeElement = document.activeElement;
      const trigger = findAdjustTrigger(adjustKey);
      const root = rootRef.current;
      const inScope = (node: Node | null) =>
        Boolean(node && root && (root === node || root.contains(node))) ||
        Boolean(trigger && node && (trigger === node || trigger.contains(node)));
      if (!inScope(target) && !inScope(activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [adjustKey, closeAndRestoreFocus]);

  const toggleOption = async (option: TrayOption) => {
    if (pendingTokensRef.current.has(option.key)) return;
    const seq = requestSeqRef.current;
    const token = Symbol(option.key);
    pendingTokensRef.current.set(option.key, token);
    setPendingKeys((prev) => ({ ...prev, [option.key]: true }));
    let committed = false;
    try {
      const existing = applied[option.key];
      if (existing) {
        await deleteRecommendConstraint(existing.id);
        committed = true;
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
        committed = true;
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
      if (pendingTokensRef.current.get(option.key) === token) {
        pendingTokensRef.current.delete(option.key);
        if (requestSeqRef.current === seq) {
          setPendingKeys((prev) => {
            const next = { ...prev };
            delete next[option.key];
            return next;
          });
        }
      }
      // 面板收起/重开后旧请求才落地的，让当前展开的同一面板重新对齐服务端
      if (committed && requestSeqRef.current !== seq) {
        notifyTrayReload(adjustKey);
      }
    }
  };

  const trayOptions = buildOptions(options, t);
  const hasAppliedOption = trayOptions.some((option) => Boolean(applied[option.key]));
  const defaultHint = hasAppliedOption
    ? t("feedback.adjust_tray_default_with_rules")
    : t("feedback.adjust_tray_default_hint");

  return (
    <div
      ref={rootRef}
      id={trayId}
      data-testid="feedback-adjust-tray"
      role="region"
      aria-label={t("feedback.adjust_title")}
      aria-busy={status === "loading"}
      tabIndex={-1}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // 焦点在面板内时不再把任何按键冒泡给全局/列表快捷键（j/k/m/s/v/f/r）；
        // Esc 已由 window capture 的收起监听优先处理，这里也兜底阻止继续传播。
        event.stopPropagation();
        if (
          (event.key === "Enter" || event.key === " ") &&
          event.target === event.currentTarget
        ) {
          event.preventDefault();
        }
      }}
      className={cn(
        "flex w-full min-w-0 cursor-default flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[10px] border border-border/60 bg-secondary/30 px-2.5 py-2 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        className,
      )}
    >
      <Chip
        size="sm"
        variant="soft"
        color="accent"
        title={defaultHint}
        aria-label={`${t("feedback.adjust_tray_default")} · ${defaultHint}`}
        className="h-5 shrink-0 px-2"
      >
        <Chip.Label className="inline-flex items-center gap-1 text-[11px] leading-[14px] font-medium">
          <Check className="size-3" aria-hidden />
          {t("feedback.adjust_tray_default")}
        </Chip.Label>
      </Chip>
      <span className="min-w-0 text-[11px] text-muted-foreground/80">
        {defaultHint}
      </span>

      {status === "loading" && (
        <span role="status" className="inline-flex items-center gap-1.5">
          <Spinner size="sm" className="size-3.5" aria-hidden />
          {t("feedback.options_loading")}
        </span>
      )}

      {status === "error" && (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-2 text-destructive">
          <span role="alert" className="min-w-0 break-words">
            {error}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="feedback-adjust-retry"
            onPress={() => {
              rootRef.current?.focus({ preventScroll: true });
              load();
            }}
            className="h-6 min-h-0 shrink-0 rounded-full border border-border/60 px-2 py-0 text-[11px] font-normal text-primary hover:bg-item-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-5"
          >
            {t("actions.retry")}
          </Button>
        </span>
      )}

      {status === "ready" && (
        <>
          <span className="sr-only" role="status" aria-live="polite">
            {t("feedback.adjust_tray_ready")}
          </span>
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
                const accessibleLabel = isPending
                  ? `${option.text} · ${t("feedback.options_loading")}`
                  : `${option.text} · ${hint}`;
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
                      aria-disabled={isPending ? "true" : undefined}
                      data-pending={isPending ? "true" : undefined}
                      onPress={() => {
                        if (!isPending) void toggleOption(option);
                      }}
                      className={cn(
                        "h-7 min-h-0 min-w-0 max-w-full shrink gap-1 rounded-full border px-2 py-0 text-[11px] font-normal transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-6",
                        isPending && "cursor-wait opacity-60",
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
        className="ml-auto h-7 min-h-0 shrink-0 gap-1 rounded-full px-1.5 py-0 text-[11px] font-normal text-muted-foreground hover:bg-item-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-6"
      >
        <X className="size-3.5" aria-hidden />
        {t("actions.collapse")}
      </Button>
    </div>
  );
}
