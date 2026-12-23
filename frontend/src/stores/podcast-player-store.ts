import { create } from "zustand";
import { getPodcastProgress, savePodcastProgress } from "@/api";
import { queryClient } from "@/lib/queryClient";
import { getProxiedAudioUrl, getProxiedImageUrl } from "@/lib/image-proxy";
import { apiUrl } from "@/lib/server-url";
import type {
  Entry,
  Feed,
  PodcastProgressResponse,
} from "@/types/api";

/**
 * 播客全局播放器（issue #13）。
 *
 * 全应用只有一个 HTMLAudioElement：详情页的大播放器与底部迷你播放条
 * 都只是这份 state 的两个视图，所以切换视图/关详情不会打断播放。
 * 收听进度按集（entryId）存服务端 `podcast_progress`，同时乐观写入
 * react-query 的 ["podcastProgress"] 缓存，列表进度条实时跟着走。
 */

const TRACK_STORAGE_KEY = "krss.podcast.lastTrack";
const RATE_STORAGE_KEY = "krss.podcast.rate";
const SAVE_INTERVAL_MS = 10_000;
const SEEK_SAVE_DEBOUNCE_MS = 600;

export const PODCAST_RATES = [0.8, 1, 1.25, 1.5, 1.75, 2] as const;
export const PODCAST_SLEEP_OPTIONS = [15, 30, 45, 60] as const;

export interface PodcastTrack {
  entryId: string;
  feedId: string;
  title: string;
  feedTitle: string;
  coverUrl?: string;
  /** 已走 /api/proxy/image 的音频代理地址 */
  audioUrl: string;
  /** RSS 给的海报时长（秒）；真实时长以 audio.duration 为准 */
  duration: number;
  publishedAt?: string;
}

interface PodcastPlayerState {
  track: PodcastTrack | null;
  playing: boolean;
  buffering: boolean;
  /** 已播放秒数（当前音频；未加载音频时为恢复点） */
  currentTime: number;
  /** 音频总时长（秒）；未知为 0 */
  duration: number;
  rate: number;
  error: string | null;
  /** 定时关闭：剩余秒数；null = 未开启 */
  sleepRemainingSeconds: number | null;

  /** 应用启动调一次：建 audio 元素、恢复上次那集（暂停态） */
  init: () => void;
  /** 播放某一集；同一集时等价于继续播放 */
  playEntry: (entry: Entry, feed?: Feed | null) => void;
  toggle: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  seekBy: (delta: number) => void;
  setRate: (rate: number) => void;
  cycleRate: () => void;
  /** 设置定时关闭（分钟）；传 null 关闭 */
  setSleepTimer: (minutes: number | null) => void;
  retry: () => void;
  close: () => void;
}

let audioEl: HTMLAudioElement | null = null;
let lastSavedAt = 0;
let seekSaveTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTicker: ReturnType<typeof setInterval> | null = null;
let resumeAt: number | null = null;
let sourceTrackId: string | null = null;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 忽略持久化失败
  }
}

function loadCachedProgress(): Record<string, { position: number; duration: number }> {
  const cached = queryClient.getQueryData<PodcastProgressResponse>([
    "podcastProgress",
  ]);
  return cached?.progress ?? {};
}

function patchProgressCache(
  entryId: string,
  position: number,
  duration: number,
): void {
  queryClient.setQueryData<PodcastProgressResponse>(
    ["podcastProgress"],
    (old) => ({
      progress: {
        ...(old?.progress ?? {}),
        [entryId]: {
          entryId,
          position,
          duration,
          updatedAt: new Date().toISOString(),
        },
      },
    }),
  );
}

/** 一集是否已听完：进度到达 98% 或距结尾不足 5 秒 */
export function isPodcastCompleted(
  position: number,
  duration: number,
): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (position <= 0) return false;
  return position >= duration - 5 || position / duration >= 0.98;
}

/** 列表 / 详情用的展示进度：正在播的那集用实时位置覆盖服务端进度 */
export function useDisplayedProgress(
  entryId: string,
  progressMap?: Record<string, { position: number; duration: number }>,
): { position: number; duration: number; completed: boolean } {
  const track = usePodcastPlayerStore((s) => s.track);
  const liveTime = usePodcastPlayerStore((s) => s.currentTime);
  const liveDuration = usePodcastPlayerStore((s) => s.duration);
  const saved = progressMap?.[entryId];
  if (track?.entryId === entryId) {
    const duration = liveDuration > 0 ? liveDuration : (saved?.duration ?? 0);
    const position = liveTime;
    return {
      position,
      duration,
      completed: isPodcastCompleted(position, duration),
    };
  }
  const position = saved?.position ?? 0;
  const duration = saved?.duration ?? 0;
  return { position, duration, completed: isPodcastCompleted(position, duration) };
}

