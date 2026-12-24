import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Star } from "lucide-react";
import { Ripple } from "m3-ripple";
import { cn } from "@/lib/utils";
import { apiUrl } from "@/lib/server-url";
import { stripHtml } from "@/lib/html-utils";
import { FeedIcon } from "@/components/ui/feed-icon";
import { R18Blur } from "@/components/r18/R18Blur";
import { useIsR18 } from "@/hooks/useIsR18";
import { EntryBriefLine } from "@/components/entry-list/EntryBriefLine";
import {
  EntryFeedbackButtons,
  entryFeedbackHoverClass,
} from "@/components/entry-list/EntryFeedbackButtons";
import { EntryReasonChips } from "@/components/entry-list/EntryReasonChips";
import { EntryRuleBadge } from "@/components/entry-list/EntryRuleBadge";
import { QualityBadges } from "@/components/entry-list/quality-badges";
import { MachineTranslatedBadge } from "@/components/entry-list/machine-translated-badge";
import {
  UnreadIndicator,
  unreadRowClass,
} from "@/components/entry-list/unread-indicator";
import { ContentTypeBadge } from "@/components/ui/content-type-badge";
import { useUISettingKey } from "@/hooks/useUISettings";
import { useEntrySourceJump } from "@/components/entry-list/entry-source-jump";
import {
  EntryContextMenuContent,
  SOCIAL_CLIPPED_SLACK_PX,
  SOCIAL_COLLAPSED_PX,
} from "@/components/entry-list/EntryListItem";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFeedMenuActions } from "@/hooks/useFeedMenuActions";
import { useMobileLongPress } from "@/hooks/useMobileLongPress";
import { useTranslationStore } from "@/stores/translation-store";
import { resolveEntryAutoTranslate } from "@/lib/auto-translate";
import {
  entryTimestampByBasis,
  formatClockTime,
  timelineCollapseClampLines,
  type TimelineCollapse,
  type TimelineTimeBasis,
} from "@/lib/timeline-model";
import type { Entry, Feed } from "@/types/api";

const NOTIFICATION_PREVIEW_CHARS = 200;

interface RecommendedNotificationCardProps {
  entry: Entry;
  feed?: Feed;
  isSelected?: boolean;
  /** 继承通知视图「长内容自动展开」：与通知卡片同一口径，自然高度超过阈值才展开。 */
  autoExpandLong?: boolean;
  /** 继承通知视图的自动翻译配置，译文优先展示，与通知卡片一致。 */
  autoTranslate?: boolean;
  targetLanguage?: string;
  /** 继承通知视图的未读计数（显示在 UnreadIndicator 上）。 */
  feedUnreadCount?: number;
  /** 继承通知视图的排布档（卡片流 / 时间轴），决定通知卡片的基础样式。 */
  notificationLayout?: "timeline" | "cards";
  /** 继承通知视图的时间基准（发布时间 / 抓取时间）。 */
  timeBasis?: TimelineTimeBasis;
  /** 继承通知视图的折叠行数（2 行 / 更少 / 全部），与通知原生卡片一致。 */
  collapse?: TimelineCollapse;
  onSelect: (entryId: string) => void;
  onSelectFeedFromEntry?: (feedId: string) => void;
  isMobile?: boolean;
  onMarkAboveEntry?: (entryId: string) => void;
  onLongPress?: (entry: Entry, point: { x: number; y: number }) => void;
}

/**
 * 推荐流里的通知条目：沿用通知视图原生卡片的来源行 / 时刻 / 标题 / 摘要 /
 * 正文预览与未读反馈样式，只额外挂一枚内容类型标签与推荐理由。
 * 通知视图的卡片流与时间轴排布都在通知视图里生效，这里同样跟随设置切换基础样式。
 */
