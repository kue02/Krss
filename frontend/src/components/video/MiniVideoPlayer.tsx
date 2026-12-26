import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { Loader2, Minus, Pause, Play, Plus, X } from "lucide-react";
import { Button, Slider } from "@heroui/react";
import { cn } from "@/lib/utils";
import { resolveMpdBaseUrls } from "@/lib/mpd-base-url";
import { formatDuration } from "@/components/video/video-duration";
import {
  MINI_VIDEO_WIDTH_CLASS,
  readMiniVideoSize,
  stepMiniVideoSize,
  writeMiniVideoSize,
  type MiniVideoSize,
} from "@/components/video/mini-video-size";
import { useVideoPlayerStore } from "@/stores/video-player-store";
import { usePodcastPlayerStore } from "@/stores/podcast-player-store";

// DASH（B 站登录后 >720P）走 Video.js 官方 dash-video；懒加载，只有 DASH 会话才把 dash.js 打进 chunk。
const LazyDashVideo = lazy(() =>
  import("@videojs/react/media/dash-video").then((mod) => ({
    default: mod.DashVideo,
  })),
);

/**
 * 全局视频悬浮小窗：详情页离开后，接管正在手动点播的视频继续播放，跟随到任意视图。
 *
 * 位置与层级：
 * - 桌面端：右下角浮动卡片（16:9 小窗 + 进度条 + 控制条）；
 * - 移动端：右下角，底栏与播客迷你条之上；两者同时存在时小窗被顶到播客条上方，不遮挡。
 *
 * 尺寸：sm / md / lg 三档（`mini-video-size.ts`，localStorage 持久化），画面右上角
 * 缩小 / 放大按钮切换；放大只向上生长，底边锚点不动，不遮底栏 / 播客条。
 *
 * 进度条：画面下方独立一行——可拖动 HeroUI Slider（明显填充 + 圆形滑块，移动端 24px
 * 触控轨道）+ 左右当前 / 总时长。
 *
 * 只有 `video-player-store` 里 `floating=true` 才渲染；详情正打开同一视频时小窗已让位、不挂载。
 *
 * 结构约束：媒体元素（`<video>` / DashVideo）、进度条、控制按钮都不在 `<button>` 内——
 * 避免非法嵌套交互元素、拖进度时误触发跳详情。回详情由「画面区点击」与「标题按钮」两条独立路径触发。
 */
