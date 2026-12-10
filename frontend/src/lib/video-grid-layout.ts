/**
 * 视频视图网格布局（issue #11）：把「每行视频数」与「卡片宽度上限」两个设置
 * 映射成固定的 Tailwind 类名。
 *
 * 为什么单独放 lib：
 * - `useUISettings` 需要这里的类型与列数归一化（存储/同步时收窄脏值）；
 * - `VideoGrid` 需要用这里的类名渲染网格；
 * - `AppearanceSettings` 需要用这里的档位列表生成选择器；
 * 三处共用同一份定义，避免各写一套导致档位对不上。
 *
 * 类名必须是**字面量**（不能拼字符串），否则 Tailwind v4 的 JIT 扫描不到、不生成样式。
 */

/** 每行视频数可选档位（宽屏 ≥1024px 生效）；小于 lg 的屏幕走 1/2 列的响应式兜底。 */
export const VIDEO_COLUMN_OPTIONS = [2, 3, 4, 5, 6] as const;

/** 卡片宽度上限（作用在网格容器的 max-width 上，从而限制单卡宽度）。 */
export type VideoCardMaxWidth = "none" | "w1200" | "w1440" | "w1680";

/** 宽度上限档位，顺序即选择器里的顺序。 */
export const VIDEO_CARD_MAX_WIDTH_OPTIONS: readonly VideoCardMaxWidth[] = [
  "none",
  "w1200",
  "w1440",
  "w1680",
] as const;

/** 每行视频数的合法区间（默认 4 = 改版前 xl 档宽屏观感）。 */
export const VIDEO_COLUMNS_MIN = 2;
export const VIDEO_COLUMNS_MAX = 6;
export const VIDEO_COLUMNS_DEFAULT = 4;

/** 把任意输入夹进合法档位并取整；非有限数回落到默认 4。 */
export function normalizeVideoColumns(value: number): number {
  if (!Number.isFinite(value)) return VIDEO_COLUMNS_DEFAULT;
  const rounded = Math.round(value);
  return Math.min(VIDEO_COLUMNS_MAX, Math.max(VIDEO_COLUMNS_MIN, rounded));
}

const COLUMN_CLASS: Record<number, string> = {
  2: "lg:grid-cols-2",
  3: "lg:grid-cols-3",
  // 4 = 改版前默认观感：旧版是 `lg:grid-cols-3 xl:grid-cols-4`，
  // 保留这段过渡，避免 1024–1279px 由 3 列变 4 列（否则「默认 4 = 保持现状」在该宽度带不成立）。
  4: "lg:grid-cols-3 xl:grid-cols-4",
  5: "lg:grid-cols-5",
  6: "lg:grid-cols-6",
};

const MAX_WIDTH_CLASS: Record<VideoCardMaxWidth, string> = {
  none: "",
  w1200: "max-w-[1200px]",
  w1440: "max-w-[1440px]",
  w1680: "max-w-[1680px]",
};

/** 每行视频数 → 宽屏列数类名（始终返回合法类名）。 */
export function videoGridColumnClass(columns: number): string {
  return COLUMN_CLASS[normalizeVideoColumns(columns)] ?? COLUMN_CLASS[VIDEO_COLUMNS_DEFAULT]!;
}

/** 宽度上限档位 → 容器 max-width 类名（none 返回空串 = 铺满）。 */
export function videoGridMaxWidthClass(preset: VideoCardMaxWidth): string {
  return MAX_WIDTH_CLASS[preset] ?? "";
}
