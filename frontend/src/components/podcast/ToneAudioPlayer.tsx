import { useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Button } from "@heroui/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/components/video/video-duration";
import { TONE_DEFAULT_PEAKS } from "./podcast-peaks";

/**
 * 播客波形播放器的受控实现，交互与排版移植自 Tone UI Audio Player（MIT）：
 * https://tonenote.chendahuang.com/zh/components/audio-player
 *
 * 与上游组件的差异：Tone 的 ToneAudioPlayer 自己持有一个 <audio> 和播放状态；
 * Krss 的播放/进度/队列由全局单例 store 管理，所以这里只保留它的人性化交互壳
 * （波形拖动、键盘 ←→/Shift/Home/End/空格、倍速、静音、等宽计时），
 * 播放与进度全部由外部 store 驱动。配色改用 Krss 主题 token，跟随换肤与深浅色。
 */

export type ToneAudioPlayerSize = "sm" | "md";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

export interface ToneAudioPlayerProps {
  /** sm：迷你条紧凑行内；md：详情页完整播放器 */
  size?: ToneAudioPlayerSize;
  playing: boolean;
  buffering?: boolean;
  currentTime: number;
  duration: number;
  peaks?: readonly number[];
  disabled?: boolean;
  /** 只禁用波形拖动（例如这一集还没开播），播放按钮仍可点击 */
  seekDisabled?: boolean;
  rate?: number;
  muted?: boolean;
  showPlay?: boolean;
  showTime?: boolean;
  showSpeed?: boolean;
  showMute?: boolean;
  /** 无障碍名称：播放/暂停 */
  playLabel?: string;
  /** 无障碍名称：音频进度 */
  progressLabel?: string;
  /** 无障碍名称：切换播放倍速 */
  speedLabel?: string;
  /** 无障碍名称：静音/取消静音 */
  muteLabel?: string;
  className?: string;
  /** 只覆盖波形条容器（迷你条移动端压到 h-5 用） */
  waveClassName?: string;
  onTogglePlay?: () => void;
  onSeek?: (seconds: number) => void;
  onCycleRate?: () => void;
  onToggleMute?: () => void;
}