function buildTrack(entry: Entry, feed?: Feed | null): PodcastTrack | null {
  if (!entry.enclosureUrl) return null;
  const coverSource = entry.thumbnailUrl
    ? getProxiedImageUrl(entry.thumbnailUrl, entry.url ?? undefined)
    : feed?.iconPath
      ? apiUrl(`/icons/${feed.iconPath}`)
      : undefined;
  return {
    entryId: entry.id,
    feedId: entry.feedId,
    title: entry.title?.trim() || feed?.title || "",
    feedTitle: feed?.title?.trim() || "",
    coverUrl: coverSource,
    audioUrl: getProxiedAudioUrl(entry.enclosureUrl, entry.url ?? undefined),
    duration: entry.durationSeconds ?? 0,
    publishedAt: entry.publishedAt,
  };
}

function syncMediaSession(track: PodcastTrack | null, playing: boolean): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    if (!track) {
      navigator.mediaSession.metadata = null;
      return;
    }
    if (typeof MediaMetadata !== "undefined") {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.feedTitle,
        album: track.feedTitle,
        artwork: track.coverUrl
          ? [{ src: track.coverUrl, sizes: "512x512" }]
          : [],
      });
    }
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  } catch {
    // 某些 WebView 不支持 MediaMetadata，忽略
  }
}

function clearSleepTicker(): void {
  if (sleepTicker !== null) {
    clearInterval(sleepTicker);
    sleepTicker = null;
  }
}

function saveProgress(force: boolean): void {
  const state = usePodcastPlayerStore.getState();
  const track = state.track;
  if (!track) return;
  const now = Date.now();
  if (!force && now - lastSavedAt < SAVE_INTERVAL_MS) return;
  const position = Math.max(0, state.currentTime);
  const duration =
    state.duration > 0 ? state.duration : Math.max(track.duration, 0);
  lastSavedAt = now;
  patchProgressCache(track.entryId, position, duration);
  void savePodcastProgress(track.entryId, position, duration).catch(() => {
    // 进度保存失败不打断播放；下一次 timeupdate/pause 会重试
  });
}

function scheduleSaveAfterSeek(): void {
  if (seekSaveTimer !== null) clearTimeout(seekSaveTimer);
  seekSaveTimer = setTimeout(() => {
    seekSaveTimer = null;
    saveProgress(true);
  }, SEEK_SAVE_DEBOUNCE_MS);
}

function ensureAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") {
    return null;
  }
  if (audioEl) return audioEl;
  const el = new Audio();
  el.preload = "metadata";
  audioEl = el;

  el.addEventListener("loadedmetadata", () => {
    const state = usePodcastPlayerStore.getState();
    const dur = Number.isFinite(el.duration) ? el.duration : 0;
    if (dur > 0) {
      usePodcastPlayerStore.setState({ duration: dur });
    }
    if (resumeAt !== null) {
      const clamped = Math.max(
        0,
        Math.min(resumeAt, dur > 0 ? dur - 1 : resumeAt),
      );
      try {
        el.currentTime = clamped;
      } catch {
        // 少数浏览器在 metadata 前不允许设 currentTime
      }
      usePodcastPlayerStore.setState({ currentTime: clamped });
      resumeAt = null;
    }
    void state;
  });
  el.addEventListener("durationchange", () => {
    if (Number.isFinite(el.duration) && el.duration > 0) {
      usePodcastPlayerStore.setState({ duration: el.duration });
    }
  });
  el.addEventListener("timeupdate", () => {
    usePodcastPlayerStore.setState({ currentTime: el.currentTime });
    saveProgress(false);
  });
  el.addEventListener("play", () => {
    usePodcastPlayerStore.setState({ playing: true, error: null });
    const track = usePodcastPlayerStore.getState().track;
    syncMediaSession(track, true);
  });
  el.addEventListener("pause", () => {
    usePodcastPlayerStore.setState({ playing: false });
    const track = usePodcastPlayerStore.getState().track;
    syncMediaSession(track, false);
    if (!el.ended) saveProgress(true);
  });
  el.addEventListener("waiting", () => {
    usePodcastPlayerStore.setState({ buffering: true });
  });
  el.addEventListener("playing", () => {
    usePodcastPlayerStore.setState({ buffering: false });
  });
  el.addEventListener("canplay", () => {
    usePodcastPlayerStore.setState({ buffering: false });
  });
  el.addEventListener("error", () => {
    usePodcastPlayerStore.setState({
      playing: false,
      buffering: false,
      error: "playback",
    });
  });
  el.addEventListener("ended", () => {
    const state = usePodcastPlayerStore.getState();
    const duration = state.duration > 0 ? state.duration : el.duration;
    usePodcastPlayerStore.setState({
      playing: false,
      currentTime: duration > 0 ? duration : el.currentTime,
    });
    // 听完：位置记到结尾（列表显示「已听完」），下次点播放从 0 开始
    lastSavedAt = 0;
    saveProgress(true);
    if (state.sleepRemainingSeconds !== null) {
      state.setSleepTimer(null);
    }
  });

  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.setActionHandler("play", () =>
        usePodcastPlayerStore.getState().toggle(),
      );
      navigator.mediaSession.setActionHandler("pause", () =>
        usePodcastPlayerStore.getState().pause(),
      );
      navigator.mediaSession.setActionHandler("seekbackward", (details) =>
        usePodcastPlayerStore.getState().seekBy(-(details.seekOffset ?? 15)),
      );
      navigator.mediaSession.setActionHandler("seekforward", (details) =>
        usePodcastPlayerStore.getState().seekBy(details.seekOffset ?? 15),
      );
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") {
          usePodcastPlayerStore.getState().seek(details.seekTime);
        }
      });
    } catch {
      // 个别动作不支持，忽略
    }
  }
  return el;
}

