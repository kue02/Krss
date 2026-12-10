/**
 * 视频视图网格布局（issue #11）：把「卡片大小」与「视频区最大宽度」两个设置
 * 映射成固定的 Tailwind 类名。
 *
 * 为什么不按「每行几个」：
 * - 列数直接决定 1fr 轨道宽度，列数越少单卡越宽；用户实测 2 列时卡片被拉成整屏宽。
 * - 改成以单卡宽度为基准（Feedly Density 的思路）：每档只给单卡最大宽度与最多列数，
 *   宽屏上卡片不会超过上限，窗口变窄时列数按断点收敛，不会出现两张巨卡。
 *
 * 为什么单独放 lib：
 * - `useUISettings` 需要这里的类型与档位校验（存储/同步时收窄脏值）；
 * - `VideoGrid` 需要用这里的类名渲染网格；
 * - `AppearanceSettings` 需要用这里的档位列表生成选择器；
 * 三处共用同一份定义，避免各写一套导致档位对不上。
 *
 * 类名必须是**字面量**（不能拼字符串），否则 Tailwind v4 的 JIT 扫描不到、不生成样式。
 */

/** 卡片大小档位：控制单卡最大宽度与最多列数（lg / xl 断点内收敛）。 */
export type VideoCardSize = "compact" | "standard" | "large";

/** 卡片大小档位，顺序即选择器里的顺序。 */
export const VIDEO_CARD_SIZE_OPTIONS: readonly VideoCardSize[] = [
  "compact",
  "standard",
  "large",
] as const;

export const VIDEO_CARD_SIZE_DEFAULT: VideoCardSize = "standard";

/** 跨设备同步回来的脏值归一：认不得的档位一律回落默认。 */
export function normalizeVideoCardSize(value: unknown): VideoCardSize {
  return typeof value === "string" &&
    (VIDEO_CARD_SIZE_OPTIONS as readonly string[]).includes(value)
    ? (value as VideoCardSize)
    : VIDEO_CARD_SIZE_DEFAULT;
}

/** 旧「每行视频数」→ 新卡片大小：按原来常见的宽屏列数给人一个接近的观感。 */
export function legacyVideoColumnsToCardSize(value: unknown): VideoCardSize {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return VIDEO_CARD_SIZE_DEFAULT;
  }
  if (value <= 3) return "large";
  if (value === 4) return "standard";
  return "compact";
}

/**
 * 档位 → lg 及以上屏幕的列模板类名。
 * - 每档固定列数区间，并给单卡最大宽度（320/380/460px）：窗口再宽也不会把卡片拉宽；
 * - 列数在 lg / xl 两档间收敛（小 4→5、中 3→4、大 3），和改版前的断点习惯一致；
 * - `justify-center` 让宽屏上列宽封顶后剩余的空间两侧均分，不在右侧留怪缝；
 * - lg 以下仍由 `grid-cols-1 sm:grid-cols-2` 兜底。
 */
const CARD_SIZE_CLASS: Record<VideoCardSize, string> = {
  compact:
    "lg:grid-cols-[repeat(4,minmax(0,320px))] xl:grid-cols-[repeat(5,minmax(0,320px))] lg:justify-center",
  standard:
    "lg:grid-cols-[repeat(3,minmax(0,380px))] xl:grid-cols-[repeat(4,minmax(0,380px))] lg:justify-center",
  large:
    "lg:grid-cols-[repeat(3,minmax(0,460px))] lg:justify-center",
};

/** 卡片大小 → 宽屏网格类名（始终返回合法类名）。 */
export function videoGridSizeClass(size: VideoCardSize): string {
  return CARD_SIZE_CLASS[normalizeVideoCardSize(size)];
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
