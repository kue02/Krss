import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { ChevronIcon } from "@/components/ui/icons";
import { ToCommentsIcon } from "./comments-icons";

type Stage = "stage1" | "stage2";
type Pending = "comments" | "page" | null;

/** 与 `useEntryContentScroll` 的顶部阈值口径一致：滚到页面顶部即复位。 */
const TOP_THRESHOLD = 48;
/** 平滑滚动到位判定容差（px）。 */
const ARRIVE_EPSILON = 4;
/** 回评论区顶部时在吸顶栏下方预留的间距（px）。 */
const COMMENT_RESERVE = 12;

interface CommentsBackToTopButtonProps {
  commentRootRef: RefObject<HTMLElement | null>;
  scrollNode?: HTMLElement | null;
  /** 显隐状态上报：宿主据此隐藏旧的单段式回顶按钮，避免两个悬浮圆钮叠压。 */
  onVisibleChange?: (visible: boolean) => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * 两段式回到顶部悬浮按钮：
 * - stage1：评论区标题滚出滚动视口顶部后出现，点击平滑滚到评论区顶部，**滚动到达后**切 stage2；
 * - stage2：点击滚到页面顶部，到达后复位；
 * - 平滑滚动被 wheel / 触摸 / 指针打断时不切阶段，保持当前阶段；
 * - stage2 下手动滚离评论区范围（上/下）回 stage1；回到页面顶部回 hidden。
 * 与现有单段式 `BackToTopButton` 共存，不合并。
 */
export function CommentsBackToTopButton({
  commentRootRef,
  scrollNode,
  onVisibleChange,
}: CommentsBackToTopButtonProps) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<Stage>("stage1");
  const [pending, setPending] = useState<Pending>(null);
  const [rootOutOfView, setRootOutOfView] = useState(false);
  const [atTop, setAtTop] = useState(false);

  const stageRef = useRef<Stage>(stage);
  const pendingRef = useRef<Pending>(pending);
  const pendingTargetRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const isWindowScroller =
    !scrollNode ||
    (typeof document !== "undefined" &&
      (scrollNode === document.scrollingElement || scrollNode === document.documentElement));
  const scroller = isWindowScroller
    ? typeof document !== "undefined"
      ? (document.scrollingElement ?? document.documentElement)
      : null
    : scrollNode;

  const updateStage = useCallback((next: Stage) => {
    if (stageRef.current === next) return;
    stageRef.current = next;
    setStage(next);
  }, []);

  const updatePending = useCallback((next: Pending) => {
    if (pendingRef.current === next) return;
    pendingRef.current = next;
    setPending(next);
  }, []);

  /** 滚动视口在当前视口中的上下边界（独立滚动容器取容器 rect，window 取 0..innerHeight）。 */
  const getViewportBounds = useCallback(() => {
    if (isWindowScroller || typeof window === "undefined") {
      return { top: 0, bottom: window.innerHeight };
    }
    const rect = scroller?.getBoundingClientRect();
    return rect
      ? { top: rect.top, bottom: rect.bottom }
      : { top: 0, bottom: window.innerHeight };
  }, [isWindowScroller, scroller]);

  const measure = useCallback(() => {
    if (!scroller) return;
    const scrollTop = scroller.scrollTop;
    const bounds = getViewportBounds();
    const top = scrollTop < TOP_THRESHOLD;

    setAtTop((prev) => (prev === top ? prev : top));
    if (top) {
      updatePending(null);
      pendingTargetRef.current = null;
      updateStage("stage1");
    }

    const root = commentRootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const out = rect.top < bounds.top;
    setRootOutOfView((prev) => (prev === out ? prev : out));

    const currentPending = pendingRef.current;
    if (currentPending === "comments") {
      const target = pendingTargetRef.current;
      if (target != null && Math.abs(scrollTop - target) <= ARRIVE_EPSILON) {
        pendingTargetRef.current = null;
        updatePending(null);
        updateStage("stage2");
      }
      return;
    }
    if (currentPending === "page") {
      if (top) {
        pendingTargetRef.current = null;
        updatePending(null);
      }
      return;
    }
    if (stageRef.current === "stage2" && !top) {
      // 手动滚动离开评论区范围（整体滚到视口上方或下方）→ 回 stage1。
      const leftRange = rect.bottom <= bounds.top || rect.top >= bounds.bottom;
      if (leftRange) updateStage("stage1");
    }
  }, [commentRootRef, getViewportBounds, scroller, updatePending, updateStage]);

