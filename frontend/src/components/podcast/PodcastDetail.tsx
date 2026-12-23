import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, ChevronLeft, Download, ListChecks, ListPlus } from "lucide-react";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { apiUrl } from "@/lib/server-url";
import { downloadPodcastEpisode } from "@/lib/podcast-download";
import { useAuthedImageUrl } from "@/lib/use-authed-image";
import { getProxiedImageUrl } from "@/lib/image-proxy";
import { stripHtml } from "@/lib/html-utils";
import { useEntry, useMarkAsRead, useMarkAsStarred } from "@/hooks/useEntries";
import { useFeeds } from "@/hooks/useFeeds";
import { useEntryMeta } from "@/hooks/useEntryMeta";
import { EntryContentHeader } from "@/components/entry-content/EntryContentHeader";
import { FeedIcon } from "@/components/ui/feed-icon";
import { HeadphonesIcon } from "@/components/ui/icons";
import { formatDuration } from "@/components/video/video-duration";
import { showToast } from "@/stores/toast-store";
import { usePodcastPlayerStore } from "@/stores/podcast-player-store";
import { PodcastPlayerPanel } from "./PodcastPlayerPanel";
import { PodcastTranscriptPanel } from "./PodcastTranscriptPanel";
import type { Feed } from "@/types/api";

interface PodcastDetailProps {
  entryId: string;
  onBack: () => void;
  isMobile?: boolean;
  onSelectFeedFromEntry?: (feedId: string) => void;
}

/**
 * 播客单集播放页（issue #13）：封面 + 标题/节目信息 + 播放器面板 + 本期简介。
 * 与视频详情页同构（独立详情层，由 App 在选中条目时盖在列表上）。
 */
