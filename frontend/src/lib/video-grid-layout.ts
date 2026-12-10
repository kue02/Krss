/**
 * 视频视图网格布局（issue #11）：把「每行几列」与「视频区最大宽度」
 * 两个设置映射成固定的 Tailwind 类名。
 *
 * 方案：`auto`（默认）+ 列数直选 2/3/4/5/6。
 * - auto = 原视频视图自适应：sm 2 / lg 3 / xl 4，卡片铺满列宽；
 * - 固定列数：每列轨道给单卡设上限 `minmax(0, 360px)`，窗口再宽单卡也不超过 360px；
 * - 固定少列（尤其 2 列）时网格用 `justify-center` 居中，不铺满整屏 —— 见下方「为什么不是 1fr」。
 *
 * 为什么不用 `repeat(N, minmax(0, 1fr))` 铺满：
 * - 1fr 会让列宽跟着容器无限拉伸，2 列时两张卡被拉成整屏宽（用户实测后否掉的正是这个）；
 * - 给轨道设 360px 上限后，宽屏上多出来的空间必须显式收拢，否则会全堆到右侧留一条怪缝，
 *   所以配 `justify-center` 把剩余空间两侧均分、整块网格居中。
 *
 * 为什么单独放 lib：
 * - `useUISettings` 需要这里的类型与取值校验（存储/同步时收窄脏值）；
 * - `VideoGrid` 需要用这里的类名渲染网格；
 * - `AppearanceSettings` 需要用这里的列数列表生成选择器；
 * 三处共用同一份定义，避免各写一套导致取值对不上。
 *
 * 类名必须是**字面量**（不能拼字符串 `repeat(${n},...)`），否则 Tailwind v4 的 JIT 扫描不到、
 * 不会生成对应样式 —— 下面 2 到 6 每个值都写死一条。
 */

/** 每行视频列数：`auto` = 按原视频视图的宽度断点自适应，或 2 / 3 / 4 / 5 / 6 直选。 */
export type VideoColumns = "auto" | 2 | 3 | 4 | 5 | 6;

/** 可选列数，顺序即选择器里的顺序；auto 放在最前，保持原版默认观感。 */
export const VIDEO_COLUMNS_OPTIONS: readonly VideoColumns[] = [
  "auto",
  2,
  3,
  4,
  5,
  6,
] as const;

export const VIDEO_COLUMNS_DEFAULT: VideoColumns = "auto";

/** 跨设备同步回来 / 本地存的脏值归一：认不得的列数一律回落默认 auto。 */
export function normalizeVideoColumns(value: unknown): VideoColumns {
  if (value === "auto") return "auto";
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isInteger(n) && n >= 2 && n <= 6
    ? (n as VideoColumns)
    : VIDEO_COLUMNS_DEFAULT;
}

/**
 * 列数 → 网格列模板类名（字面量，Tailwind 能扫描到）。
 * - auto 走原版响应式断点，不设单卡上限；
 * - 固定列数每列轨道上限 360px，窗口再宽单卡也不超过 360px；
 * - 固定列数的 `justify-center` 让列宽封顶后剩余空间两侧均分，少列（尤其 2 列）时整块网格居中，
 *   而不是铺满整屏把卡片拉宽；基础类只保留 `grid-cols-1`。
 */
const COLUMNS_CLASS: Record<VideoColumns, string> = {
  // auto：原视频视图的自适应行为（sm 2 / lg 3 / xl 4），卡片铺满列宽，不套 360px 上限。
  auto: "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
  2: "sm:grid-cols-[repeat(2,minmax(0,360px))] sm:justify-center lg:grid-cols-[repeat(2,minmax(0,360px))] lg:justify-center",
  3: "sm:grid-cols-[repeat(2,minmax(0,360px))] sm:justify-center lg:grid-cols-[repeat(3,minmax(0,360px))] lg:justify-center",
  4: "sm:grid-cols-[repeat(2,minmax(0,360px))] sm:justify-center lg:grid-cols-[repeat(4,minmax(0,360px))] lg:justify-center",
  5: "sm:grid-cols-[repeat(2,minmax(0,360px))] sm:justify-center lg:grid-cols-[repeat(5,minmax(0,360px))] lg:justify-center",
  6: "sm:grid-cols-[repeat(2,minmax(0,360px))] sm:justify-center lg:grid-cols-[repeat(6,minmax(0,360px))] lg:justify-center",
};

/** 列数 → 宽屏网格类名（非法值先归一，始终返回合法类名，不会返回 undefined）。 */
export function videoGridColumnsClass(columns: VideoColumns): string {
  return COLUMNS_CLASS[normalizeVideoColumns(columns)];
}

/** 视频区最大宽度（作用在网格容器的 max-width 上，不改变单卡大小）。 */
export type VideoCardMaxWidth = "none" | "w1200" | "w1440" | "w1680";

/** 视频区最大宽度档位，顺序即选择器里的顺序。 */
export const VIDEO_CARD_MAX_WIDTH_OPTIONS: readonly VideoCardMaxWidth[] = [
  "none",
  "w1200",
  "w1440",
  "w1680",
] as const;

const MAX_WIDTH_CLASS: Record<VideoCardMaxWidth, string> = {
  none: "",
  w1200: "max-w-[1200px]",
  w1440: "max-w-[1440px]",
  w1680: "max-w-[1680px]",
};

/** 视频区最大宽度档位 → 容器 max-width 类名（none 返回空串 = 铺满）。 */
export function videoGridMaxWidthClass(preset: VideoCardMaxWidth): string {
  return MAX_WIDTH_CLASS[preset] ?? "";
}
