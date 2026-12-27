import { useTranslation } from "react-i18next";
import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { MarqueeText } from "@/components/ui/marquee-text";
import { ContentTypeBadge } from "@/components/ui/content-type-badge";
import { EntryRuleBadge } from "@/components/entry-list/EntryRuleBadge";
import { useEntrySourceJump } from "@/components/entry-list/entry-source-jump";
import { EntryReasonChips } from "@/components/entry-list/EntryReasonChips";
import {
  EntryFeedbackButtons,
  entryFeedbackHoverClass,
} from "@/components/entry-list/EntryFeedbackButtons";
import type { Entry, Feed } from "@/types/api";

/**
 * 推荐视图混排流里六类卡片（文章 / 社媒 / 视频 / 播客 / 通知 / 图片）共用的统一顶行。
 *
 * 顺序固定：订阅名 → 星标 / 静音徽章 → 视图标签（文章 / 社媒 / 视频 / 播客 / 通知 / 图片）
 * → 画像 / 推荐理由 chips → 感兴趣 / 不感兴趣（紧凑档，置于时间前）→ 时间（贴右）。
 *
 * 换行约定：
 *   - 左侧「订阅名 + 标签 / 理由 / 反馈」是一组可换行的 flex 容器（flex-1 min-w-0），
 *     窄屏或理由很长时组内自动折行，绝不横向溢出；
 *   - 时间单独一列 `shrink-0 ml-auto` 永远贴右，折行时仍留在顶行右上角，不会被挤走；
 *   - 订阅名用 `min-w-0 shrink`（不设 flex-1）：短名时紧跟其后的标签 / 理由贴在一起，
 *     长名时先压缩自己走跑马灯，不把整行撑破。
 *
 * 只服务推荐视图；原生各视图的来源行仍是各自原有实现，不经过这里。
 */
interface RecommendSourceRowProps {
  entry: Entry;
  feed?: Feed;
  isUnread: boolean;
  /** 顶行右端的时间文案（已格式化）；空则不渲染 */
  timeLabel?: string | null;
  /** 时间节点的 data 属性：普通条目用 `data-entry-time`，通知保留 `data-timeline-time` */
  timeDataAttr?: "data-entry-time" | "data-timeline-time";
  /** 是否显示视图标签（文章 / 社媒 / 视频 / 播客 / 通知 / 图片） */
  showContentTypeBadge?: boolean;
  /** 是否显示画像 / 推荐理由 chips（随条目 `reasons` 下发；没有理由时不渲染） */
  showReasonChips?: boolean;
  onSelectFeedFromEntry?: (feedId: string) => void;
}

export function RecommendSourceRow({
  entry,
  feed,
  isUnread,
  timeLabel,
  timeDataAttr = "data-entry-time",
  showContentTypeBadge = true,
  showReasonChips = true,
  onSelectFeedFromEntry,
}: RecommendSourceRowProps) {
  const { t } = useTranslation();
  const { sourceProps } = useEntrySourceJump(feed, onSelectFeedFromEntry);
  const displayFeedName = feed?.title || t("entry.unknown_feed");
  const hasReasonChips =
    showReasonChips && Boolean(entry.reasons && entry.reasons.length > 0);

  return (
    <div
      data-entry-source-row=""
      className={cn(
        // ⚠️ 这一行不要加 overflow-hidden：未读角标（UnreadIndicator）要压在左侧 20px 图标左上角、
        // 有外露部分。文字溢出由 MarqueeText 自己兜，理由 chips 在组内折行。
        "flex min-h-5 min-w-0 items-start gap-x-1.5 text-[11.5px] sm:text-xs",
        isUnread ? "text-muted-foreground" : "text-muted-foreground/70",
      )}
    >
      {/* 左组：订阅名 + 标签 / 理由 / 反馈（可换行） */}
      <div
        data-entry-source-main=""
        className="flex min-h-5 min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1"
      >
        <MarqueeText
          text={displayFeedName}
          {...sourceProps}
          className={cn(
            "min-w-0 max-w-full shrink font-bold",
            sourceProps?.className,
          )}
        />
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
        {showContentTypeBadge && (
          <ContentTypeBadge type={feed?.type ?? "article"} />
        )}
        {hasReasonChips && (
          <EntryReasonChips
            reasons={entry.reasons}
            className="min-w-0 max-w-full"
          />
        )}
        <EntryFeedbackButtons
          entry={entry}
          size="sm"
          className={cn(entryFeedbackHoverClass)}
        />
      </div>
      {timeLabel && (
        <span
          {...(timeDataAttr === "data-timeline-time"
            ? { "data-timeline-time": "" }
            : { "data-entry-time": "" })}
          className="ml-auto flex min-h-5 shrink-0 items-center whitespace-nowrap pl-1 tabular-nums"
        >
          {timeLabel}
        </span>
      )}
    </div>
  );
}
