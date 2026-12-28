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
 * 桌面（≥ sm）顺序固定：
 *   订阅名 →（星标 / 静音徽章）→ 视图标签（文章 / 社媒 / 视频 / 播客 / 通知 / 图片，图标 + 文字）
 *   → 画像 / 推荐理由 chips → 感兴趣 / 不感兴趣（紧凑档，置于时间前）→ 时间（贴右）。
 *
 * 移动（< sm）：
 *   - 视图标签只显示图标（不显示「文章」「社交媒体」等文字，aria-label / title 补文字），
 *     位置不变：仍在订阅名（+ 星标 / 静音）之后、画像 / 理由 chips 之前；
 *   - 只有 感兴趣 / 不感兴趣（👍👎）挪到时间那一侧：`[👍👎][时间]` 紧挨着贴右，时间仍最右；
 *   - 左侧组（订阅名 + 星标 / 静音 + 视图标签图标 + 画像 / 理由 chips）放不下时在左侧区域内折行。
 *
 * 实现：外框是一个 flex；左侧 `[data-entry-source-main]`（订阅名 / 星标 / 静音 / 视图标签 / 理由 chips）
 * 与右侧 `[data-entry-source-meta]`（感兴趣 / 不感兴趣 / 时间）两个分组。右侧分组在 ≥ sm 用 `sm:contents`
 * 打散回外框（子项按 `sm:order-*` 还原成桌面顺序），移动端它保持为一个真实容器、`ml-auto` 贴右。
 * 订阅名用 `min-w-0 shrink`（不设 flex-1）：短名时与后面内容贴在一起，长名时先压缩自己走跑马灯，不把整行撑破。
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
        // 有外露部分。文字溢出由 MarqueeText 自己兜，理由 chips 在左组内折行。
        "flex min-h-5 min-w-0 items-start gap-x-1.5 text-[11.5px] sm:flex-wrap sm:items-center sm:gap-y-1 sm:text-xs",
        isUnread ? "text-muted-foreground" : "text-muted-foreground/70",
      )}
    >
      {/* 左侧组：订阅名 + 星标 / 静音 + 视图标签（移动端仅图标）+ 画像 / 推荐理由 chips。
          移动端：在左侧区域内折行；桌面端（sm:contents）打散回外框，按 sm:order-* 排进桌面顺序。 */}
      <div
        data-entry-source-main=""
        className="flex min-h-5 min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 sm:contents"
      >
        <MarqueeText
          text={displayFeedName}
          {...sourceProps}
          className={cn(
            "min-w-0 max-w-full shrink font-bold sm:order-1",
            sourceProps?.className,
          )}
        />
        {entry.starred && (
          <Star
            className="size-3.5 shrink-0 text-amber-500 sm:order-1"
            aria-hidden="true"
            data-entry-starred-badge=""
          />
        )}
        {entry.muted && (
          <EntryRuleBadge
            kind="muted"
            filterId={entry.filterId}
            className="sm:order-1"
          />
        )}
        {showContentTypeBadge && (
          /* 移动端只留图标（aria-label / title 补文字），桌面端仍是图标 + 文字；位置在订阅名之后、chips 之前 */
          <ContentTypeBadge
            type={feed?.type ?? "article"}
            iconOnlyOnMobile
            className="sm:order-2"
          />
        )}
        {hasReasonChips && (
          <EntryReasonChips
            reasons={entry.reasons}
            className="min-w-0 max-w-full sm:order-3"
          />
        )}
      </div>
      {/* 右侧组：感兴趣 / 不感兴趣 + 时间（移动端只有这两项，紧挨着贴右、时间最右）；
          桌面端（sm:contents）打散：反馈排回标签 / chips 之后、时间贴右。 */}
      <div
        data-entry-source-meta=""
        className="ml-auto flex min-h-5 shrink-0 items-center gap-x-1.5 sm:contents"
      >
        <EntryFeedbackButtons
          entry={entry}
          size="sm"
          className={cn(entryFeedbackHoverClass, "sm:order-4")}
        />
        {timeLabel && (
          <span
            {...(timeDataAttr === "data-timeline-time"
              ? { "data-timeline-time": "" }
              : { "data-entry-time": "" })}
            className="flex min-h-5 shrink-0 items-center whitespace-nowrap pl-1 tabular-nums sm:order-5 sm:ml-auto"
          >
            {timeLabel}
          </span>
        )}
      </div>
    </div>
  );
}
