import { memo, useCallback, useMemo, useState } from "react";
import { NotificationCards } from "@/components/entry-list/NotificationCards";
import type {
  TimelineCollapse,
  TimelineTimeBasis,
} from "@/lib/timeline-model";
import type { Entry, Feed } from "@/types/api";

interface RecommendedNotificationCardProps {
  entry: Entry;
  feed?: Feed;
  /** 继承通知视图「长内容自动展开」：与通知卡片同一口径，自然高度超过阈值才展开。 */
  autoExpandLong?: boolean;
  /** 继承通知视图的自动翻译配置，译文优先展示，与通知卡片一致。 */
  autoTranslate?: boolean;
  targetLanguage?: string;
  /** 继承通知视图的未读计数（显示在 UnreadIndicator 上）。 */
  feedUnreadCount?: number;
  /** 继承通知视图的时间基准（发布时间 / 抓取时间）。 */
  timeBasis?: TimelineTimeBasis;
  /** 继承通知视图的折叠行数（2 行 / 更少 / 全部），与通知原生卡片一致。 */
  collapse?: TimelineCollapse;
  /** 通知新样式开关（跟随通知视图顶栏按钮） */
  modernStyle?: boolean;
  onSelectFeedFromEntry?: (feedId: string) => void;
  isMobile?: boolean;
  onMarkAboveEntry?: (entryId: string) => void;
  onLongPress?: (entry: Entry, point: { x: number; y: number }) => void;
}

/**
 * 推荐流里的通知条目：薄封装，直接复用通知视图原生 `NotificationCards` 的 embedded 模式 ——
 * 来源行 / 标题 / 正文预览 / 内嵌完整正文 reader（380 可拖）/ 收起 / 展开全文 /
 * 长贴自动展开 / 已读 / 右键菜单 / 来源跳转全部走同一套实现。
 *
 * 展开态由本组件本地 `selectedEntryId` 承担：原地展开，不回传 App 的 `selectEntry`，
 * 也不打开推荐详情栏（`recommended-detail-pane`）。
 */
export const RecommendedNotificationCard = memo(
  function RecommendedNotificationCard({
    entry,
    feed,
    autoExpandLong = false,
    autoTranslate = false,
    targetLanguage = "zh-CN",
    feedUnreadCount,
    timeBasis = "published",
    collapse = "2",
    modernStyle = false,
    onSelectFeedFromEntry,
    isMobile = false,
    onMarkAboveEntry,
    onLongPress,
  }: RecommendedNotificationCardProps) {
    const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

    /** 本地选中态：再点同一条收起；不在推荐流里回传 App 选择。 */
    const handleSelect = useCallback((entryId: string) => {
      setSelectedEntryId((current) => (current === entryId ? null : entryId));
    }, []);

    const handleCloseEntry = useCallback(() => setSelectedEntryId(null), []);

    const feeds = useMemo(
      () => (feed ? new Map<string, Feed>([[feed.id, feed]]) : new Map()),
      [feed],
    );

    const unreadCounts = useMemo(
      () =>
        feedUnreadCount != null ? { [entry.feedId]: feedUnreadCount } : undefined,
      [entry.feedId, feedUnreadCount],
    );

    // 单条 entries 保持稳定引用：否则父级每次重渲染都让 NotificationCards 误判「换了一批条目」，
    // 把长贴自然高度清空，自动展开在下一帧就失效。
    const entries = useMemo(() => [entry], [entry]);

    return (
      <NotificationCards
        entries={entries}
        feeds={feeds}
        unreadCounts={unreadCounts}
        selectedEntryId={selectedEntryId}
        onSelectEntry={handleSelect}
        onMarkAboveEntry={onMarkAboveEntry}
        onCloseEntry={handleCloseEntry}
        // 内嵌单条不分桶，展示时间在 NotificationCards 的 embedded 分支按精确时间计算；
        // 这里给 minute 粒度只为避免把条目归到整点桶。
        granularity="minute"
        collapse={collapse}
        autoExpandLong={autoExpandLong}
        timeBasis={timeBasis}
        autoTranslate={autoTranslate}
        targetLanguage={targetLanguage}
        onSelectFeedFromEntry={onSelectFeedFromEntry}
        embedded
        showContentTypeBadge
        showReasonChips
        modernStyle={modernStyle}
        readDecisionView="recommended"
        isMobile={isMobile}
        onLongPress={onLongPress}
      />
    );
  },
);
