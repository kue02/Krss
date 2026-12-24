import { lazy, Suspense, useMemo } from "react";
import { useEntry } from "@/hooks/useEntries";
import { useFeeds } from "@/hooks/useFeeds";
import { VideoDetail } from "@/components/video";
import { PodcastDetail } from "@/components/podcast";
import { recommendEntryKind } from "./RecommendEntryCard";

const LazyEntryContent = lazy(async () => {
  const mod = await import("@/components/entry-content/EntryContent");
  return { default: mod.EntryContent };
});

interface RecommendedDetailProps {
  entryId: string;
  onBack: () => void;
  isMobile?: boolean;
  onSelectFeedFromEntry?: (feedId: string) => void;
  tocSide?: "left" | "right";
  tocDefaultExpanded?: boolean;
  tocOffsetY?: number;
  tocPinned?: boolean;
  onTocChange?: (next: {
    side?: "left" | "right";
    offsetY?: number;
    pinned?: boolean;
  }) => void;
}

function RecommendedDetailFallback() {
  return (
    <div className="relative flex h-full flex-col animate-pulse">
      <div className="h-12" />
      <div className="mx-auto w-full max-w-[720px] space-y-4 px-6 pt-12">
        <div className="h-9 w-2/3 rounded bg-secondary" />
        <div className="h-4 w-40 rounded bg-secondary" />
        <div className="h-4 w-full rounded bg-secondary" />
        <div className="h-4 w-5/6 rounded bg-secondary" />
        <div className="h-4 w-full rounded bg-secondary" />
      </div>
    </div>
  );
}

/**
 * 推荐视图点击条目后的详情：按被点条目所属订阅类型，复用该类型视图的详情样式——
 * 视频 → VideoDetail；播客 → PodcastDetail；文章 / 社媒 / 通知 / 图片 → EntryContent
 * （contentType 传条目自身类型，页头、排版与已读判定都按该视图口径）。
 */
export function RecommendedDetail({
  entryId,
  onBack,
  isMobile = false,
  onSelectFeedFromEntry,
  tocSide,
  tocDefaultExpanded,
  tocOffsetY,
  tocPinned,
  onTocChange,
}: RecommendedDetailProps) {
  const { data: entry, isError } = useEntry(entryId);
  const { data: feeds = [] } = useFeeds();
  const feed = useMemo(
    () => (entry ? feeds.find((item) => item.id === entry.feedId) : undefined),
    [entry, feeds],
  );

  if (!entry) {
    if (isError) {
      return (
        <Suspense fallback={<RecommendedDetailFallback />}>
          <LazyEntryContent
            entryId={entryId}
            contentType="article"
            isMobile={isMobile}
            onBack={onBack}
            tocSide={tocSide}
            tocDefaultExpanded={tocDefaultExpanded}
            tocOffsetY={tocOffsetY}
            tocPinned={tocPinned}
            onTocChange={onTocChange}
          />
        </Suspense>
      );
    }
    return <RecommendedDetailFallback />;
  }

  const kind = recommendEntryKind(feed);
  if (kind === "video") {
    return <VideoDetail entryId={entryId} onBack={onBack} isMobile={isMobile} />;
  }
  if (kind === "podcast") {
    return (
      <PodcastDetail
        entryId={entryId}
        onBack={onBack}
        isMobile={isMobile}
        onSelectFeedFromEntry={onSelectFeedFromEntry}
      />
    );
  }

  return (
    <Suspense fallback={<RecommendedDetailFallback />}>
      <LazyEntryContent
        key={kind}
        entryId={entryId}
        contentType={kind}
        isMobile={isMobile}
        onBack={onBack}
        tocSide={tocSide}
        tocDefaultExpanded={tocDefaultExpanded}
        tocOffsetY={tocOffsetY}
        tocPinned={tocPinned}
        onTocChange={onTocChange}
      />
    </Suspense>
  );
}
