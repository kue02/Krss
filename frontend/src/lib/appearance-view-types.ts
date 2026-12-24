import type { ContentType } from "@/types/api";
import type { AppearanceViewType } from "@/types/settings";

/** 新装/没保存过外观配置时的分类视图顺序（收藏与内容类型平级，默认放在最后）。 */
export const DEFAULT_APPEARANCE_VIEW_TYPES: AppearanceViewType[] = [
  "article",
  "picture",
  "notification",
  "social",
  "video",
  "podcast",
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
  return value === "favorites" || isContentType(value);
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

export function contentTypesFromViewTypes(
  viewTypes: readonly AppearanceViewType[],
): ContentType[] {
  return viewTypes.filter((item): item is ContentType => item !== "favorites");
}
