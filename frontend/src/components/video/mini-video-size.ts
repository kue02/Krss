/**
 * 视频小窗尺寸档位（桌面 / 移动共用，持久化到 localStorage）。
 *
 * 三档：sm（紧凑）/ md（默认）/ lg（放大）。移动端宽度也封顶 `100vw - 1rem`，
 * 高度随 16:9 画面 + 进度条 + 控制条自然增长；小窗仍锚定在底栏 / 播客迷你条上方，
 * 放大不会遮住底栏或播客条（只向上生长）。
 */
export type MiniVideoSize = "sm" | "md" | "lg";

export const MINI_VIDEO_SIZE_STORAGE_KEY = "krss.video.mini.size";

export const MINI_VIDEO_SIZE_ORDER: readonly MiniVideoSize[] = [
  "sm",
  "md",
  "lg",
];

/** 各档位宽度类：小屏（手机默认）/ sm 断点 / md 断点（桌面）。 */
export const MINI_VIDEO_WIDTH_CLASS: Record<MiniVideoSize, string> = {
  sm: "w-[150px] sm:w-[200px] md:w-[220px]",
  md: "w-[180px] sm:w-[240px] md:w-[280px]",
  lg: "w-[240px] sm:w-[320px] md:w-[380px]",
};

export function isMiniVideoSize(value: unknown): value is MiniVideoSize {
  return value === "sm" || value === "md" || value === "lg";
}

/** 读取已保存档位；localStorage 不可用 / 值非法时回退默认 md。 */
export function readMiniVideoSize(): MiniVideoSize {
  try {
    const raw = window.localStorage.getItem(MINI_VIDEO_SIZE_STORAGE_KEY);
    if (isMiniVideoSize(raw)) return raw;
  } catch {
    // 隐私模式 / 禁用存储：回退默认档位
  }
  return "md";
}

export function writeMiniVideoSize(size: MiniVideoSize): void {
  try {
    window.localStorage.setItem(MINI_VIDEO_SIZE_STORAGE_KEY, size);
  } catch {
    // 写不进去不阻塞缩放
  }
}

/** 在档位序列里移动 delta 步（-1 缩小 / +1 放大），越界夹到端点。 */
export function stepMiniVideoSize(
  size: MiniVideoSize,
  delta: -1 | 1,
): MiniVideoSize {
  const index = MINI_VIDEO_SIZE_ORDER.indexOf(size);
  const next = Math.min(
    MINI_VIDEO_SIZE_ORDER.length - 1,
    Math.max(0, index + delta),
  );
  return MINI_VIDEO_SIZE_ORDER[next] ?? size;
}