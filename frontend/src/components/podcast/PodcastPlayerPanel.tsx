import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Timer } from "lucide-react";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { HeadphonesIcon } from "@/components/ui/icons";
import { formatDuration } from "@/components/video/video-duration";
import { usePodcastProgress } from "@/hooks/usePodcastProgress";
import {
  PODCAST_SLEEP_OPTIONS,
  isPodcastCompleted,
  usePodcastPlayerStore,
} from "@/stores/podcast-player-store";
import { PodcastAutoPlayPopover } from "./PodcastAutoPlayPopover";
import { PodcastAudioPlayer } from "./PodcastAudioPlayer";
import type { Entry, Feed } from "@/types/api";

interface PodcastPlayerPanelProps {
  entry: Entry;
  feed?: Feed;
  className?: string;
}

/**
 * 播客详情页的播放器面板（issue #13）：
 * 倒退 / 播放 / 前进固定一组（桌面靠左、移动居中），细线进度占满宽度、时间放在进度条下方两端；
 * 桌面端三键与进度同行、音量居右。倍速、自动续播、定时关闭收在底部一行，
 * 播放状态由全局 store 驱动。
 */
export function PodcastPlayerPanel({
  entry,
  feed,
  className,
}: PodcastPlayerPanelProps) {
  const { t } = useTranslation();
  const track = usePodcastPlayerStore((s) => s.track);
  const playing = usePodcastPlayerStore((s) => s.playing);
  const buffering = usePodcastPlayerStore((s) => s.buffering);
  const liveTime = usePodcastPlayerStore((s) => s.currentTime);
  const liveDuration = usePodcastPlayerStore((s) => s.duration);
  const rate = usePodcastPlayerStore((s) => s.rate);
  const muted = usePodcastPlayerStore((s) => s.muted);
  const error = usePodcastPlayerStore((s) => s.error);
  const sleepRemaining = usePodcastPlayerStore((s) => s.sleepRemainingSeconds);
  const playEntry = usePodcastPlayerStore((s) => s.playEntry);
  const toggle = usePodcastPlayerStore((s) => s.toggle);
  const seek = usePodcastPlayerStore((s) => s.seek);
  const seekBy = usePodcastPlayerStore((s) => s.seekBy);
  const cycleRate = usePodcastPlayerStore((s) => s.cycleRate);
  const toggleMute = usePodcastPlayerStore((s) => s.toggleMute);
  const setSleepTimer = usePodcastPlayerStore((s) => s.setSleepTimer);
  const retry = usePodcastPlayerStore((s) => s.retry);

  const { data: progressData } = usePodcastProgress();
  const saved = progressData?.progress?.[entry.id];

  const isCurrent = track?.entryId === entry.id;
  const savedDuration = saved?.duration ?? 0;
  const fallbackDuration = entry.durationSeconds ?? 0;
  const effectiveDuration = isCurrent
    ? liveDuration > 0
      ? liveDuration
      : savedDuration || fallbackDuration
    : savedDuration || fallbackDuration;
  const effectivePosition = isCurrent ? liveTime : (saved?.position ?? 0);
  const completed =
    !isCurrent &&
    saved &&
    isPodcastCompleted(saved.position, saved.duration);

  const canPlay = Boolean(entry.enclosureUrl);
  const durationSec = Math.max(effectiveDuration, 0);

  const playLabel = useMemo(() => {
    if (!isCurrent) {
      if (saved && saved.position > 1 && !completed) return t("podcast.resume");
      return t("podcast.play_episode");
    }
    return playing ? t("podcast.pause_episode") : t("podcast.resume");
  }, [isCurrent, playing, saved, completed, t]);

  const statusLabel = isCurrent && playing
    ? t("podcast.now_playing")
    : completed
      ? t("podcast.completed")
      : saved && saved.position > 1
        ? t("podcast.progress", {
            time: formatDuration(saved.position) ?? "0:00",
          })
        : null;

  const handleMainAction = () => {
    if (!canPlay) return;
    if (isCurrent) {
      toggle();
    } else {
      playEntry(entry, feed ?? null);
    }
  };

  const handleCycleSleep = () => {
    if (sleepRemaining !== null) {
      // 当前已开启：15 → 30 → 45 → 60 → 关闭
      const currentOption =
        [...PODCAST_SLEEP_OPTIONS].reverse().find(
          (minutes) => sleepRemaining <= minutes * 60,
        ) ?? 60;
      const index = PODCAST_SLEEP_OPTIONS.indexOf(currentOption);
      const next =
        index >= 0 && index + 1 < PODCAST_SLEEP_OPTIONS.length
          ? PODCAST_SLEEP_OPTIONS[index + 1]
          : null;
      setSleepTimer(next ?? null);
      return;
    }
    setSleepTimer(PODCAST_SLEEP_OPTIONS[0] ?? 15);
  };

  const sleepLabel =
    sleepRemaining !== null
      ? (formatDuration(sleepRemaining) ?? "0:00")
      : t("podcast.sleep_timer");

  return (
    <div
      data-testid="podcast-player-panel"
      className={cn(
        "flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5",
        className,
      )}
    >
      {/* 播放器抬头：节目图标 + 节目名 + 当前状态 */}
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
          <HeadphonesIcon className="size-[18px]" />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {feed?.title?.trim() || t("podcast.title")}
        </span>
        {statusLabel && (
          <span className="shrink-0 truncate text-xs tabular-nums text-muted-foreground">
            {statusLabel}
          </span>
        )}
      </div>

      <PodcastAudioPlayer
        playing={isCurrent && playing}
        buffering={buffering}
        currentTime={effectivePosition}
        duration={durationSec}
        muted={muted}
        playDisabled={!canPlay}
        seekDisabled={!isCurrent || !canPlay || durationSec <= 0}
        playLabel={playLabel}
        progressLabel={t("podcast.title")}
        skipBackLabel={t("podcast.skip_back")}
        skipForwardLabel={t("podcast.skip_forward")}
        muteLabel={muted ? t("podcast.unmute") : t("podcast.mute")}
        onTogglePlay={handleMainAction}
        onSeek={seek}
        onSkipBack={() => seekBy(-15)}
        onSkipForward={() => seekBy(15)}
        onToggleMute={toggleMute}
      />

      {/* 次级操作一行：倍速、自动续播、定时关闭 */}
      <div className="flex min-w-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("podcast.cycle_speed")}
          className="h-8 min-w-[44px] shrink-0 rounded-full px-2.5 text-xs font-medium tabular-nums text-muted-foreground"
          onPress={cycleRate}
        >
          {rate}×
        </Button>
        <PodcastAutoPlayPopover className="h-8" />
        <Button
          size="sm"
          variant={sleepRemaining !== null ? "secondary" : "ghost"}
          aria-label={t("podcast.sleep_timer")}
          className="h-8 min-w-0 shrink-0 gap-1.5 rounded-full px-2.5 text-xs font-medium tabular-nums text-muted-foreground"
          onPress={handleCycleSleep}
        >
          <Timer className="size-4 shrink-0" />
          <span className="truncate">{sleepLabel}</span>
        </Button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertCircle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{t("podcast.error_playback")}</span>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 rounded-lg px-2 text-xs"
            onPress={retry}
          >
            {t("podcast.retry")}
          </Button>
        </div>
      )}
    </div>
  );
}
