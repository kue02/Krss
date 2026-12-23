import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  RotateCcw,
  RotateCw,
  Timer,
} from "lucide-react";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";
import { usePodcastProgress } from "@/hooks/usePodcastProgress";
import {
  PODCAST_SLEEP_OPTIONS,
  isPodcastCompleted,
  usePodcastPlayerStore,
} from "@/stores/podcast-player-store";
import { PodcastAutoPlayPopover } from "./PodcastAutoPlayPopover";
import { ToneAudioPlayer } from "./ToneAudioPlayer";
import { buildPodcastPeaks } from "./podcast-peaks";
import type { Entry, Feed } from "@/types/api";

interface PodcastPlayerPanelProps {
  entry: Entry;
  feed?: Feed;
  className?: string;
}

/**
 * 播客详情页的播放器面板（issue #13）：
 * 视觉与交互移植自 Tone UI Audio Player（波形拖动 / 键盘 / 倍速 / 静音），
 * 播放状态由全局 podcast-player-store 统一驱动，补充 ±15 秒、自动续播与定时关闭。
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
  const peaks = useMemo(
    () => buildPodcastPeaks(entry.id || entry.title || "podcast"),
    [entry.id, entry.title],
  );

  const playLabel = useMemo(() => {
    if (!isCurrent) {
      if (saved && saved.position > 1 && !completed) return t("podcast.resume");
      return t("podcast.play_episode");
    }
    return playing ? t("podcast.pause_episode") : t("podcast.resume");
  }, [isCurrent, playing, saved, completed, t]);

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

  const currentText = formatDuration(effectivePosition) ?? "0:00";
  const durationText =
    durationSec > 0 ? (formatDuration(durationSec) ?? "--:--") : "--:--";

  return (
    <div
      data-testid="podcast-player-panel"
      className={cn(
        "flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5",
        className,
      )}
    >
      {/* 元信息行：节目名 + 等宽时间（Tone Audio Player 的标题/时间行） */}
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0 truncate text-xs font-medium text-foreground">
          {feed?.title?.trim() || t("podcast.title")}
        </div>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {currentText} / {durationText}
        </span>
      </div>

      <ToneAudioPlayer
        size="md"
        playing={isCurrent && playing}
        buffering={buffering}
        currentTime={effectivePosition}
        duration={durationSec}
        peaks={peaks}
        disabled={!canPlay}
        seekDisabled={!isCurrent || !canPlay || durationSec <= 0}
        rate={rate}
        muted={muted}
        playLabel={playLabel}
        progressLabel={t("podcast.title")}
        speedLabel={t("podcast.cycle_speed")}
        muteLabel={muted ? t("podcast.unmute") : t("podcast.mute")}
        showMute
        onTogglePlay={handleMainAction}
        onSeek={seek}
        onCycleRate={cycleRate}
        onToggleMute={toggleMute}
      />

      {/* 次级操作：±15 秒、自动续播、定时关闭 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("podcast.skip_back")}
          className="h-8 gap-1 rounded-lg px-2 text-xs text-muted-foreground"
          isDisabled={!isCurrent || !canPlay}
          onPress={() => seekBy(-15)}
        >
          <RotateCcw className="size-4" />
          <span className="tabular-nums">15</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("podcast.skip_forward")}
          className="h-8 gap-1 rounded-lg px-2 text-xs text-muted-foreground"
          isDisabled={!isCurrent || !canPlay}
          onPress={() => seekBy(15)}
        >
          <RotateCw className="size-4" />
          <span className="tabular-nums">15</span>
        </Button>
        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
        <PodcastAutoPlayPopover className="h-8" />
        <Button
          size="sm"
          variant={sleepRemaining !== null ? "secondary" : "ghost"}
          aria-label={t("podcast.sleep_timer")}
          className="h-8 gap-1.5 rounded-full px-2.5 text-xs font-medium tabular-nums text-muted-foreground"
          onPress={handleCycleSleep}
        >
          <Timer className="size-4" />
          <span>{sleepLabel}</span>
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