/** 把某集挂到 audio 上；返回音频元素（失败返回 null） */
function attachTrack(track: PodcastTrack, startAt: number): HTMLAudioElement | null {
  const el = ensureAudio();
  if (!el) return null;
  sourceTrackId = track.entryId;
  resumeAt = startAt > 0 ? startAt : null;
  el.src = track.audioUrl;
  el.playbackRate = usePodcastPlayerStore.getState().rate;
  el.load();
  return el;
}

export const usePodcastPlayerStore = create<PodcastPlayerState>((set, get) => ({
  track: null,
  playing: false,
  buffering: false,
  currentTime: 0,
  duration: 0,
  rate: 1,
  error: null,
  sleepRemainingSeconds: null,

  init: () => {
    const el = ensureAudio();
    if (!el) return;
    const savedRate = Number(readStorage(RATE_STORAGE_KEY));
    if (
      Number.isFinite(savedRate) &&
      (PODCAST_RATES as readonly number[]).includes(savedRate)
    ) {
      set({ rate: savedRate });
      el.playbackRate = savedRate;
    }
    if (get().track) return;
    const raw = readStorage(TRACK_STORAGE_KEY);
    if (!raw) return;
    try {
      const track = JSON.parse(raw) as PodcastTrack;
      if (!track?.entryId || !track.audioUrl) return;
      const saved = loadCachedProgress()[track.entryId];
      set({
        track,
        currentTime: saved?.position ?? 0,
        duration: saved?.duration || track.duration || 0,
        playing: false,
      });
      syncMediaSession(track, false);
      // localStorage 只记住了「上次听哪一集」；真正的进度在服务端，拉回来补上
      void getPodcastProgress()
        .then((data) => {
          queryClient.setQueryData(["podcastProgress"], data);
          const cur = get().track;
          if (!cur || cur.entryId !== track.entryId) return;
          if (get().playing || sourceTrackId === cur.entryId) return;
          const fresh = data.progress?.[cur.entryId];
          if (!fresh || isPodcastCompleted(fresh.position, fresh.duration)) return;
          set({
            currentTime: fresh.position,
            duration: fresh.duration || cur.duration || 0,
          });
        })
        .catch(() => {
          // 进度接口失败时退回本地缓存（通常为 0）
        });
    } catch {
      // 坏数据直接忽略
    }
  },

  playEntry: (entry, feed) => {
    const existing = get().track;
    if (existing?.entryId === entry.id) {
      get().toggle();
      return;
    }
    const track = buildTrack(entry, feed);
    if (!track) return;
    // 切集前先把上一集进度落盘
    saveProgress(true);
    const saved = loadCachedProgress()[track.entryId];
    const resume =
      saved && !isPodcastCompleted(saved.position, saved.duration)
        ? saved.position
        : 0;
    set({
      track,
      playing: false,
      buffering: true,
      error: null,
      currentTime: resume,
      duration: saved?.duration || track.duration || 0,
    });
    writeStorage(TRACK_STORAGE_KEY, JSON.stringify(track));
    syncMediaSession(track, false);
    const el = attachTrack(track, resume);
    if (!el) {
      set({ buffering: false, error: "playback" });
      return;
    }
    el.play().catch(() => {
      // 自动播放被拒 / 加载失败：以 audio error 事件为准，这里只兜底解锁状态
      set({ playing: false, buffering: false });
    });
    // 服务端进度可能比本地缓存新（换设备）：后台对一次，仅在尚未开播时应用
    void getPodcastProgress()
      .then((data) => {
        queryClient.setQueryData(["podcastProgress"], data);
        const current = get().track;
        if (current?.entryId !== track.entryId) return;
        if (get().playing || get().currentTime > 0.5) return;
        const fresh = data.progress?.[track.entryId];
        if (!fresh || isPodcastCompleted(fresh.position, fresh.duration)) return;
        if (Math.abs(fresh.position - (get().currentTime || 0)) < 3) return;
        try {
          if (audioEl && sourceTrackId === track.entryId) {
            audioEl.currentTime = fresh.position;
            set({ currentTime: fresh.position });
          }
        } catch {
          // 忽略
        }
      })
      .catch(() => {
        // 进度接口失败不影响播放
      });
  },

  toggle: () => {
    const { track, playing } = get();
    if (!track) return;
    const el = ensureAudio();
    if (!el) return;
    if (playing) {
      el.pause();
      return;
    }
    if (sourceTrackId !== track.entryId || !el.src) {
      const saved = loadCachedProgress()[track.entryId];
      const resume =
        saved && !isPodcastCompleted(saved.position, saved.duration)
          ? saved.position
          : get().currentTime > 0 &&
              !isPodcastCompleted(get().currentTime, get().duration)
            ? get().currentTime
            : 0;
      set({ error: null, buffering: true });
      const attached = attachTrack(track, resume);
      if (!attached) {
        set({ buffering: false, error: "playback" });
        return;
      }
    }
    set({ error: null });
    el.play().catch(() => {
      set({ playing: false, buffering: false });
    });
  },

  pause: () => {
    audioEl?.pause();
  },

  seek: (seconds) => {
    const { duration } = get();
    const el = audioEl;
    if (!el) return;
    const max = duration > 0 ? duration : seconds;
    const target = Math.max(0, Math.min(seconds, max));
    try {
      el.currentTime = target;
    } catch {
      return;
    }
    set({ currentTime: target });
    scheduleSaveAfterSeek();
  },

  seekBy: (delta) => {
    const { currentTime, track } = get();
    if (!track) return;
    get().seek(currentTime + delta);
  },

  setRate: (rate) => {
    if (!Number.isFinite(rate) || rate <= 0) return;
    set({ rate });
    if (audioEl) audioEl.playbackRate = rate;
    writeStorage(RATE_STORAGE_KEY, String(rate));
  },

  cycleRate: () => {
    const current = get().rate;
    const index = (PODCAST_RATES as readonly number[]).indexOf(current);
    const next = PODCAST_RATES[(index + 1) % PODCAST_RATES.length];
    get().setRate(next ?? 1);
  },

  setSleepTimer: (minutes) => {
    clearSleepTicker();
    if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
      set({ sleepRemainingSeconds: null });
      return;
    }
    let remaining = Math.round(minutes * 60);
    set({ sleepRemainingSeconds: remaining });
    sleepTicker = setInterval(() => {
      const current = get().sleepRemainingSeconds;
      if (current === null) {
        clearSleepTicker();
        return;
      }
      remaining = current - 1;
      if (remaining <= 0) {
        clearSleepTicker();
        set({ sleepRemainingSeconds: null });
        audioEl?.pause();
        return;
      }
      set({ sleepRemainingSeconds: remaining });
    }, 1000);
  },

  retry: () => {
    const { track, playing } = get();
    if (!track) return;
    set({ error: null, buffering: true });
    const resume = get().currentTime > 0 ? get().currentTime : 0;
    const el = attachTrack(track, resume);
    if (!el) {
      set({ buffering: false, error: "playback" });
      return;
    }
    if (playing) {
      el.play().catch(() => set({ playing: false, buffering: false }));
    }
  },

  close: () => {
    saveProgress(true);
    if (seekSaveTimer !== null) {
      clearTimeout(seekSaveTimer);
      seekSaveTimer = null;
    }
    clearSleepTicker();
    if (audioEl) {
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
    }
    sourceTrackId = null;
    resumeAt = null;
    writeStorage(TRACK_STORAGE_KEY, null);
    syncMediaSession(null, false);
    set({
      track: null,
      playing: false,
      buffering: false,
      currentTime: 0,
      duration: 0,
      error: null,
      sleepRemainingSeconds: null,
    });
  },
}));