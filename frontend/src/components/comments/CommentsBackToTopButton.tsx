import { useEffect, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { ChevronIcon } from "@/components/ui/icons";
import { ToCommentsIcon } from "./comments-icons";

type Stage = "stage1" | "stage2";

/** 与 `useEntryContentScroll` 的顶部阈值口径一致：滚到页面顶部即复位。 */
const TOP_THRESHOLD = 48;

interface CommentsBackToTopButtonProps {
  commentRootRef: RefObject<HTMLElement | null>;
  scrollNode?: HTMLElement | null;
  /** 显隐状态上报：宿主据此隐藏旧的单段式回顶按钮，避免两个悬浮圆钮叠压。 */
  onVisibleChange?: (visible: boolean) => void;
}

/**
 * 两段式回到顶部悬浮按钮：
 * - stage1：评论区滚出视口后出现，点击平滑滚到评论区顶部并切 stage2；
 * - stage2：点击滚到页面顶部并复位；
 * - 手动滚动离开 / 回到页面顶部自动复位，可再次触发。
 * 与现有单段式 `BackToTopButton` 共存，不合并。
 */
export function CommentsBackToTopButton({
  commentRootRef,
  scrollNode,
  onVisibleChange,
}: CommentsBackToTopButtonProps) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<Stage>("stage1");
  const [rootOutOfView, setRootOutOfView] = useState(false);
  const [atTop, setAtTop] = useState(false);

  const scroller =
    scrollNode ??
    (typeof document !== "undefined"
      ? (document.scrollingElement ?? document.documentElement)
      : null);

  useEffect(() => {
    const root = commentRootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0];
      const out = entry ? !entry.isIntersecting : false;
      setRootOutOfView(out);
      if (!out) setStage("stage1");
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [commentRootRef]);

  useEffect(() => {
    if (!scroller) return;
    const onScroll = () => {
      const top = scroller.scrollTop < TOP_THRESHOLD;
      setAtTop(top);
      if (top) setStage("stage1");
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scroller]);

  const hidden = !rootOutOfView || atTop;

  useEffect(() => {
    onVisibleChange?.(!hidden);
  }, [hidden, onVisibleChange]);

  const handleClick = () => {
    const reduce =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior = reduce ? "auto" : "smooth";

    if (stage === "stage1") {
      const root = commentRootRef.current;
      if (root) {
        if (scroller) {
          const top = root.getBoundingClientRect().top + scroller.scrollTop - 12;
          scroller.scrollTo({ top, behavior });
        } else {
          root.scrollIntoView({ block: "start", behavior });
        }
      }
      setStage("stage2");
    } else {
      scroller?.scrollTo({ top: 0, behavior });
      setAtTop(true);
      setStage("stage1");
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
