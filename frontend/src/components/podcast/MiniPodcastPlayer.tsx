import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearch } from "wouter";
import { Loader2, Pause, Play, RotateCcw, RotateCw, X } from "lucide-react";
import { HeadphonesIcon } from "@/components/ui/icons";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";
import { usePodcastPlayerStore } from "@/stores/podcast-player-store";
import { PodcastAutoPlayPopover } from "./PodcastAutoPlayPopover";
import { ToneAudioPlayer } from "./ToneAudioPlayer";
import { buildPodcastPeaks } from "./podcast-peaks";

/**
 * 全局底部迷你播放条（issue #13）：
 * 桌面端把进度换成 Tone UI Audio Player 的行内波形（播放/进度/时间一体）；
 * 移动端保留标题主行，在下方放一行可拖动的紧凑波形。
 * 手机端悬浮在底部 tab 栏之上；正在看这一集的播放页时自动收起。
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

  const peaks = useMemo(
    () => buildPodcastPeaks(track?.entryId || track?.title || "podcast"),
    [track?.entryId, track?.title],
  );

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
  const currentText = formatDuration(currentTime) ?? "0:00";
  const totalText =
    totalDuration > 0 ? (formatDuration(totalDuration) ?? "--:--") : "--:--";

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
          "pointer-events-auto relative mx-auto w-full max-w-4xl overflow-hidden rounded-2xl border border-border bg-card/95 shadow-lg backdrop-blur-md",
          "md:max-w-none md:rounded-none md:border-x-0 md:border-b-0 md:border-t md:bg-background md:shadow-none md:backdrop-blur-none",
        )}
      >
        {/* 主行 */}
        <div className="flex h-14 items-center gap-2.5 px-3 md:h-16 md:gap-4 md:px-4 lg:px-6">
          {/* 封面 + 标题 + 自动续播入口 */}
          <div className="flex min-w-0 flex-1 items-center gap-2.5 md:max-w-[22rem] xl:max-w-[26rem]">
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

          {/* 桌面端：Tone 行内波形 + 当前/总时长 */}
          <div className="hidden min-w-0 flex-1 items-center gap-2.5 md:flex">
            <ToneAudioPlayer
              size="sm"
              className="min-w-0 flex-1"
              playing={playing}
              buffering={buffering}
              currentTime={currentTime}
              duration={totalDuration}
              peaks={peaks}
              showSpeed={false}
              showMute={false}
              showTime={false}
              disabled={totalDuration <= 0}
              playLabel={playing ? t("podcast.pause") : t("podcast.play")}
              progressLabel={t("podcast.title")}
              onTogglePlay={toggle}
              onSeek={seek}
            />
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {currentText} / {totalText}
            </span>
          </div>

          {/* 移动端控制：自动续播在标题区，这里只留播放与关闭 */}
          <div className="flex shrink-0 items-center gap-1 md:hidden">
            <Button
              isIconOnly
              size="sm"
              variant="primary"
              aria-label={playing ? t("podcast.pause") : t("podcast.play")}
              className="size-10 rounded-full"
              onPress={toggle}
            >
              {buffering && playing ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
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
              aria-label={t("podcast.close_player")}
              className="size-9 rounded-full text-muted-foreground"
              onPress={close}
            >
              <X className="size-4" />
            </Button>
          </div>

          {/* 桌面端辅助控制：±15 秒 + 关闭 */}
          <div className="hidden shrink-0 items-center gap-1 md:flex">
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={t("podcast.skip_back")}
              className="hidden size-8 rounded-full text-muted-foreground lg:inline-flex"
              onPress={() => seekBy(-15)}
            >
              <RotateCcw className="size-4" />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={t("podcast.skip_forward")}
              className="hidden size-8 rounded-full text-muted-foreground lg:inline-flex"
              onPress={() => seekBy(15)}
            >
              <RotateCw className="size-4" />
            </Button>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={t("podcast.close_player")}
              className="size-8 rounded-full text-muted-foreground"
              onPress={close}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        {/* 移动端：Tone 紧凑波形行（可拖动/键盘/触摸） */}
        <div className="flex items-center gap-2 px-3 pb-1.5 md:hidden">
          <ToneAudioPlayer
            size="sm"
            className="min-w-0 flex-1"
            playing={playing}
            currentTime={currentTime}
            duration={totalDuration}
            peaks={peaks}
            showPlay={false}
            showSpeed={false}
            showMute={false}
            showTime={false}
            disabled={totalDuration <= 0}
            progressLabel={t("podcast.title")}
            waveClassName="h-5"
            onSeek={seek}
          />
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {currentText} / {totalText}
          </span>
        </div>
      </div>
    </div>
  );
}