export const RecommendedNotificationCard = memo(
  function RecommendedNotificationCard({
    entry,
    feed,
    isSelected = false,
    autoExpandLong = false,
    autoTranslate = false,
    targetLanguage = "zh-CN",
    feedUnreadCount,
    notificationLayout = "timeline",
    timeBasis = "published",
    collapse = "2",
    onSelect,
    onSelectFeedFromEntry,
    isMobile = false,
    onMarkAboveEntry,
    onLongPress,
  }: RecommendedNotificationCardProps) {
    const { t } = useTranslation();
    const transparentEntryCards = useUISettingKey("transparentEntryCards");
    const unreadStyle = useUISettingKey("unreadStyle");
    const r18 = useIsR18(entry.feedId);
    const feedMenu = useFeedMenuActions();
    const { sourceProps } = useEntrySourceJump(feed, onSelectFeedFromEntry);
    const longPress = useMobileLongPress(
      isMobile,
      onLongPress ? (point) => onLongPress(entry, point) : undefined,
      { allowButtonRoot: true },
    );
    const [thumbError, setThumbError] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [manuallyCollapsed, setManuallyCollapsed] = useState(false);
    const [naturalHeight, setNaturalHeight] = useState(0);
    const [isClipped, setIsClipped] = useState(false);
    const previewRef = useRef<HTMLDivElement | null>(null);

    const isTimelineLayout = notificationLayout === "timeline";
    const isUnread = !entry.read;
    const showIcon = Boolean(feed?.iconPath) && !thumbError;
    const feedName = feed?.title || t("entry.unknown_feed");

    const translation = useTranslationStore((state) =>
      // 与通知视图同一份解析器（条目级 > 订阅级 > 全局），译文优先展示。
      targetLanguage &&
      resolveEntryAutoTranslate({ entry, feed, aiSettings: { autoTranslate } })
        ? state.getTranslation(entry.id, targetLanguage)
        : undefined,
    );
    const displayTitle = translation?.title ?? entry.title;

    const timeMs = entryTimestampByBasis(entry, timeBasis);
    const timeLabel = timeMs > 0 ? formatClockTime(timeMs) : "";

    const previewText = useMemo(() => {
      const source = translation?.content ?? entry.content;
      const raw = source ? stripHtml(source) : "";
      const text = raw.replace(/\s+/g, " ").trim() || (displayTitle ?? "");
      return text.length > NOTIFICATION_PREVIEW_CHARS
        ? `${text.slice(0, NOTIFICATION_PREVIEW_CHARS).trimEnd()}…`
        : text;
    }, [displayTitle, entry.content, translation?.content]);
    const clampLines = timelineCollapseClampLines(collapse);
    // 与通知视图 NotificationCards 同一口径：自然高度超过 300px 阈值才算长贴自动展开。
    const autoExpanded =
      autoExpandLong &&
      naturalHeight > SOCIAL_COLLAPSED_PX + SOCIAL_CLIPPED_SLACK_PX &&
      !manuallyCollapsed;
    const effectiveExpanded = expanded || autoExpanded;

    useEffect(() => {
      const node = previewRef.current;
      if (!node) return;
      const measure = () => {
        if (!effectiveExpanded) {
          const clipped = node.scrollHeight > node.clientHeight + 1;
          setIsClipped((current) => (current === clipped ? current : clipped));
        }
        const height = node.scrollHeight;
        setNaturalHeight((current) => (current === height ? current : height));
      };
      measure();
      const timer = window.setTimeout(measure, 400);
      return () => window.clearTimeout(timer);
    }, [previewText, clampLines, effectiveExpanded, autoExpandLong]);

    const showToggle =
      clampLines !== null &&
      Boolean(previewText) &&
      (isClipped || effectiveExpanded);

    const handleSelect = useCallback(() => {
      if (longPress.consumeClick()) return;
      onSelect(entry.id);
    }, [entry.id, longPress, onSelect]);

    const handleToggleExpand = useCallback(
      (event: React.MouseEvent) => {
        event.stopPropagation();
        if (effectiveExpanded) {
          if (autoExpanded) setManuallyCollapsed(true);
          setExpanded(false);
          return;
        }
        if (autoExpandLong) setManuallyCollapsed(false);
        setExpanded(true);
      },
      [autoExpanded, autoExpandLong, effectiveExpanded],
    );

    const feedMenuFolders = feed
      ? (feedMenu.folders ?? []).filter((folder) => folder.type === feed.type)
      : [];

    const card = (
      <article
        {...longPress.touchHandlers}
        data-entry-card
        data-entry-id={entry.id}
        data-long-press-root
        data-testid="recommend-notification-card"
        data-selected={isSelected ? "true" : undefined}
        data-notification-layout={notificationLayout}
        onClick={handleSelect}
        className={cn(
          "group relative mx-auto w-full cursor-pointer overflow-hidden border transition-[background-color,border-color,box-shadow] duration-200",
          isTimelineLayout ? "rounded-[10px] p-2.5" : "rounded-[14px] p-3",
          isTimelineLayout
            ? isSelected
              ? "border-border/60"
              : "border-transparent hover:bg-item-hover"
            : transparentEntryCards
              ? isSelected
                ? "border-primary/40"
                : "border-transparent bg-transparent hover:bg-item-hover"
              : isSelected
                ? "border-primary/40"
                : isUnread
                  ? "border-border/60 bg-card hover:border-border hover:shadow-nf"
                  : "border-border/40 bg-card/30 hover:border-border hover:bg-card hover:shadow-nf",
          unreadRowClass(isUnread, !!entry.starred, isSelected, unreadStyle),
        )}
      >
        <Ripple hoverOpacity={0} pressedOpacity={0.05} duration={100} />

        <R18Blur active={r18}>
          {/* 来源行：与通知视图一致 —— UnreadIndicator 包图标 + 源名 + 类型标签 +
              反馈 / 质量 / 译文 / 星标 / 静音 / 时刻 */}
          <div className="relative flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <UnreadIndicator unread={isUnread} count={feedUnreadCount}>
              {showIcon ? (
                <img
                  src={apiUrl(`/icons/${feed?.iconPath}`)}
                  alt=""
                  width={18}
                  height={18}
                  loading="lazy"
                  decoding="async"
                  {...sourceProps}
                  className={cn(
                    "size-[18px] shrink-0 rounded-[var(--ui-icon-radius,3px)] object-contain",
                    sourceProps?.className,
                  )}
                  onError={() => setThumbError(true)}
                />
              ) : (
                <span
                  {...sourceProps}
                  className={cn(
                    "flex size-[18px] shrink-0 items-center justify-center",
                    sourceProps?.className,
                  )}
                >
                  <FeedIcon className="size-[18px] text-muted-foreground/50" />
                </span>
              )}
            </UnreadIndicator>
            <span
              {...sourceProps}
              className={cn(
                "min-w-0 truncate font-medium text-foreground/80",
                sourceProps?.className,
              )}
            >
              {feedName}
            </span>
            <ContentTypeBadge type={feed?.type ?? "notification"} />
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <EntryFeedbackButtons
                entry={entry}
                className={entryFeedbackHoverClass}
              />
              <QualityBadges entryId={entry.id} />
              {translation?.content && <MachineTranslatedBadge />}
              {entry.starred && (
                <Star
                  className="size-3.5 shrink-0 text-amber-500"
                  aria-hidden="true"
                  data-entry-starred-badge=""
                />
              )}
              {entry.muted && (
                <EntryRuleBadge kind="muted" filterId={entry.filterId} />
              )}
              {timeLabel && (
                <span
                  data-timeline-time=""
                  className={cn(
                    "whitespace-nowrap tabular-nums text-foreground/80",
                    isUnread && "font-semibold",
                  )}
                >
                  {timeLabel}
                </span>
              )}
            </span>
          </div>

          {entry.reasons && entry.reasons.length > 0 && (
            <div className="mt-1.5">
              <EntryReasonChips reasons={entry.reasons} />
            </div>
          )}

          <h3
            className={cn(
              isTimelineLayout
                ? "line-clamp-2 text-[13.5px] font-semibold leading-5 wrap-anywhere"
                : "line-clamp-2 text-[14.5px] font-semibold leading-[1.45] tracking-[-0.01em] wrap-anywhere",
              entry.reasons && entry.reasons.length > 0
                ? "mt-1.5"
                : isTimelineLayout
                  ? "mt-1"
                  : "mt-2",
              isUnread
                ? "text-foreground"
                : isTimelineLayout
                  ? "text-muted-foreground"
                  : "text-foreground/80",
            )}
          >
            {displayTitle || t("entry.untitled")}
          </h3>
          <EntryBriefLine entryId={entry.id} dimmed={!isUnread} />

          {previewText && (
            <div
              ref={previewRef}
              data-testid="recommend-notification-body"
              data-expanded={effectiveExpanded ? "true" : "false"}
              className="mt-1.5 text-[13px] leading-[1.6] text-foreground/80 wrap-anywhere"
              style={
                clampLines !== null && !effectiveExpanded
                  ? {
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: clampLines,
                      overflow: "hidden",
                    }
                  : undefined
              }
            >
              {previewText}
            </div>
          )}

          {showToggle && previewText && (
            <button
              type="button"
              data-testid="recommend-notification-toggle"
              onClick={handleToggleExpand}
              className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-foreground/80 transition-colors duration-200 hover:text-foreground"
            >
              {effectiveExpanded ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
              {effectiveExpanded ? t("timeline.collapse") : t("timeline.expand")}
            </button>
          )}
        </R18Blur>
      </article>
    );

    if (isMobile) return card;

    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
        <EntryContextMenuContent
          entry={entry}
          feed={feed}
          feedActions={feedMenu}
          feedFolders={feedMenuFolders}
          onMarkAbove={
            onMarkAboveEntry ? () => onMarkAboveEntry(entry.id) : undefined
          }
        />
      </ContextMenu>
    );
  },
);