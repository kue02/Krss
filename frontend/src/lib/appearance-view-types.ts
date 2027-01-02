import type { ContentType } from "@/types/api";
import type { AppearanceViewType } from "@/types/settings";

/** 新装/没保存过外观配置时的分类视图顺序（推荐、全部、收藏与内容类型平级，默认收藏在最末、全部紧邻其上）。 */
export const DEFAULT_APPEARANCE_VIEW_TYPES: AppearanceViewType[] = [
  "recommended",
  "article",
  "social",
  "picture",
  "video",
  "podcast",
  "notification",
  "allview",
  "favorites",
];

const CONTENT_TYPES: ContentType[] = [
  "article",
  "picture",
  "notification",
  "social",
  "video",
  "podcast",
];

export function isContentType(value: string): value is ContentType {
  return (CONTENT_TYPES as string[]).includes(value);
}

export function isAppearanceViewType(value: string): value is AppearanceViewType {
  return (
    value === "favorites" ||
    value === "recommended" ||
    value === "allview" ||
    isContentType(value)
  );
}

/** 过滤非法值、去重；空结果回退默认顺序（与后端 defaultAppearanceContentTypes 对应）。 */
export function normalizeAppearanceViewTypes(
  values?: readonly string[] | null,
): AppearanceViewType[] {
  if (!values || values.length === 0) return [...DEFAULT_APPEARANCE_VIEW_TYPES];
  const seen = new Set<string>();
  const out: AppearanceViewType[] = [];
  for (const item of values) {
    if (!isAppearanceViewType(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : [...DEFAULT_APPEARANCE_VIEW_TYPES];
}

/** 只保留合法视图类型并去重，不补默认、不改顺序（与后端 normalizeAppearanceViewOrder 对应）。 */
export function normalizeAppearanceViewOrder(
  values?: readonly string[] | null,
): AppearanceViewType[] {
  if (!values || values.length === 0) return [];
  const seen = new Set<string>();
  const out: AppearanceViewType[] = [];
  for (const item of values) {
    if (!isAppearanceViewType(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 把「可见顺序 contentTypes + 完整顺序 viewOrder（含隐藏项）」合成规范完整顺序：
 *   - viewOrder 先补齐缺失视图类型（按默认顺序追加到末尾）；
 *   - 新可见集合里的隐藏项保留在 viewOrder 中的原槽位；
 *   - 其余空槽位按 visible 的可见顺序依次填入；
 *   - 最后按默认顺序补齐缺失的视图类型（与后端 reconcileAppearanceViewOrder 同一规则）。
 */
export function resolveAppearanceViewOrder(
  visibleViewTypes: readonly AppearanceViewType[],
  viewOrder?: readonly string[] | null,
): AppearanceViewType[] {
  const visible = normalizeAppearanceViewTypes(visibleViewTypes);
  const visibleSet = new Set<AppearanceViewType>(visible);
  const stored = normalizeAppearanceViewOrder(viewOrder);
  const present = new Set<AppearanceViewType>(stored);
  for (const type of DEFAULT_APPEARANCE_VIEW_TYPES) {
    if (!present.has(type)) {
      stored.push(type);
      present.add(type);
    }
  }
  const order: AppearanceViewType[] = [];
  let nextVisible = 0;
  for (const slot of stored) {
    if (!visibleSet.has(slot)) {
      order.push(slot);
      continue;
    }
    if (nextVisible < visible.length) {
      const type = visible[nextVisible];
      if (type) order.push(type);
      nextVisible += 1;
    }
  }
  for (; nextVisible < visible.length; nextVisible += 1) {
    const type = visible[nextVisible];
    if (type) order.push(type);
  }
  return order;
}

/** 拆出内容类型时排除收藏、推荐与全部（三者是混排/聚合视图，不是订阅类型）。 */
export function contentTypesFromViewTypes(
  viewTypes: readonly AppearanceViewType[],
): ContentType[] {
  return viewTypes.filter(
    (item): item is ContentType =>
      item !== "favorites" && item !== "recommended" && item !== "allview",
  );
}
