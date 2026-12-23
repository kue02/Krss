import { Loader2, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import { Button, Slider } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";

/**
 * 播客播放器主控制条（issue #13）：
 * 倒退 / 播放 / 前进固定居中同组；进度条占满可用宽度，当前/总时长放在
 * 进度条下方两端（不再和进度条抢同一行的横向空间）。桌面端三键在左、
 * 音量在右，和进度条同一行；移动端三键居中一行、进度与时间另起一行。
 * 颜色全部走 Krss 主题 token，跟随换肤与深浅色。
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
        // 移动端：第一行 [1fr | 三键居中 | 音量]，第二行进度+时间占满；
        // 桌面端：第一行 [三键 | 进度+时间占满剩余 | 音量]
        "grid w-full min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-x-2 gap-y-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-4 sm:gap-y-0",
        className,
      )}
    >
      {/* 倒退 / 播放 / 前进 */}
      <div className="col-start-2 row-start-1 flex shrink-0 items-center justify-center gap-2 sm:col-start-1 sm:justify-start">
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
            <Play className="size-5 fill-current" />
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

      {/* 细线进度 + 下方时间 */}
      <div className="col-span-3 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1">
        <Slider
          className="min-w-0 gap-0"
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
            {/* RAC 自带 transform: translate(-50%, -50%)，只保留 top-1/2 就能贴住轨道中心；
                之前再叠 -mt-2 会把圆点顶到轨道上方 8px（图二那个错位 bug）。 */}
            <Slider.Thumb className="top-1/2 size-4 rounded-full border border-foreground/25 bg-background shadow-[0_1px_4px_rgba(0,0,0,0.16)] [&::after]:hidden" />
          </Slider.Track>
        </Slider>
        <div className="mt-1 flex items-center justify-between text-[11px] leading-none tabular-nums text-muted-foreground">
          <span>{currentText}</span>
          <span>{totalText}</span>
        </div>
      </div>

      {onToggleMute && muteLabel ? (
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={muteLabel}
          className="col-start-3 row-start-1 size-8 shrink-0 justify-self-end rounded-full text-foreground/80 sm:col-start-3"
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
  );
}