export function MiniVideoPlayer() {
  const { t } = useTranslation();
  const [, navigate] = useLocation();

  const session = useVideoPlayerStore((s) => s.session);
  const floating = useVideoPlayerStore((s) => s.floating);
  const playing = useVideoPlayerStore((s) => s.playing);
  const buffering = useVideoPlayerStore((s) => s.buffering);
  const currentTime = useVideoPlayerStore((s) => s.currentTime);
  const duration = useVideoPlayerStore((s) => s.duration);
  const reportPlay = useVideoPlayerStore((s) => s.reportPlay);
  const reportPause = useVideoPlayerStore((s) => s.reportPause);
  const reportBuffering = useVideoPlayerStore((s) => s.reportBuffering);
  const reportVolume = useVideoPlayerStore((s) => s.reportVolume);
  const muted = useVideoPlayerStore((s) => s.muted);
  const volume = useVideoPlayerStore((s) => s.volume);
  const reportTimeUpdate = useVideoPlayerStore((s) => s.reportTimeUpdate);
  const reportEnded = useVideoPlayerStore((s) => s.reportEnded);
  const close = useVideoPlayerStore((s) => s.close);

  // 播客迷你条在场时，小窗要让到它上方，避免互相遮挡。
  const podcastTrack = usePodcastPlayerStore((s) => s.track);

  // 尺寸档位：首次渲染读持久化值，切换时写回（下次升起小窗沿用）。
  const [miniSize, setMiniSize] = useState<MiniVideoSize>(() =>
    readMiniVideoSize(),
  );
  const adjustSize = useCallback((delta: -1 | 1) => {
    setMiniSize((current) => {
      const next = stepMiniVideoSize(current, delta);
      if (next !== current) writeMiniVideoSize(next);
      return next;
    });
  }, []);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  // 回调 ref 同步成 state：DashVideo 走 Suspense，节点挂载晚于首次 effect，
  // 用 state 触发续播 effect 在节点挂上时重跑一次。
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const setVideoRef = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setVideoEl(node);
  }, []);

  const sessionId = session?.entryId ?? null;
  const resumeAt = session?.resumeAt ?? 0;
  const isDash = session?.kind === "bili-dash";

  // DASH：把会话里携带的原始 MPD 文本重建为 blob URL。BaseURL 仍是站内相对路径，
  // 补上当前 origin 绝对化；会话切换 / 卸载时 revoke 旧 blob。
  const dashUrlRef = useRef<string | undefined>(undefined);
  const [dashUrl, setDashUrl] = useState<string | undefined>(undefined);
  const mpd = session?.mpd;
  useEffect(() => {
    if (!isDash || !mpd) return;
    const xml = resolveMpdBaseUrls(mpd, window.location.origin);
    const url = URL.createObjectURL(
      new Blob([xml], { type: "application/dash+xml" }),
    );
    dashUrlRef.current = url;
    // blob 是随会话创建/撤销的外部资源，URL 必须进 state 喂给媒体元素
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDashUrl(url);
    return () => {
      if (dashUrlRef.current) {
        URL.revokeObjectURL(dashUrlRef.current);
        dashUrlRef.current = undefined;
      }
    };
  }, [isDash, mpd, sessionId]);

  // 小窗升起 / 切换会话：回到记录的续播位置并继续播放。
  useEffect(() => {
    if (!floating || !sessionId) return;
    const video = videoRef.current;
    if (!video) return;
    const start = () => {
      if (resumeAt > 0) {
        try {
          video.currentTime = resumeAt;
        } catch {
          // 元数据未到：忽略，timeupdate 会跟上来
        }
      }
      const result = video.play();
      if (result && typeof result.catch === "function") {
        result.catch(() => {
          // 自动播放被拒：保持暂停态，等用户在小窗点播放
        });
      }
    };
    if (video.readyState >= 1) start();
    else video.addEventListener("loadedmetadata", start, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", start);
    };
  }, [floating, sessionId, resumeAt, videoEl]);

  // 继承详情播放器的静音态 / 音量：节点挂上或切换会话后应用一次；小窗自身改动由
  // onVolumeChange 回写 store，避免接管后音量 / 静音与详情不一致。
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.muted = muted;
      video.volume = volume;
    } catch {
      // 元素状态暂不可写时静默忽略
    }
  }, [videoEl, sessionId, muted, volume]);

  if (!session || !floating) return null;

  const totalDuration = duration > 0 ? duration : 0;
  const max = totalDuration > 0 ? totalDuration : 1;
  const value = Math.max(0, Math.min(currentTime, max));

  const openDetail = () => {
    navigate(`/all/${session.entryId}?type=video`);
  };

  const handleOpenKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openDetail();
    }
  };

  const handleToggle = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      const result = video.play();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } else {
      video.pause();
    }
  };

  const handleSeek = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.max(
      0,
      Math.min(seconds, totalDuration > 0 ? totalDuration : seconds),
    );
    try {
      video.currentTime = target;
    } catch {
      return;
    }
    reportTimeUpdate(target, totalDuration);
  };

  const hasPodcastBar = Boolean(podcastTrack);

  const mediaEvents = {
    onPlay: reportPlay,
    onPause: reportPause,
    onWaiting: () => reportBuffering(true),
    onPlaying: () => reportBuffering(false),
    onTimeUpdate: (event: { currentTarget: HTMLVideoElement }) =>
      reportTimeUpdate(
        event.currentTarget.currentTime,
        event.currentTarget.duration,
      ),
    onVolumeChange: (event: { currentTarget: HTMLVideoElement }) =>
      reportVolume(event.currentTarget.muted, event.currentTarget.volume),
    onEnded: reportEnded,
  };

  return (
    <div
      data-testid="mini-video-player"
      className={cn(
        "pointer-events-none fixed right-2 z-50 flex flex-col gap-1.5",
        // 移动端：底栏 + 播客迷你条之上
        "bottom-[calc(var(--mobile-tab-bar-h)+env(safe-area-inset-bottom)+0.5rem)]",
        hasPodcastBar &&
          "bottom-[calc(var(--mobile-tab-bar-h)+env(safe-area-inset-bottom)+4.75rem)]",
        // 桌面端：收在正文区右下角，不压侧栏
        "md:bottom-2 md:right-2",
      )}
    >
      <div
        data-mini-size={miniSize}
        className={cn(
          "pointer-events-auto relative max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-border/60 bg-card shadow-nf",
          MINI_VIDEO_WIDTH_CLASS[miniSize],
        )}
      >
        {/* 尺寸按钮：叠在画面右上角（独立于画面点击层，点按不触发回详情） */}
        <div
          className="absolute right-1.5 top-1.5 z-20 flex items-center gap-1"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("video.mini_shrink")}
            isDisabled={miniSize === "sm"}
            className="size-9 min-w-0 rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/75 data-[disabled]:opacity-40 sm:size-8"
            onPress={() => adjustSize(-1)}
          >
            <Minus className="size-4" />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("video.mini_enlarge")}
            isDisabled={miniSize === "lg"}
            className="size-9 min-w-0 rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/75 data-[disabled]:opacity-40 sm:size-8"
            onPress={() => adjustSize(1)}
          >
            <Plus className="size-4" />
          </Button>
        </div>

        {/* 画面区：纯 div（非 button），点击回详情；媒体元素与进度条都不在任何按钮内 */}
        <div
          role="button"
          tabIndex={0}
          onClick={openDetail}
          onKeyDown={handleOpenKeyDown}
          title={t("video.mini_open_detail")}
          aria-label={t("video.mini_open_detail")}
          className="relative block aspect-video w-full cursor-pointer bg-black"
        >
          {isDash ? (
            <Suspense fallback={null}>
              <LazyDashVideo
                ref={setVideoRef}
                src={dashUrl}
                poster={session.poster}
                playsInline
                preload="auto"
                {...mediaEvents}
                className="size-full object-contain"
              />
            </Suspense>
          ) : (
            <video
              ref={setVideoRef}
              src={session.src}
              poster={session.poster}
              playsInline
              preload="auto"
              {...mediaEvents}
              className="size-full object-contain"
            />
          )}
        </div>

        {/* 进度条 + 时间：画面下方独立一行，不叠在画面上；可拖动、键盘可达 */}
        <div
          className="px-2 pt-1.5"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <Slider
            className="min-w-0 gap-0"
            style={{ gridTemplateRows: "0 auto" }}
            minValue={0}
            maxValue={max}
            step={1}
            value={value}
            aria-label={t("video.mini_progress")}
            onChange={(next) => {
              const seconds = Array.isArray(next) ? next[0] : next;
              if (typeof seconds === "number") handleSeek(seconds);
            }}
          >
            <Slider.Track className="h-6 border-x-0 bg-transparent sm:h-5">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-secondary"
              />
              <Slider.Fill className="top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-primary" />
              <Slider.Thumb className="top-1/2 size-4 rounded-full border-2 border-primary bg-background shadow-[0_1px_3px_rgba(0,0,0,0.2)] [&::after]:hidden sm:size-3.5" />
            </Slider.Track>
          </Slider>
          <div className="mt-0.5 flex items-center justify-between text-[11px] leading-none tabular-nums text-muted-foreground">
            <span data-testid="mini-video-current-time">
              {formatDuration(currentTime) ?? "0:00"}
            </span>
            <span data-testid="mini-video-total-time">
              {totalDuration > 0
                ? (formatDuration(totalDuration) ?? "--:--")
                : "--:--"}
            </span>
          </div>
        </div>

        {/* 底部控制条 */}
        <div className="flex items-center gap-1 px-2 py-1.5">
          <Button
            isIconOnly
            size="sm"
            variant="primary"
            aria-label={playing ? t("video.mini_pause") : t("video.mini_play")}
            className="size-9 shrink-0 rounded-full sm:size-8"
            onPress={handleToggle}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {buffering && playing ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : playing ? (
              <Pause className="size-4 fill-current" />
            ) : (
              <Play className="size-4 fill-current" />
            )}
          </Button>

          {/* 标题行：独立的回详情按钮，键盘可达 */}
          <button
            type="button"
            onClick={openDetail}
            onKeyDown={handleOpenKeyDown}
            title={t("video.mini_open_detail")}
            className="flex min-w-0 flex-1 flex-col leading-tight text-left"
          >
            <span className="truncate text-xs font-medium text-foreground">
              {session.title}
            </span>
            <span className="mt-0.5 truncate text-[10px] text-muted-foreground">
              {session.feedTitle}
            </span>
          </button>

          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("video.mini_close")}
            className="size-9 shrink-0 rounded-full text-muted-foreground sm:size-8"
            onPress={close}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
