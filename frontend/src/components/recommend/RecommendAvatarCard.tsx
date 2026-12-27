import { forwardRef, memo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Star } from "lucide-react";
import { Ripple } from "m3-ripple";
import { cn } from "@/lib/utils";
import { apiUrl } from "@/lib/server-url";
import { FeedIcon } from "@/components/ui/feed-icon";
import { MarqueeText } from "@/components/ui/marquee-text";
import { EntryRuleBadge } from "@/components/entry-list/EntryRuleBadge";
import { useEntrySourceJump } from "@/components/entry-list/entry-source-jump";
import {
  UnreadIndicator,
  unreadRowClass,
} from "@/components/entry-list/unread-indicator";
import { useUISettingKey } from "@/hooks/useUISettings";
import type { Entry, Feed } from "@/types/api";

/**
 * 推荐视图混排流里「视频 / 播客 / 通知 / 图片」四类卡片共用的头像左列外壳。
 *
 * 与推荐流里已经改好的文章卡（`EntryListItem` 的 `avatarAside`）同构：
 *   - 左列 `[data-entry-avatar-col]`：20px 订阅图标 + 未读标记（`UnreadIndicator`，角标 / 圆点 / 变淡跟随设置）；
 *   - 右列 `[data-entry-content-col]`：顶行 `[data-entry-source-row]` = 订阅名（左，可点跳订阅）… 时间（右贴右）
 *     + 星标 + 静音徽章；其余内容（`children`）全部排在头像右侧，头像正下方不留任何内容；
 *   - 外壳类与文章卡一致：移动端纸面行（整宽 + 底部分隔线），桌面圆角卡片（透明悬浮样式）；
 *   - 选中 / 悬停 / 已读变淡（`unreadRowClass`）沿用文章卡同一套。
 *
 * 只服务推荐视图；原生视频 / 播客 / 通知 / 图片视图的卡片不经过这个外壳。
 */
export const RECOMMEND_AVATAR_ICON_SIZE = 20;

export type RecommendAvatarTimeAttr = "data-entry-time" | "data-timeline-time";

/** 根节点可透传的属性：各卡片保留自己原有的测试 id / data-* / 事件，不另造一套。 */
export interface RecommendAvatarCardRootProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "className" | "children"> {
  className?: string;
  "data-testid"?: string;
  "data-entry-card"?: "";
  "data-layout"?: "grid" | "list";
  "data-pull-row"?: "";
  "data-long-press-root"?: "";
  "data-timeline-card"?: "major" | "minor";
  "data-notification-style"?: "modern";
  "data-body-on-hover"?: "true";
  "data-selected"?: "true";
  "data-stack-count"?: number;
}

/**
 * 其余 HTML 属性（`onContextMenu` / `style` / Radix `Slot` 注入的 `data-state` 等）直接透传到根节点，
 * 这样外层 `ContextMenuTrigger asChild` 可以把右键菜单事件挂到这张卡上。
 */
export interface RecommendAvatarCardProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "className"> {
  className?: string;
  entry: Entry;
  feed?: Feed;
  feedUnreadCount?: number;
  isUnread: boolean;
  isSelected?: boolean;
  /** 是否可悬浮（展开态的通知卡片传 false，保持中性外框、不显悬浮底色） */
  hoverable?: boolean;
  /** 主色描边（如正在播放的播客单集） */
  highlighted?: boolean;
  onSelectFeedFromEntry?: (feedId: string) => void;
  /** 顶行右端的时间文案（已格式化，如「1 天前」「12月26日 05:12」）；空则不渲染 */
  timeLabel?: string | null;
  /** 时间节点的 data 属性：普通条目用 `data-entry-time`，通知保留 `data-timeline-time` */
  timeDataAttr?: RecommendAvatarTimeAttr;
  rootProps?: RecommendAvatarCardRootProps;
  children: ReactNode;
}

