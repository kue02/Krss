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

type ParsedVersion = { nums: number[]; pre: string[] };

function parseVersion(raw?: string): ParsedVersion {
  let v = (raw ?? "").trim().replace(/^v/i, "");
  const plus = v.indexOf("+");
  if (plus >= 0) v = v.slice(0, plus);
  let pre: string[] = [];
  const dash = v.indexOf("-");
  if (dash >= 0) {
    const suffix = v.slice(dash + 1);
    if (suffix) pre = suffix.split(".");
    v = v.slice(0, dash);
  }
  const nums = v.split(".").map((part) => {
    const match = /^[0-9]+/.exec(part);
    if (!match) return 0;
    const n = Number.parseInt(match[0], 10);
    return Number.isFinite(n) ? n : 0;
  });
  return { nums, pre };
}

function parsePreNumber(s: string): bigint | null {
  if (!/^[0-9]+$/.test(s)) return null;
  try {
    return BigInt(s);
  } catch {
    return null;
  }
}

function comparePreIdent(a: string, b: string): number {
  const an = parsePreNumber(a);
  const bn = parsePreNumber(b);
  if (an !== null && bn !== null) {
    if (an === bn) return 0;
    return an > bn ? 1 : -1;
  }
  if (an !== null) return -1;
  if (bn !== null) return 1;
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

/**
 * SemVer 2.0 版本号比较，与后端 internal/selfupdate.CompareVersions 同口径：
 * 忽略 v/V 前缀与 +build，主.次.修订缺段补 0；同号正式版 > 预发布版；
 * 预发布段按 . 分段，数字段低于非数字段，ASCII 字典序，前缀相同时段数多者更大。
 */
export function compareVersions(a?: string, b?: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const preLen = Math.min(pa.pre.length, pb.pre.length);
  for (let i = 0; i < preLen; i += 1) {
    const c = comparePreIdent(pa.pre[i] ?? "", pb.pre[i] ?? "");
    if (c !== 0) return c;
  }
  if (pa.pre.length === pb.pre.length) return 0;
  return pa.pre.length < pb.pre.length ? -1 : 1;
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
      // 已装版本不满足要求：只有市场版本本身满足 minVersion 且比已装新时才给出更新动作。
      if (
        plugin &&
        isVersionAtLeast(plugin.version, member.minVersion) &&
        compareVersions(plugin.version, installedVersion) > 0
      ) {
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