export function PodcastDetail({
  entryId,
  onBack,
  isMobile = false,
  onSelectFeedFromEntry,
}: PodcastDetailProps) {
  const { t } = useTranslation();
  const { data: entry, isLoading } = useEntry(entryId);
  const { data: feeds = [] } = useFeeds();
  const feed = useMemo<Feed | undefined>(
    () => feeds.find((item) => item.id === entry?.feedId),
    [feeds, entry?.feedId],
  );
  const { mutate: markAsRead } = useMarkAsRead();
  const { mutate: markAsStarred } = useMarkAsStarred();
  const toggleQueue = usePodcastPlayerStore((s) => s.toggleQueue);
  const inQueue = usePodcastPlayerStore((s) =>
    entry ? s.queue.some((item) => item.entryId === entry.id) : false,
  );
  const { publishedLong } = useEntryMeta(entry);
  const [iconError, setIconError] = useState(false);
  const [coverError, setCoverError] = useState(false);

  useEffect(() => {
    setIconError(false);
    setCoverError(false);
  }, [entryId]);

  // 打开这一集即标已读（与视频详情同一口径）
  const autoReadRef = useRef<string | null>(null);
  useEffect(() => {
    if (!entry) return;
    if (entry.read) return;
    if (autoReadRef.current === entry.id) return;
    autoReadRef.current = entry.id;
    markAsRead({ id: entry.id, read: true, skipInvalidate: true });
  }, [entry, markAsRead]);

  const coverSource = entry?.thumbnailUrl
    ? getProxiedImageUrl(entry.thumbnailUrl, entry.url ?? undefined)
    : undefined;
  const authedCover = useAuthedImageUrl(coverSource);

  const description = useMemo(() => {
    const raw = entry?.content ?? "";
    const text = stripHtml(raw).trim();
    return text;
  }, [entry?.content]);

  const title = entry?.title?.trim() || feed?.title || t("podcast.title");
  const durationLabel = formatDuration(entry?.durationSeconds);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="podcast-detail"
    >
      {entry ? (
        <EntryContentHeader
          entry={entry}
          displayTitle={title}
          isAtTop={false}
          isReadableActive={false}
          isLoading={false}
          error={null}
          onToggleStarred={() =>
            markAsStarred({ id: entry.id, starred: !entry.starred })
          }
          onToggleRead={() =>
            markAsRead({ id: entry.id, read: !entry.read })
          }
          isMobile={isMobile}
          onBack={onBack}
          sticky
          stickyTopClassName="top-0"
          backgroundBlur
          hideReadingSettings
        />
      ) : (
        <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border/45 px-2">
          <button
            type="button"
            onClick={onBack}
            aria-label={t("video.back")}
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <ChevronLeft className="size-5" />
          </button>
          <span className="truncate text-sm font-semibold text-foreground">
            {t("podcast.title")}
          </span>
        </header>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "mx-auto w-full max-w-3xl px-4 pb-5 pt-4 sm:px-8 sm:pb-8 sm:pt-6",
            isMobile && "pb-24",
          )}
        >
          {isLoading && !entry ? (
            <div className="flex justify-center py-16">
              <div className="size-6 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-muted-foreground/60" />
            </div>
          ) : !entry ? (
            <div className="flex min-h-[40vh] flex-col items-center justify-center gap-2 text-sm text-muted-foreground opacity-70">
              <HeadphonesIcon className="size-10" />
              <span>{t("podcast.select_episode")}</span>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
                {/* 封面 */}
                <div className="mx-auto size-40 shrink-0 overflow-hidden rounded-2xl bg-secondary shadow-sm ring-1 ring-black/5 sm:mx-0 sm:size-52">
                  {authedCover && !coverError ? (
                    <img
                      src={authedCover}
                      alt=""
                      className="size-full object-cover"
                      onError={() => setCoverError(true)}
                    />
                  ) : feed?.iconPath && !iconError ? (
                    <img
                      src={apiUrl(`/icons/${feed.iconPath}`)}
                      alt=""
                      className="size-full object-cover"
                      onError={() => setIconError(true)}
                    />
                  ) : (
                    <span className="flex size-full items-center justify-center text-muted-foreground/40">
                      <HeadphonesIcon className="size-16" />
                    </span>
                  )}
                </div>

                {/* 标题与节目信息 */}
                <div className="min-w-0 flex-1">
                  <h1 className="break-words text-[19px] font-semibold leading-snug tracking-[-0.01em] text-foreground sm:text-2xl">
                    {title}
                  </h1>

                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-muted-foreground">
                    {feed &&
                      (onSelectFeedFromEntry ? (
                        <button
                          type="button"
                          onClick={() => onSelectFeedFromEntry(feed.id)}
                          className="flex min-w-0 items-center gap-1.5 font-medium text-foreground/85 hover:text-primary"
                        >
                          {feed.iconPath && !iconError ? (
                            <img
                              src={apiUrl(`/icons/${feed.iconPath}`)}
                              alt=""
                              width={18}
                              height={18}
                              className="size-[18px] shrink-0 rounded object-contain"
                              onError={() => setIconError(true)}
                            />
                          ) : (
                            <span className="flex size-[18px] shrink-0 items-center justify-center rounded bg-secondary text-muted-foreground">
                              <FeedIcon className="size-3" />
                            </span>
                          )}
                          <span className="truncate">{feed.title}</span>
                        </button>
                      ) : (
                        <span className="flex items-center gap-1.5 font-medium text-foreground/85">
                          <FeedIcon className="size-4" />
                          {feed.title}
                        </span>
                      ))}
                    {entry.author && (
                      <span className="truncate">{entry.author}</span>
                    )}
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {publishedLong && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="size-3.5 opacity-60" />
                        <span className="tabular-nums">{publishedLong}</span>
                      </span>
                    )}
                    {durationLabel && (
                      <span className="tabular-nums">
                        {t("podcast.episode_duration", { time: durationLabel })}
                      </span>
                    )}
                    {entry.enclosureUrl && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={
                          inQueue
                            ? t("podcast.remove_from_queue")
                            : t("podcast.add_to_queue")
                        }
                        className={cn(
                          "h-7 gap-1 rounded-lg px-2 text-xs",
                          inQueue && "bg-primary/10 text-primary",
                        )}
                        onPress={() => {
                          const result = toggleQueue(entry, feed);
                          if (result === "added")
                            showToast(t("podcast.added_to_queue"));
                          else if (result === "removed")
                            showToast(t("podcast.removed_from_queue"));
                        }}
                      >
                        {inQueue ? (
                          <ListChecks className="size-3.5" />
                        ) : (
                          <ListPlus className="size-3.5" />
                        )}
                        <span>
                          {inQueue
                            ? t("podcast.in_queue")
                            : t("podcast.add_to_queue")}
                        </span>
                      </Button>
                    )}
                    {entry.enclosureUrl && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("podcast.download")}
                        className="h-7 gap-1 rounded-lg px-2 text-xs"
                        onPress={() => {
                          if (downloadPodcastEpisode(entry)) {
                            showToast(t("podcast.download_started"));
                          }
                        }}
                      >
                        <Download className="size-3.5" />
                        <span>{t("podcast.download")}</span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              <PodcastPlayerPanel entry={entry} feed={feed} className="mt-5 sm:mt-6" />

              <PodcastTranscriptPanel entry={entry} feed={feed} />

              <section className="mt-7 border-t border-border/40 pt-6 sm:mt-8">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("podcast.show_notes")}
                </h2>
                {description ? (
                  <div className="mt-2 whitespace-pre-line text-[14px] leading-7 text-foreground/85">
                    {description}
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {t("podcast.no_notes")}
                  </p>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}