import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Loader2,
  Pause,
  Play,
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
import type { Entry, Feed } from "@/types/api";

function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate.toFixed(1) : String(rate)}x`;
}

interface PodcastPlayerPanelProps {
  entry: Entry;
  feed?: Feed;
  className?: string;
}

/**
 * 播客详情页的播放器面板（issue #13）：
 * 播放/暂停、±15 秒、倍速、定时关闭、可拖动进度条与时间；空闲态显示上次听到的位置。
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
  const error = usePodcastPlayerStore((s) => s.error);
  const sleepRemaining = usePodcastPlayerStore((s) => s.sleepRemainingSeconds);
  const playEntry = usePodcastPlayerStore((s) => s.playEntry);
  const toggle = usePodcastPlayerStore((s) => s.toggle);
  const seek = usePodcastPlayerStore((s) => s.seek);
  const seekBy = usePodcastPlayerStore((s) => s.seekBy);
  const cycleRate = usePodcastPlayerStore((s) => s.cycleRate);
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
  const progressMax = durationSec > 0 ? durationSec : 1;
  const progressValue = Math.max(
    0,
    Math.min(effectivePosition, progressMax),
  );
  const percent =
    durationSec > 0 ? (progressValue / durationSec) * 100 : 0;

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

  return (
    <div
      data-testid="podcast-player-panel"
      className={cn(
        "flex flex-col gap-4 rounded-2xl border border-border/60 bg-secondary/25 p-4 sm:p-6",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
        {/* 播放 / 暂停（主操作） */}
        <Button
          isIconOnly
          size="lg"
          variant="primary"
          isDisabled={!canPlay}
          aria-label={playLabel}
          className="size-14 shrink-0 rounded-full shadow-sm"
          onPress={handleMainAction}
        >
          {buffering && playing ? (
            <Loader2 className="size-6 animate-spin" />
          ) : isCurrent && playing ? (
            <Pause className="size-6 fill-current" />
          ) : (
            <Play className="ml-0.5 size-6 fill-current" />
          )}
        </Button>

        {/* ±15 秒 */}
        <div className="flex items-center gap-2">
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("podcast.skip_back")}
            className="size-10 rounded-full"
            isDisabled={!isCurrent || !canPlay}
            onPress={() => seekBy(-15)}
          >
            <span className="relative flex items-center justify-center">
              <RotateCcw className="size-5" />
              <span className="absolute text-[9px] font-semibold tabular-nums">
                15
              </span>
            </span>
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("podcast.skip_forward")}
            className="size-10 rounded-full"
            isDisabled={!isCurrent || !canPlay}
            onPress={() => seekBy(15)}
          >
            <span className="relative flex items-center justify-center">
              <RotateCw className="size-5" />
              <span className="absolute text-[9px] font-semibold tabular-nums">
                15
              </span>
            </span>
          </Button>
        </div>

        {/* 进度条 + 时间 */}
        <div className="min-w-[220px] flex-1">
          <div className="relative flex h-5 items-center">
            <div className="absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={progressMax}
              step={1}
              value={progressValue}
              disabled={!isCurrent || !canPlay || durationSec <= 0}
              aria-label={t("podcast.title")}
              onChange={(event) => seek(Number(event.target.value))}
              className="relative z-10 h-5 w-full cursor-pointer appearance-none bg-transparent accent-primary disabled:cursor-default"
            />
          </div>
          <div className="mt-0.5 flex items-center justify-between text-xs tabular-nums text-muted-foreground">
            <span>{formatDuration(effectivePosition) ?? "0:00"}</span>
            <span>{durationSec > 0 ? formatDuration(durationSec) : "--:--"}</span>
          </div>
        </div>

        {/* 自动续播 + 倍速 + 定时 */}
        <div className="flex shrink-0 items-center gap-2">
          <PodcastAutoPlayPopover className="h-9" />
          <Button
            size="sm"
            variant="secondary"
            aria-label={t("podcast.cycle_speed")}
            className="h-9 min-w-[52px] rounded-lg px-2.5 text-xs font-semibold tabular-nums"
            onPress={cycleRate}
          >
            {formatRate(rate)}
          </Button>
          <Button
            size="sm"
            variant={sleepRemaining !== null ? "primary" : "ghost"}
            aria-label={t("podcast.sleep_timer")}
            className="h-9 gap-1.5 rounded-lg px-2.5 text-xs font-medium tabular-nums"
            onPress={handleCycleSleep}
          >
            <Timer className="size-4" />
            <span>{sleepLabel}</span>
          </Button>
        </div>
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