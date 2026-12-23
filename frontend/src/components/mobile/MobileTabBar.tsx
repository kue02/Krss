import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useFeeds } from "@/hooks/useFeeds";
import { useUnreadCounts } from "@/hooks/useEntries";
import {
  CONTENT_TYPE_ORDER,
  contentTypeMeta,
} from "@/lib/content-type-meta";
import { setMobileTabBarHidden } from "@/stores/mobile-tab-bar-store";
import type { ContentType } from "@/types/api";

interface MobileTabBarProps {
  contentType: ContentType;
  visibleContentTypes: ContentType[];
  onSelect: (type: ContentType) => void;
}

/** 低于这个滚动位置一律算「在顶部」，此时底栏必须可见。 */
const TOP_RESET_THRESHOLD_PX = 6;
/** 方向切换后的静默期，避免惯性滚动中来回翻。 */
const DIRECTION_LOCK_MS = 300;
/** 滚动停下多久后认为手势结束，允许下一帧重新判定方向。 */
const SCROLL_SETTLE_MS = 140;
/** 触发隐藏/显示的最小位移，滤掉像素级抖动。 */
const DIRECTION_DELTA_PX = 2;
/** 收起后多久做一次落地校正（一次性，非常驻）。 */
const FALLBACK_CHECK_MS = 600;

/**
 * 移动端底部内容类型导航。
 *
 * 当前移动端没有任何常驻导航：切换内容类型必须先进侧栏，搜索要从桌面快捷键进，
 * 详情页一开就只剩返回。这个底栏把四个内容类型做成常驻一级入口，
 * 44×44 以上点击区域、56px 栏高 + 底部安全区，正文区对应留出底部 padding。
 *
 * 收起逻辑有两处必须守住，否则会出现「已经在顶部、底栏还是不见」：
 * 1. 「到顶」的判定要排在方向静默期之前——静默期只用来压制方向抖动，
 *    不能把回顶事件一起吞掉，否则 300ms 内滑回顶部就再没有事件把它叫回来。
 * 2. `last` 每次滚动都要更新，不能只在非静默分支更新，否则静默期结束后的
 *    第一帧会拿陈旧基准算出巨大位移，方向直接判反。
 */
