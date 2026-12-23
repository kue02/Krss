import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearch } from "wouter";
import { Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import { HeadphonesIcon } from "@/components/ui/icons";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";
import { usePodcastPlayerStore } from "@/stores/podcast-player-store";
import { PodcastAutoPlayPopover } from "./PodcastAutoPlayPopover";

/**
 * 全局底部迷你播放条（issue #13）：任何视图都在底部挂着当前这一集，
 * 支持播放/暂停、±15 秒、拖动进度、点标题回播放页、关闭。
 * 手机端悬浮在底部 tab 栏之上；正在看这一集的播放页时自动收起（详情里已有大播放器）。
 */
export function MiniPodcastPlayer() {
  const { t } = useTranslation();
  const [location, navigate] = useLocation();
  const search = useSearch();

  const track = usePodcastPlayerStore((s) => s.track);
  const playing = usePodcastPlayerStore((s) => s.playing);
  const buffering = usePodcastPlayerStore((s) => s.buffering);
  const currentTime = usePodcastPlayerStore((s) => s.currentTime);
  const duration = usePodcastPlayerStore((s) => s.duration);
  const sleepRemaining = usePodcastPlayerStore((s) => s.sleepRemainingSeconds);
  const toggle = usePodcastPlayerStore((s) => s.toggle);
  const seek = usePodcastPlayerStore((s) => s.seek);
  const seekBy = usePodcastPlayerStore((s) => s.seekBy);
  const close = usePodcastPlayerStore((s) => s.close);
  const init = usePodcastPlayerStore((s) => s.init);

  useEffect(() => {
    init();
  }, [init]);

  if (!track) return null;

  // 正在看这一集的播客播放页：大播放器已在眼前，迷你条让位
  const params = new URLSearchParams(search);
  const segments = location.replace(/^\//, "").split("/").filter(Boolean);
  const lastSegment = segments[segments.length - 1] ?? "";
  const onSameDetail =
    params.get("type") === "podcast" && lastSegment === track.entryId;
  if (onSameDetail) return null;

  const totalDuration =
    duration > 0 ? duration : Math.max(track.duration, 0);
  const max = totalDuration > 0 ? totalDuration : 1;
  const value = Math.max(0, Math.min(currentTime, max));
  const percent = totalDuration > 0 ? (value / totalDuration) * 100 : 0;

  const openDetail = () => {
    navigate(`/all/${track.entryId}?type=podcast`);
  };

  return (
    <div
      data-testid="mini-podcast-player"
      className={cn(
        "pointer-events-none fixed right-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-0 z-40 px-2 pb-1",
        // 桌面端：避开第一栏（订阅栏），只盖在右侧内容区上
        "md:bottom-0 md:left-[calc(var(--app-sidebar-width,0px)+env(safe-area-inset-left,0px))] md:px-0 md:pb-0",
      )}
    >
      <div
        className={cn(
          "pointer-events-auto relative mx-auto flex h-16 w-full max-w-4xl items-center gap-3 overflow-hidden rounded-2xl border border-border/60 bg-card/95 px-3 shadow-lg backdrop-blur-md",
          "md:max-w-none md:rounded-none md:border-x-0 md:border-b-0 md:border-t md:bg-background/92 md:px-4 md:shadow-none lg:px-6",
        )}
      >
        {/* 顶部细进度条（可拖动） */}
        <div className="absolute inset-x-0 top-0 h-1.5 bg-secondary/70">
          <div
            className="h-full bg-primary/70"
            style={{ width: `${percent}%` }}
          />
          <input
            type="range"
            min={0}
            max={max}
            step={1}
            value={value}
            aria-label={t("podcast.title")}
            onChange={(event) => seek(Number(event.target.value))}
            className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0"
          />
        </div>

        {/* 封面 + 标题 + 自动续播入口（点标题/封面进播放页） */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={openDetail}
            title={t("podcast.open_now_playing")}
            aria-label={t("podcast.open_now_playing")}
            className="relative size-11 shrink-0 overflow-hidden rounded-xl bg-secondary shadow-sm ring-1 ring-black/5 transition-transform active:scale-95"
          >
            {track.coverUrl ? (
              <img
                src={track.coverUrl}
                alt=""
                className="size-full object-cover"
                loading="lazy"
              />
            ) : (
              <HeadphonesIcon className="size-5 text-muted-foreground/50" />
            )}
          </button>
          <div className="flex min-w-0 flex-1 flex-col leading-tight">
            <button
              type="button"
              onClick={openDetail}
              title={track.title}
              className="truncate text-left text-sm font-semibold text-foreground transition-colors hover:text-primary"
            >
              {track.title}
            </button>
            <span className="mt-1 flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
              <span className="truncate">{track.feedTitle}</span>
              {track.feedTitle && (
                <span className="shrink-0 text-muted-foreground/50">·</span>
              )}
              <span className="shrink-0 tabular-nums">
                {formatDuration(currentTime) ?? "0:00"} /{" "}
                {totalDuration > 0
                  ? (formatDuration(totalDuration) ?? "--:--")
                  : "--:--"}
              </span>
              {sleepRemaining !== null && (
                <span className="hidden shrink-0 items-center gap-1 text-primary sm:inline-flex">
                  {t("podcast.sleep_timer_remaining", {
                    time: formatDuration(sleepRemaining) ?? "0:00",
                  })}
                </span>
              )}
            </span>
          </div>
          <PodcastAutoPlayPopover compact />
        </div>

        {/* 控制区 */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("podcast.skip_back")}
            className="hidden size-9 rounded-full sm:inline-flex"
            onPress={() => seekBy(-15)}
          >
            <RotateCcw className="size-4" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="primary"
            aria-label={
              playing ? t("podcast.pause") : t("podcast.play")
            }
            className="size-10 rounded-full"
            onPress={toggle}
          >
            {buffering && playing ? (
              <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : playing ? (
              <Pause className="size-4 fill-current" />
            ) : (
              <Play className="ml-0.5 size-4 fill-current" />
            )}
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("podcast.skip_forward")}
            className="hidden size-9 rounded-full sm:inline-flex"
            onPress={() => seekBy(15)}
          >
            <RotateCw className="size-4" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("podcast.close_player")}
            className="size-9 rounded-full text-muted-foreground"
            onPress={close}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}