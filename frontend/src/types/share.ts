/**
 * 只读分享链接（issue #26）的类型契约。
 * 字段与后端 `/api/share-links` 响应一一对应；不出现 any。
 */

/** 分享目标：内置视图 / 订阅文件夹 / 智能文件夹（保存的筛选视图）/ 一组订阅。 */
export type ShareTargetType = "view" | "folder" | "smart_folder" | "feeds";

export interface ShareLink {
  id: string;
  token: string;
  targetType: ShareTargetType;
  /** view 为 "0"；feeds 为 "0" 或 ""；folder/smart_folder 为其 id */
  targetId: string;
  /** view 的内置视图 key（article/picture/notification/social/video/podcast/recommended），其它类型 "" */
  targetKey: string;
  /** feeds 目标时为订阅 id 字符串数组，其它 [] */
  feedIds: string[];
  targetName: string;
  /** 目标（视图 / 文件夹 / 订阅）已被删除 */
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
  /** folder / smart_folder 传 id；view / feeds 可省略 */
  targetId?: string;
  /** view 传内置视图 key */
  targetKey?: string;
  /** feeds 传订阅 id 数组 */
  feedIds?: string[];
  webEnabled: boolean;
  expiresAt?: string | null;
}
