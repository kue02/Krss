/**
 * 只读分享链接（issue #26）的类型契约。
 * 字段与后端 `/api/share-links` 响应一一对应；不出现 any。
 */

/** 分享目标：保存筛选视图，或文件夹。 */
export type ShareTargetType = "view" | "folder";

export interface ShareLink {
  id: string;
  token: string;
  targetType: ShareTargetType;
  targetId: string;
  targetName: string;
  /** 目标（视图 / 文件夹）已被删除 */
  targetMissing: boolean;
  /** 网页版只读页是否开放；JSON / Atom 不受此开关影响 */
  webEnabled: boolean;
  /** RFC3339；缺省 = 永不过期 */
  expiresAt?: string;
  expired: boolean;
  createdAt: string;
}

export interface CreateShareLinkPayload {
  targetType: ShareTargetType;
  targetId: string;
  webEnabled: boolean;
  expiresAt?: string | null;
}
