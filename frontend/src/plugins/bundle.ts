import type { MarketBundleMember, MarketPlugin } from "@/plugins/api";
import type { PluginMeta } from "@/plugins/types";

/** 插件包成员的解析结果：市场插件条目 + 本机安装态 + 可执行动作。 */
export type BundleMemberResolution = {
  member: MarketBundleMember;
  /** 按 id 在市场里解析到的插件条目；来源里没有则为 null */
  plugin: MarketPlugin | null;
  /** 是否已安装（本机清单优先，市场状态兜底） */
  installed: boolean;
  installedVersion?: string;
  /** 已装但低于插件包要求的 minVersion，且市场有更新的版本可装 */
  needsUpdate: boolean;
  /** 不可安装的原因：missing = 来源未配置；minVersion = 没有满足最低版本的市场版本；
   * notInstallable = 市场条目没有当前平台可安装的包（如社区仓库条目） */
  unavailable?: "missing" | "minVersion" | "notInstallable";
  /** 现在可以点安装 / 更新 */
  installable: boolean;
};

/** 按点分段比较版本号（非数字段按 0 处理；与后端 compareVersions 口径一致）。 */
export function compareVersions(a?: string, b?: string): number {
  const parts = (v?: string): number[] =>
    (v ?? "")
      .trim()
      .replace(/^v/i, "")
      .split(".")
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parts(a);
  const pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** 版本是否满足最低要求（没有 minVersion = 不限制；没有版本号 = 不满足）。 */
export function isVersionAtLeast(version?: string, minVersion?: string): boolean {
  if (!minVersion) return true;
  if (!version) return false;
  return compareVersions(version, minVersion) >= 0;
}

/**
 * 解析插件包的成员状态：成员按 id 在市场插件条目里解析，找不到 = 来源未配置。
 * - 已装且满足 minVersion：已安装（不自动更新）；
 * - 已装但低于 minVersion 且市场有更高版本：needsUpdate（可点更新）；
 * - 未装且市场版本满足 minVersion：installable；
 * - 未装但找不到条目 / 市场版本不够：unavailable。
 */
export function resolveBundleMembers(
  bundle: MarketPlugin,
  marketPlugins: Map<string, MarketPlugin>,
  installed: Map<string, PluginMeta>,
): BundleMemberResolution[] {
  return (bundle.plugins ?? []).map((member) => {
    const plugin = marketPlugins.get(member.id) ?? null;
    const local = installed.get(member.id);
    const installedVersion = local?.version ?? plugin?.installedVersion;
    const isInstalled = local !== undefined || Boolean(plugin?.installed);
    if (isInstalled) {
      if (isVersionAtLeast(installedVersion, member.minVersion)) {
        return {
          member,
          plugin,
          installed: true,
          installedVersion,
          needsUpdate: false,
          installable: false,
        };
      }
      // 已装版本不满足要求：只有市场有更新的版本时才给出更新动作。
      if (plugin && compareVersions(plugin.version, installedVersion) > 0) {
        return {
          member,
          plugin,
          installed: true,
          installedVersion,
          needsUpdate: true,
          installable: true,
        };
      }
      return {
        member,
        plugin,
        installed: true,
        installedVersion,
        needsUpdate: false,
        unavailable: "minVersion",
        installable: false,
      };
    }
    if (!plugin) {
      return {
        member,
        plugin: null,
        installed: false,
        needsUpdate: false,
        unavailable: "missing",
        installable: false,
      };
    }
    if (Object.keys(plugin.platforms ?? {}).length === 0) {
      return {
        member,
        plugin,
        installed: false,
        needsUpdate: false,
        unavailable: "notInstallable",
        installable: false,
      };
    }
    if (!isVersionAtLeast(plugin.version, member.minVersion)) {
      return {
        member,
        plugin,
        installed: false,
        needsUpdate: false,
        unavailable: "minVersion",
        installable: false,
      };
    }
    return {
      member,
      plugin,
      installed: false,
      needsUpdate: false,
      installable: true,
    };
  });
}

/** 插件包卡片的已装进度：已装人数 / 总成员数（含不可解析成员，避免进度虚高）。 */
export function bundleProgress(resolutions: BundleMemberResolution[]): {
  done: number;
  total: number;
  pending: BundleMemberResolution[];
  allInstalled: boolean;
} {
  const total = resolutions.length;
  const isDone = (r: BundleMemberResolution) =>
    r.installed && !r.needsUpdate && !r.unavailable;
  const done = resolutions.filter(isDone).length;
  const pending = resolutions.filter((r) => r.installable);
  return {
    done,
    total,
    pending,
    allInstalled: total > 0 && resolutions.every(isDone),
  };
}