export const RecommendAvatarCard = memo(
  forwardRef<HTMLDivElement, RecommendAvatarCardProps>(
    function RecommendAvatarCard(
      {
        entry,
        feed,
        feedUnreadCount,
        isUnread,
        isSelected = false,
        hoverable = true,
        highlighted = false,
        onSelectFeedFromEntry,
        timeLabel,
        timeDataAttr = "data-entry-time",
        rootProps,
        children,
        ...rest
      },
      ref,
    ) {
  const { t } = useTranslation();
  const unreadStyle = useUISettingKey("unreadStyle");
  const [iconError, setIconError] = useState(false);
  const { sourceProps } = useEntrySourceJump(feed, onSelectFeedFromEntry);
  const iconPath = feed?.iconPath;
  const showIcon = Boolean(iconPath) && !iconError;
  const displayFeedName = feed?.title || t("entry.unknown_feed");
  const { className: rootClassName, ...rootRest } = rootProps ?? {};

  // 与 EntryListItem（avatarAside 文章卡）同一套外壳状态类：选中 / 悬停 / 中性（不可悬停）
  const stateClass = !hoverable
    ? "border-transparent bg-transparent shadow-none"
    : isSelected
      ? "bg-item-hover/60 sm:border-border/60 sm:bg-transparent"
      : highlighted
        ? "border-primary/35 bg-transparent sm:border-primary/35"
        : "bg-transparent hover:bg-item-hover/50 sm:border-transparent sm:hover:bg-item-hover";

  return (
    <div
      ref={ref}
      {...rest}
      {...rootRest}
      data-entry-id={entry.id}
      className={cn(
        "group relative flex cursor-pointer flex-row items-start overflow-hidden [contain:layout]",
        "border-0 border-b border-border/45 px-4 py-3.5",
        "sm:mx-2 sm:mb-1.5 sm:rounded-[10px] sm:border sm:p-2",
        "transition-[background-color,border-color,box-shadow,opacity] duration-200",
        stateClass,
        unreadRowClass(isUnread, !!entry.starred, isSelected, unreadStyle),
        rootClassName,
      )}
    >
      <Ripple hoverOpacity={0} pressedOpacity={0.05} duration={100} />

      {/* 左列：20px 订阅图标（未读标记压在其上；点图标跳订阅） */}
      <div data-entry-avatar-col="" className="shrink-0">
        <UnreadIndicator unread={isUnread} count={feedUnreadCount}>
          {showIcon ? (
            <img
              src={apiUrl(`/icons/${iconPath}`)}
              alt=""
              width={RECOMMEND_AVATAR_ICON_SIZE}
              height={RECOMMEND_AVATAR_ICON_SIZE}
              loading="lazy"
              decoding="async"
              {...sourceProps}
              className={cn(
                "size-5 shrink-0 rounded-[var(--ui-icon-radius,3px)] object-contain",
                sourceProps?.className,
              )}
              onError={() => setIconError(true)}
            />
          ) : (
            <span
              {...sourceProps}
              className={cn(
                "flex size-5 shrink-0 items-center justify-center",
                sourceProps?.className,
              )}
            >
              <FeedIcon className="size-5 text-muted-foreground/50" />
            </span>
          )}
        </UnreadIndicator>
      </div>

      {/* 右列：顶行（订阅名 … 时间）+ 各类型内容 */}
      <div data-entry-content-col="" className="ml-2 min-w-0 flex-1">
        <div
          data-entry-source-row=""
          className={cn(
            // 行高 20px = 图标高，与左列头像同中心（同文章卡 avatarAside）；
            // 不加 overflow-hidden：未读角标要压在图标左上角、有外露部分。
            "flex min-h-5 min-w-0 items-center gap-1.5 text-[11.5px] sm:text-xs",
            isUnread ? "text-muted-foreground" : "text-muted-foreground/70",
          )}
        >
          <MarqueeText
            text={displayFeedName}
            {...sourceProps}
            className={cn("min-w-0 flex-1 font-bold", sourceProps?.className)}
          />
          {entry.starred && (
            <Star
              className="size-3.5 shrink-0 text-amber-500"
              aria-hidden="true"
              data-entry-starred-badge=""
            />
          )}
          {timeLabel && (
            <span
              {...(timeDataAttr === "data-timeline-time"
                ? { "data-timeline-time": "" }
                : { "data-entry-time": "" })}
              className="ml-auto shrink-0 whitespace-nowrap pl-2 tabular-nums"
            >
              {timeLabel}
            </span>
          )}
          {entry.muted && <EntryRuleBadge kind="muted" filterId={entry.filterId} />}
        </div>
        {children}
      </div>
    </div>
  );
    },
  ),
);