export function MobileTabBar({
  contentType,
  visibleContentTypes,
  onSelect,
}: MobileTabBarProps) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState(false);

  // 同步给全局迷你播放条：tab 收起时迷你条滑到底部，tab 回来时被顶回去。
  useEffect(() => {
    setMobileTabBarHidden(hidden);
  }, [hidden]);
  useEffect(
    () => () => {
      setMobileTabBarHidden(false);
    },
    [],
  );

  useEffect(() => {
    let last = window.scrollY;
    let lockUntil = 0;
    let settleTimer = 0;

    /** 到顶就无条件展开，静默期与方向都不参与判断。 */
    const revealIfAtTop = () => {
      if (window.scrollY > TOP_RESET_THRESHOLD_PX) return;
      lockUntil = 0;
      setHidden(false);
    };

    const update = () => {
      const y = window.scrollY;
      const dy = y - last;
      last = y;
      if (y <= TOP_RESET_THRESHOLD_PX) {
        lockUntil = 0;
        setHidden(false);
        return;
      }
      if (performance.now() < lockUntil) return;
      if (dy > DIRECTION_DELTA_PX) {
        setHidden(true);
        lockUntil = performance.now() + DIRECTION_LOCK_MS;
      } else if (dy < -DIRECTION_DELTA_PX) {
        setHidden(false);
        lockUntil = performance.now() + DIRECTION_LOCK_MS;
      }
    };

    // 惯性滚动停止、程序化跳转（点底栏回顶、路由回填）之后都不会再有 scroll 事件，
    // 这里补一次落地校正，把静默期清掉并按真实位置对齐显隐。
    const handleSettle = () => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        lockUntil = 0;
        revealIfAtTop();
      }, SCROLL_SETTLE_MS);
    };

    const onScroll = () => {
      update();
      handleSettle();
    };

    // 滚动位置整体换掉但不派发 scroll 的场合：页面从缓存恢复、旋转屏幕、切内容类型。
    // 这些是真正的「换了上下文」，静默期也该一起清掉。
    const resyncAll = () => {
      last = window.scrollY;
      lockUntil = 0;
      revealIfAtTop();
    };

    // `resize` 在移动端是滚动过程中的高频副作用（iOS 地址栏/工具栏收放、软键盘弹出），
    // 不是上下文切换。这里只校正基准值，不能清静默期——否则正在防抖的那一刻把防抖关掉，
    // 滚动中任何一次向上抖动都会把底栏闪出来。
    const syncBaseline = () => {
      last = window.scrollY;
      revealIfAtTop();
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pageshow", resyncAll);
    window.addEventListener("resize", syncBaseline);
    window.addEventListener("orientationchange", resyncAll);
    resyncAll();

    return () => {
      window.clearTimeout(settleTimer);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pageshow", resyncAll);
      window.removeEventListener("resize", syncBaseline);
      window.removeEventListener("orientationchange", resyncAll);
    };
    // 内容类型换了就是另一份列表，沿用上一份的收起状态只会让底栏凭空消失。
  }, [contentType]);

  // 兜底：有些回到顶部的路径根本不派发 scroll（详情页返回时恢复滚动位置、
  // 列表重挂载、iOS 惯性滚动被系统接管），只靠事件会把底栏永远留在屏幕外。
  // 这里只补「一次性」校正，不做常驻轮询——收起态恰好是「用户在读长文」的常态，
  // 4Hz 的定时器会一直跑下去。
  useEffect(() => {
    if (!hidden) return;
    const reveal = () => {
      if (window.scrollY <= TOP_RESET_THRESHOLD_PX) setHidden(false);
    };
    // 落地一次校正，覆盖「位置已经变了但没有任何事件」的情况
    const timer = window.setTimeout(reveal, FALLBACK_CHECK_MS);
    // 滚动真正结束时浏览器会派发 scrollend（Safari 17+/Chrome 114+），比定时器准
    window.addEventListener("scrollend", reveal);
    // 后台标签页回到前台时校正一次
    document.addEventListener("visibilitychange", reveal);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scrollend", reveal);
      document.removeEventListener("visibilitychange", reveal);
    };
  }, [hidden]);

  const { data: feeds } = useFeeds();
  const { data: unreadCountsData } = useUnreadCounts();

  const counts = useMemo(() => {
    const total: Record<ContentType, number> = {
      article: 0,
      picture: 0,
      notification: 0,
      social: 0,
      video: 0,
      podcast: 0,
    };
    const unread = unreadCountsData?.counts ?? {};
    for (const feed of feeds ?? []) {
      total[feed.type] += unread[feed.id] ?? 0;
    }
    return total;
  }, [feeds, unreadCountsData]);

  const tabs = CONTENT_TYPE_ORDER.filter((type) =>
    visibleContentTypes.includes(type),
  );

  // 2026-12-23 重做：视图数量自适应。
  // - ≤ 5 个：按 clamp(44px, 18vw, 5.5rem) 排布、整体居中，1–2 个也收成一小组不拉伸；
  //   下限用 px 而非 rem，界面字号放大时不会把 5 个 tab 撑得比屏幕还宽；
  // - ≥ 6 个：固定 3.5rem 宽度的单行横滑轨道，视图再多也不会挤扁 / 加高。
  // 两种模式都放在同一个横向滚动层里：界面字号调大或超窄屏导致总宽超出胶囊时，
  // 仍可横向滑动，不会被 overflow-hidden 裁掉首尾 tab。
  // 切换视图时把当前 tab 手动滚到可视区中央（不用 CSS scroll-snap，避免与居中互抢；
  // 首帧与「减少动态效果」下瞬时定位）。
  const dense = tabs.length > 5;
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<ContentType, HTMLButtonElement | null>>>(
    {},
  );
  const centeredOnceRef = useRef(false);
  useEffect(() => {
    const scroller = scrollerRef.current;
    const tab = tabRefs.current[contentType];
    if (!scroller || !tab) return;
    // fit 模式只有内容确实溢出（大字号 / 超窄屏）时才需要滚动定位
    if (!dense && scroller.scrollWidth <= scroller.clientWidth) return;
    const reduceMotion =
      document.documentElement.dataset.reduceMotion === "true" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
    const animate = centeredOnceRef.current && !reduceMotion;
    centeredOnceRef.current = true;
    const scrollerRect = scroller.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    const left =
      scroller.scrollLeft +
      (tabRect.left - scrollerRect.left) -
      (scrollerRect.width - tabRect.width) / 2;
    scroller.scrollTo?.({
      left: Math.max(0, left),
      behavior: animate ? "smooth" : "auto",
    });
  }, [contentType, dense]);

  if (tabs.length === 0) return null;

  return (
    <nav
      aria-label={t("content_type.nav_label")}
      data-state={hidden ? "hidden" : "open"}
      inert={hidden}
      className={cn(
        "mobile-tab-bar pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-1 transition-transform duration-300 ease-out",
        hidden ? "translate-y-full" : "translate-y-0",
      )}
    >
      {/* 2026-12-23 重做：悬浮胶囊底栏（不再是贴底通栏）。宽度随视图数收放：
          1–2 个视图时是一颗小胶囊居中；6 个以上在胶囊内单行横滑，高度恒为 56px。 */}
      <div className="pointer-events-auto flex max-w-full min-w-0 overflow-hidden rounded-2xl border border-border/50 bg-background/85 shadow-[0_8px_24px_rgba(0,0,0,0.10)] backdrop-blur-xl">
        <div
          ref={scrollerRef}
          data-testid="mobile-tab-scroller"
          className="min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <div
            role="tablist"
            data-layout={dense ? "rail" : "fit"}
            className={cn(
              "mx-auto flex h-14 w-max min-w-full items-stretch justify-center",
              dense && "px-0.5",
            )}
          >
            {tabs.map((type) => {
              const meta = contentTypeMeta[type];
              const Icon = meta.icon;
              const active = contentType === type;
              const count = counts[type] ?? 0;
              return (
                <button
                  key={type}
                  ref={(el) => {
                    tabRefs.current[type] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelect(type)}
                  className={cn(
                    "relative flex h-full shrink-0 flex-col items-center justify-center gap-0.5 outline-none transition-colors duration-200 active:scale-[0.96]",
                    dense
                      ? "w-14"
                      : "w-[clamp(44px,18vw,5.5rem)]",
                    active ? "text-accent" : "text-muted-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "relative flex h-8 w-12 items-center justify-center rounded-full transition-colors duration-200",
                      active && "bg-accent/12",
                    )}
                  >
                    <Icon className="size-[21px]" />
                    {count > 0 ? (
                      <span
                        className={cn(
                          "absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-none tabular-nums",
                          active
                            ? "bg-accent text-accent-foreground"
                            : "bg-default text-muted-foreground",
                        )}
                      >
                        {count}
                      </span>
                    ) : null}
                  </span>
                  <span className="max-w-full truncate px-1 text-[10px] font-semibold leading-3">
                    {t(meta.labelKey)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </nav>
  );
}
