import { Loader2, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { Button, Slider } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";

/**
 * 播客播放器主控制条（issue #13）：
 * 排版取自 Tone UI 的「直觉优先」播放器示例 —— 倒退 / 播放 / 前进固定同组，
 * 当前时间 + 细线进度 + 总时长 + 音量在同一行；移动端把按钮组与进度分成两行，
 * 避免挤在一起。颜色全部走 Krss 主题 token，跟随换肤与深浅色。
 */

export interface PodcastAudioPlayerProps {
  playing: boolean;
  buffering?: boolean;
  currentTime: number;
  duration: number;
  muted?: boolean;
  playDisabled?: boolean;
  seekDisabled?: boolean;
  playLabel: string;
  progressLabel: string;
  skipBackLabel: string;
  skipForwardLabel: string;
  muteLabel?: string;
  className?: string;
  onTogglePlay?: () => void;
  onSeek?: (seconds: number) => void;
  onSkipBack?: () => void;
  onSkipForward?: () => void;
  onToggleMute?: () => void;
}

export function PodcastAudioPlayer({
  playing,
  buffering = false,
  currentTime,
  duration,
  muted = false,
  playDisabled = false,
  seekDisabled = false,
  playLabel,
  progressLabel,
  skipBackLabel,
  skipForwardLabel,
  muteLabel,
  className,
  onTogglePlay,
  onSeek,
  onSkipBack,
  onSkipForward,
  onToggleMute,
}: PodcastAudioPlayerProps) {
  const safeTime = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const maxValue = safeDuration > 0 ? safeDuration : 1;
  const sliderValue = Math.max(0, Math.min(safeTime, maxValue));
  const sliderDisabled = seekDisabled || safeDuration <= 0;

  const currentText = formatDuration(safeTime) ?? "0:00";
  const totalText =
    safeDuration > 0 ? (formatDuration(safeDuration) ?? "--:--") : "--:--";

  return (
    <div
      data-testid="podcast-audio-player"
      className={cn(
        "flex w-full min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:gap-2.5",
        className,
      )}
    >
      {/* 倒退 / 播放 / 前进：移动端居中成一行，桌面端与进度同一行 */}
      <div className="flex shrink-0 items-center justify-center gap-2 sm:contents">
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={skipBackLabel}
          isDisabled={seekDisabled}
          className="size-9 shrink-0 rounded-full text-foreground/80"
          onPress={onSkipBack}
        >
          <SkipBack className="size-[18px] sm:size-5" strokeWidth={1.9} />
        </Button>
        <Button
          isIconOnly
          size="md"
          variant="primary"
          aria-label={playLabel}
          isDisabled={playDisabled}
          className="size-12 shrink-0 rounded-full shadow-sm"
          onPress={onTogglePlay}
        >
          {buffering && playing ? (
            <Loader2 className="size-5 animate-spin motion-reduce:animate-none" />
          ) : playing ? (
            <Pause className="size-5 fill-current" />
          ) : (
            <Play className="ml-0.5 size-5 fill-current" />
          )}
        </Button>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={skipForwardLabel}
          isDisabled={seekDisabled}
          className="size-9 shrink-0 rounded-full text-foreground/80"
          onPress={onSkipForward}
        >
          <SkipForward className="size-[18px] sm:size-5" strokeWidth={1.9} />
        </Button>
      </div>

      {/* 时间 + 细线进度 + 音量 */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:contents">
        <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground sm:w-11 sm:text-xs">
          {currentText}
        </span>
        <Slider
          className="min-w-0 flex-1 gap-0"
          style={{ gridTemplateRows: "0 auto" }}
          minValue={0}
          maxValue={maxValue}
          step={1}
          value={sliderValue}
          isDisabled={sliderDisabled}
          aria-label={progressLabel}
          onChange={(next) => {
            const value = Array.isArray(next) ? next[0] : next;
            if (typeof value === "number" && onSeek) onSeek(value);
          }}
        >
          <Slider.Track className="h-5 border-x-0 bg-transparent">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-foreground/15"
            />
            <Slider.Fill className="top-1/2 h-1 -translate-y-1/2 rounded-full bg-foreground" />
            <Slider.Thumb className="top-1/2 -mt-2 size-4 rounded-full border border-foreground/25 bg-background shadow-[0_1px_4px_rgba(0,0,0,0.16)] [&::after]:hidden" />
          </Slider.Track>
        </Slider>
        <span className="w-9 shrink-0 text-[11px] tabular-nums text-muted-foreground sm:w-11 sm:text-xs">
          {totalText}
        </span>
        {onToggleMute && muteLabel ? (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={muteLabel}
            className="size-8 shrink-0 rounded-full text-foreground/80"
            onPress={onToggleMute}
          >
            {muted ? (
              <VolumeX className="size-[18px]" />
            ) : (
              <Volume2 className="size-[18px]" />
            )}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