function clampFraction(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function ToneAudioPlayer({
  size = "md",
  playing,
  buffering = false,
  currentTime,
  duration,
  peaks = TONE_DEFAULT_PEAKS,
  disabled = false,
  seekDisabled = false,
  rate = 1,
  muted = false,
  showPlay = true,
  showTime = false,
  showSpeed = true,
  showMute = false,
  playLabel = playing ? "暂停播放" : "开始播放",
  progressLabel = "音频进度",
  speedLabel = "切换播放倍速",
  muteLabel = muted ? "取消静音" : "静音",
  className,
  waveClassName,
  onTogglePlay,
  onSeek,
  onCycleRate,
  onToggleMute,
}: ToneAudioPlayerProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const scrubDisabled = disabled || seekDisabled;

  const safeTime = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const progress =
    dragFraction ??
    (safeDuration > 0 ? clampFraction(safeTime / safeDuration) : 0);
  const barCount = Math.max(1, peaks.length);
  const activeIndex = Math.floor(progress * barCount);

  const seekToFraction = (fraction: number) => {
    if (scrubDisabled || safeDuration <= 0 || !onSeek) return;
    const next = clampFraction(fraction) * safeDuration;
    onSeek(next);
  };

  const handlePointerSeek = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const fraction = clampFraction((clientX - rect.left) / rect.width);
    setDragFraction(fraction);
    if (!scrubDisabled && safeDuration > 0 && onSeek) {
      onSeek(fraction * safeDuration);
    }
  };

  const stepSeek = (delta: number) => {
    if (scrubDisabled || safeDuration <= 0) return;
    seekToFraction((safeTime + delta) / safeDuration);
  };

  const iconSize = size === "sm" ? 13 : 15;

  return (
    <div
      data-slot="audio-player"
      data-size={size}
      data-state={playing ? "playing" : "paused"}
      className={cn("flex w-full min-w-0 items-center", className)}
      style={{ gap: size === "sm" ? "0.5rem" : "0.75rem" }}
    >
      {showPlay ? (
        <Button
          isIconOnly
          size={size === "sm" ? "sm" : "md"}
          variant="primary"
          isDisabled={disabled}
          aria-label={playLabel}
          className={cn(
            "shrink-0 rounded-full",
            size === "sm" ? "size-8" : "size-10",
          )}
          onPress={onTogglePlay}
        >
          {buffering && playing ? (
            <Loader2
              className={cn(
                "animate-spin motion-reduce:animate-none",
                size === "sm" ? "size-3.5" : "size-4",
              )}
            />
          ) : playing ? (
            <Pause
              size={iconSize}
              strokeWidth={2}
              className="fill-current"
            />
          ) : (
            <Play
              size={iconSize}
              strokeWidth={2}
              className="translate-x-[0.5px] fill-current"
            />
          )}
        </Button>
      ) : null}

      <div
        ref={trackRef}
        role="slider"
        tabIndex={scrubDisabled ? -1 : 0}
        aria-label={progressLabel}
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration)}
        aria-valuenow={Math.round(safeTime)}
        aria-valuetext={`${formatDuration(safeTime) ?? "0:00"} / ${
          safeDuration > 0 ? (formatDuration(safeDuration) ?? "--:--") : "--:--"
        }`}
        aria-disabled={scrubDisabled}
        onPointerDown={(event) => {
          if (scrubDisabled) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          handlePointerSeek(event.clientX);
        }}
        onPointerMove={(event) => {
          if (scrubDisabled || dragFraction === null) return;
          handlePointerSeek(event.clientX);
        }}
        onPointerUp={() => setDragFraction(null)}
        onPointerCancel={() => setDragFraction(null)}
        onLostPointerCapture={() => setDragFraction(null)}
        onKeyDown={(event) => {
          if (scrubDisabled || event.nativeEvent.isComposing) return;
          const step = event.shiftKey ? 10 : 5;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            stepSeek(step);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            stepSeek(-step);
          } else if (event.key === "Home") {
            event.preventDefault();
            seekToFraction(0);
          } else if (event.key === "End") {
            event.preventDefault();
            seekToFraction(1);
          } else if (event.key === " ") {
            event.preventDefault();
            onTogglePlay?.();
          }
        }}
        className={cn(
          "group relative flex min-w-0 flex-1 cursor-pointer touch-none items-center overflow-hidden rounded-md px-1 select-none",
          size === "sm" ? "h-7 gap-[2px]" : "h-9 gap-[3px]",
          waveClassName,
          scrubDisabled && "cursor-default opacity-50",
        )}
      >
        {peaks.map((amp, index) => {
          const barPos = (index + 0.5) / barCount;
          const isPlayed = barPos <= progress;
          const isCurrent = playing && !reducedMotion && index === activeIndex;
          const clampedAmp = Math.min(1, Math.max(0.16, amp));
          const pulseBoost = isCurrent
            ? Math.min(1, clampedAmp + 0.14)
            : clampedAmp;
          return (
            <span
              key={index}
              aria-hidden="true"
              style={{
                transform: `scaleY(${pulseBoost.toFixed(3)})`,
                transformOrigin: "center",
              }}
              className={cn(
                "h-full flex-1 rounded-full transition-[background-color,transform] duration-150 ease-out",
                size === "sm" ? "min-w-[1.5px]" : "min-w-[2px]",
                isPlayed
                  ? "bg-foreground"
                  : "bg-foreground/20 group-hover:bg-foreground/40",
              )}
            />
          );
        })}
      </div>

      {showTime ? (
        <span
          className={cn(
            "shrink-0 tabular-nums text-muted-foreground",
            size === "sm" ? "text-[11px]" : "text-xs",
          )}
        >
          {formatDuration(safeTime) ?? "0:00"}
          {size === "md" || safeDuration > 0 ? (
            <>
              {" / "}
              {safeDuration > 0 ? (formatDuration(safeDuration) ?? "--:--") : "--:--"}
            </>
          ) : null}
        </span>
      ) : null}

      <div className="flex shrink-0 items-center gap-1">
        {showSpeed ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={speedLabel}
            className={cn(
              "h-8 min-w-[44px] rounded-lg px-1.5 text-xs font-medium tabular-nums text-muted-foreground",
              "hover:text-foreground",
            )}
            onPress={onCycleRate}
          >
            {rate}×
          </Button>
        ) : null}
        {showMute ? (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={muteLabel}
            className="size-8 rounded-lg text-muted-foreground hover:text-foreground"
            onPress={onToggleMute}
          >
            {muted ? (
              <VolumeX size={iconSize} strokeWidth={2} />
            ) : (
              <Volume2 size={iconSize} strokeWidth={2} />
            )}
          </Button>
        ) : null}
      </div>
    </div>
  );
}