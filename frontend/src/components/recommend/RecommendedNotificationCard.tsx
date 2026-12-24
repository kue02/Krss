import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiUrl } from "@/lib/server-url";
import { stripHtml } from "@/lib/html-utils";
import { formatRelativeTime } from "@/lib/date-utils";
import { FeedIcon } from "@/components/ui/feed-icon";
import { R18Blur } from "@/components/r18/R18Blur";
import { useIsR18 } from "@/hooks/useIsR18";
import { EntryBriefLine } from "@/components/entry-list/EntryBriefLine";
import {
  EntryFeedbackButtons,
  entryFeedbackHoverClass,
} from "@/components/entry-list/EntryFeedbackButtons";
import { EntryReasonChips } from "@/components/entry-list/EntryReasonChips";
import { ContentTypeBadge } from "@/components/ui/content-type-badge";
import { useUISettingKey } from "@/hooks/useUISettings";
import { useEntrySourceJump } from "@/components/entry-list/entry-source-jump";
import { EntryContextMenuContent } from "@/components/entry-list/EntryListItem";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFeedMenuActions } from "@/hooks/useFeedMenuActions";
import { useMobileLongPress } from "@/hooks/useMobileLongPress";
import type { Entry, Feed } from "@/types/api";

const NOTIFICATION_PREVIEW_CHARS = 200;
const CLAMP_LINES = 3;

interface RecommendedNotificationCardProps {
  entry: Entry;
  feed?: Feed;
  isSelected?: boolean;
  /** 继承通知视图「长内容自动展开」：开 = 正文预览不折叠；关 = 默认 3 行，可就地展开。 */
  autoExpandLong?: boolean;
  onSelect: (entryId: string) => void;
  onSelectFeedFromEntry?: (feedId: string) => void;
  isMobile?: boolean;
  onMarkAboveEntry?: (entryId: string) => void;
  onLongPress?: (entry: Entry, point: { x: number; y: number }) => void;
}

/** 推荐流里的通知条目：沿用通知视图的紧凑卡片语言（来源行 / 标题 / 一句话摘要 / 正文预览），
 *  作为单条卡片混进推荐流；正文展开跟随通知视图的「长内容自动展开」开关。 */
export const RecommendedNotificationCard = memo(
  function RecommendedNotificationCard({
    entry,
    feed,
    isSelected = false,
    autoExpandLong = false,
    onSelect,
    onSelectFeedFromEntry,
    isMobile = false,
    onMarkAboveEntry,
    onLongPress,
  }: RecommendedNotificationCardProps) {
    const { t } = useTranslation();
    const transparentEntryCards = useUISettingKey("transparentEntryCards");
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

    const showIcon = Boolean(feed?.iconPath) && !thumbError;
    const feedName = feed?.title || t("entry.unknown_feed");
    const publishedAt = entry.publishedAt
      ? formatRelativeTime(entry.publishedAt, t)
      : "";
    const previewText = useMemo(() => {
      const text = stripHtml(entry.content ?? entry.readableContent ?? "")
        .replace(/\s+/g, " ")
        .trim();
      return text.length > NOTIFICATION_PREVIEW_CHARS
        ? `${text.slice(0, NOTIFICATION_PREVIEW_CHARS).trimEnd()}…`
        : text;
    }, [entry.content, entry.readableContent]);
    const isLongBody =
      previewText.length >= 90 ||
      stripHtml(entry.content ?? entry.readableContent ?? "").length >
        NOTIFICATION_PREVIEW_CHARS;
    // autoExpandLong 是通知视图的长内容自动展开：开了就不钳制；用户仍可手动收起单条。
    const [manuallyCollapsed, setManuallyCollapsed] = useState(false);
    const effectiveExpanded = autoExpandLong ? !manuallyCollapsed : expanded;
    // 短正文不需要「收起 / 展开全文」（autoExpandLong 只是长内容不默认折叠，不能给短句凭空加按钮）。
    const showToggle = isLongBody;

    const handleSelect = useCallback(() => {
      if (longPress.consumeClick()) return;
      onSelect(entry.id);
    }, [entry.id, longPress, onSelect]);

    const handleToggleExpand = useCallback(
      (event: React.MouseEvent) => {
        event.stopPropagation();
        if (autoExpandLong) {
          setManuallyCollapsed((value) => !value);
          if (expanded) setExpanded(false);
          return;
        }
        setExpanded((value) => !value);
      },
      [autoExpandLong, expanded],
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
        onClick={handleSelect}
        className={cn(
          "group relative mx-auto w-full cursor-pointer overflow-hidden rounded-2xl border p-3.5 transition-[background-color,border-color,box-shadow] duration-200",
          transparentEntryCards
            ? isSelected
              ? "border-primary/40 bg-card shadow-nf"
              : "border-transparent bg-transparent hover:bg-item-hover"
            : isSelected
              ? "border-primary/40 bg-card shadow-sm shadow-nf"
              : "border-border/50 bg-card shadow-sm hover:border-border hover:shadow-md",
        )}
      >
        <R18Blur active={r18}>
          {/* 来源行：图标 + 源名 + 时间 + 质量/反馈 */}
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full bg-orange-500",
                entry.read && "hidden",
              )}
              aria-hidden="true"
            />
            <ContentTypeBadge type={feed?.type ?? "notification"} />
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
            <span
              {...sourceProps}
              className={cn(
                "min-w-0 truncate font-medium text-foreground/80",
                sourceProps?.className,
              )}
            >
              {feedName}
            </span>
            {publishedAt && (
              <>
                <span aria-hidden="true" className="shrink-0">
                  ·
                </span>
                <span className="shrink-0 tabular-nums">{publishedAt}</span>
              </>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <EntryFeedbackButtons
                entry={entry}
                className={entryFeedbackHoverClass}
              />
              {entry.starred && (
                <Star
                  className="size-3.5 shrink-0 text-amber-500"
                  aria-hidden="true"
                />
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
              "mt-1.5 line-clamp-2 text-[14.5px] font-semibold leading-[1.45] tracking-[-0.01em] wrap-anywhere",
              entry.read ? "text-foreground/80" : "text-foreground",
            )}
          >
            {entry.title || t("entry.untitled")}
          </h3>
          <EntryBriefLine entryId={entry.id} dimmed={entry.read} />

          {previewText && (
            <div
              data-testid="recommend-notification-body"
              data-expanded={effectiveExpanded ? "true" : "false"}
              className="mt-1.5 text-[13px] leading-[1.6] text-foreground/80 wrap-anywhere"
              style={
                effectiveExpanded
                  ? undefined
                  : {
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: CLAMP_LINES,
                      overflow: "hidden",
                    }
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