import type { TFunction } from "i18next";
import type { ContentType } from "@/types/api";
import type { ShareLink, ShareTargetType } from "@/types/share";
import { contentTypeMeta, recommendedMeta } from "@/lib/content-type-meta";

/**
 * 只读分享链接（issue #26）共用的纯函数：公开端点 URL、目标类型 / 名称的本地化解析、
 * 有效期格式化。设置页管理段与全局分享对话框共用，避免两份口径漂移。
 */

/** 内置视图目标 key 的展示顺序：文章 / 图片 / 通知 / 社交 / 视频 / 播客 / 推荐 */
export const SHARE_VIEW_KEYS = [
  "article",
  "picture",
  "notification",
  "social",
  "video",
  "podcast",
  "recommended",
] as const;

export type ShareViewKey = (typeof SHARE_VIEW_KEYS)[number];

/** 公开端点：网页版 / JSON / Atom（与后端 `/share/:token` 路由一致） */
function origin(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}

export function shareWebURL(token: string): string {
  return `${origin()}/share/${token}`;
}

export function shareJSONURL(token: string): string {
  return `${origin()}/share/${token}/json`;
}

export function shareAtomURL(token: string): string {
  return `${origin()}/share/${token}/feed.xml`;
}

/** 视图 key → i18n 文案键；取不到返回 undefined（调用方回落 targetName）。 */
export function viewLabelKey(key: string): string | undefined {
  if (key === recommendedMeta.type) return recommendedMeta.labelKey;
  return contentTypeMeta[key as ContentType]?.labelKey;
}

/** 分享目标的展示名：view 按 targetKey 本地化，其它类型直接用后端返回的 targetName。 */
export function resolveShareLinkName(
  link: Pick<ShareLink, "targetType" | "targetKey" | "targetName" | "token">,
  t: TFunction,
): string {
  if (link.targetType === "view" && link.targetKey) {
    const labelKey = viewLabelKey(link.targetKey);
    if (labelKey) return t(labelKey);
  }
  return link.targetName || link.token;
}

/** 分享目标的类型小标签：视图 / 文件夹 / 智能文件夹 / 订阅（N 个）。 */
export function resolveShareTargetTypeLabel(
  link: Pick<ShareLink, "targetType" | "feedIds">,
  t: TFunction,
): string {
  switch (link.targetType) {
    case "view":
      return t("data_control.share_links_target_view");
    case "folder":
      return t("data_control.share_links_target_folder");
    case "smart_folder":
      return t("data_control.share_links_target_smart_folder");
    case "feeds":
      return t("data_control.share_links_target_feeds", {
        count: link.feedIds?.length ?? 0,
      });
  }
}

/** 预设目标（全局对话框唤起时带入的范围），与创建 payload 的字段一一对应。 */
export interface ShareDialogPreset {
  targetType: ShareTargetType;
  targetId?: string;
  targetKey?: string;
  feedIds?: string[];
  targetName: string;
}

/** RFC3339 → `YYYY/MM/DD HH:mm`；非法值返回空串。 */
export function formatShareDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 提取错误原文：跨 realm（测试 mock / 双包）下 `err instanceof Error` 可能失效，
 * 这里直接读 `.message` 属性；都取不到再回落兜底文案。
 */
export function shareErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "object" && err !== null) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  if (typeof err === "string" && err) return err;
  return fallback;
}