  const scheduleMeasure = useCallback(() => {
    if (rafRef.current != null) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setTimeout(measure, 0);
      return;
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    const root = commentRootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(() => {
      // 评论区很长时整个 section 始终与视口相交，精确判定统一交给 measure()。
      scheduleMeasure();
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [commentRootRef, scheduleMeasure]);

  useEffect(() => {
    if (!scroller) return;
    scroller.addEventListener("scroll", scheduleMeasure, { passive: true });
    scheduleMeasure();
    return () => {
      scroller.removeEventListener("scroll", scheduleMeasure);
      if (rafRef.current != null && typeof window !== "undefined" && window.cancelAnimationFrame) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scroller, scheduleMeasure]);

  // 平滑滚动中途用户滚轮 / 触摸 / 拖拽：取消阶段切换，保持当前阶段。
  useEffect(() => {
    if (!pending) return;
    const cancelPending = () => {
      pendingTargetRef.current = null;
      updatePending(null);
    };
    window.addEventListener("wheel", cancelPending, { passive: true });
    window.addEventListener("touchstart", cancelPending, { passive: true });
    window.addEventListener("pointerdown", cancelPending, { passive: true });
    return () => {
      window.removeEventListener("wheel", cancelPending);
      window.removeEventListener("touchstart", cancelPending);
      window.removeEventListener("pointerdown", cancelPending);
    };
  }, [pending, updatePending]);

  // stage1 仅在评论区顶部滚出视口时出现；平滑滚动进行中保持可见；
  // stage2（已回到评论区顶、下一次要回页面顶）保持可见直到用户二次点击回页面顶或手动滚离评论区。
  const hidden =
    atTop || (stage === "stage1" && !rootOutOfView && pending !== "comments");

  useEffect(() => {
    onVisibleChange?.(!hidden);
  }, [hidden, onVisibleChange]);

  const handleClick = () => {
    const reduce = prefersReducedMotion();
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";

    if (stage === "stage1") {
      const root = commentRootRef.current;
      if (root && scroller) {
        const bounds = getViewportBounds();
        const target = Math.max(
          0,
          root.getBoundingClientRect().top - bounds.top + scroller.scrollTop - COMMENT_RESERVE,
        );
        pendingTargetRef.current = target;
        updatePending("comments");
        scroller.scrollTo({ top: target, behavior });
        if (reduce) {
          pendingTargetRef.current = null;
          updatePending(null);
          updateStage("stage2");
        }
      } else {
        updateStage("stage2");
      }
      return;
    }

    if (scroller) {
      pendingTargetRef.current = 0;
      updatePending("page");
      scroller.scrollTo({ top: 0, behavior });
      if (reduce) {
        pendingTargetRef.current = null;
        updatePending(null);
        updateStage("stage1");
        setAtTop(true);
      }
    } else {
      updateStage("stage1");
      setAtTop(true);
    }
    if (scroller && behavior === "auto") {
      pendingTargetRef.current = null;
      updatePending(null);
      updateStage("stage1");
      setAtTop(true);
    }
  };

  const label =
    stage === "stage2" ? t("comments.back_to_top_page") : t("comments.back_to_comments");
  const stageLabel = hidden ? "hidden" : stage;

  return (
    <button
      type="button"
      data-testid="comments-back-to-top"
      data-stage={stageLabel}
      onClick={handleClick}
      aria-label={label}
      className={cn(
        "fixed right-4 bottom-[max(2.75rem,calc(env(safe-area-inset-bottom)+0.75rem))] md:right-6 z-30",
        "flex size-10 items-center justify-center rounded-full",
        "bg-background/80 backdrop-blur border border-border shadow-lg",
        "text-muted-foreground hover:text-foreground hover:bg-background",
        "transition-all duration-300",
        hidden
          ? "opacity-0 translate-y-4 pointer-events-none"
          : "opacity-100 translate-y-0",
      )}
    >
      {stage === "stage2" ? (
        <ChevronIcon className="size-5" />
      ) : (
        <ToCommentsIcon className="size-5" />
      )}
    </button>
  );
}
