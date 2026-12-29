import { useEffect, useRef } from "react";
import { CommentRow } from "./CommentItem";
import { CommentReplies } from "./CommentReplies";
import { CommentErrorState } from "./CommentErrorState";
import type { CommentError, CommentItem as CommentItemType } from "./comments.types";

interface CommentListProps {
  entryId: string;
  items: CommentItemType[];
  sort?: string;
  loadingMore: boolean;
  loadMoreError: CommentError | null;
  onLoadMore: () => void;
  onRetryLoadMore: () => void;
}

export function CommentList({
  entryId,
  items,
  sort,
  loadingMore,
  loadMoreError,
  onLoadMore,
  onRetryLoadMore,
}: CommentListProps) {
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      { rootMargin: "120px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [onLoadMore]);

  return (
    <div className="mt-3">
      <ul className="divide-y divide-border/60">
        {items.map((item) => (
          <CommentRow
            key={item.id}
            item={item}
            replies={<CommentReplies entryId={entryId} root={item} sort={sort} />}
          />
        ))}
      </ul>

      <div ref={sentinelRef} aria-hidden="true" className="h-px" />

      {loadingMore && (
        <div aria-hidden="true" className="space-y-2.5 py-3">
          <div className="h-3 w-2/3 rounded-md bg-secondary/60" />
        </div>
      )}
      {loadMoreError && (
        <CommentErrorState compact error={loadMoreError} onRetry={onRetryLoadMore} />
      )}
    </div>
  );
}
