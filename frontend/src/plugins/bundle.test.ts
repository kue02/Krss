import { describe, expect, it } from "vitest";
import type { MarketPlugin } from "@/plugins/api";
import type { PluginMeta } from "@/plugins/types";
import {
  bundleProgress,
  compareVersions,
  isVersionAtLeast,
  resolveBundleMembers,
} from "./bundle";

function pluginMeta(id: string, version = "0.1.0"): PluginMeta {
  return {
    id,
    name: id,
    description: "",
    version,
    builtin: false,
    transport: "http",
    enabled: false,
    actions: [],
    sections: [],
  };
}

function marketPlugin(id: string, overrides: Partial<MarketPlugin> = {}): MarketPlugin {
  return {
    id,
    kind: "plugin",
    name: id,
    description: "",
    version: "1.0.0",
    platforms: {
      "darwin-arm64": { url: "https://x", sha256: "a", size: 1 },
    },
    installed: false,
    updateAvailable: false,
    ...overrides,
  };
}

function bundle(ids: string[], minVersion?: string): MarketPlugin {
  return {
    id: "bundle",
    kind: "bundle",
    name: "Pack",
    description: "",
    version: "",
    platforms: {},
    installed: false,
    updateAvailable: false,
    plugins: ids.map((id) => ({ id, ...(minVersion ? { minVersion } : {}) })),
  };
}

describe("compareVersions", () => {
  it("按点分段比较，补齐缺失段", () => {
    expect(compareVersions("1.4.9", "1.4.8")).toBe(1);
    expect(compareVersions("1.4", "1.4.0")).toBe(0);
    expect(compareVersions("v0.0.2", "0.0.1")).toBe(1);
    expect(compareVersions("0.9.0", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-beta")).toBe(1);
    expect(compareVersions("1.0.0+build.5", "1.0.0+build.9")).toBe(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.11")).toBe(-1);
    expect(compareVersions("v1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
  });

  it("isVersionAtLeast 缺省 minVersion 不限制，缺版本号不满足", () => {
    expect(isVersionAtLeast("0.0.1", undefined)).toBe(true);
    expect(isVersionAtLeast(undefined, undefined)).toBe(true);
    expect(isVersionAtLeast(undefined, "0.0.1")).toBe(false);
    expect(isVersionAtLeast("0.0.1", "0.0.1")).toBe(true);
    expect(isVersionAtLeast("0.0.1", "0.0.2")).toBe(false);
  });
});

describe("resolveBundleMembers", () => {
  it("区分已装、缺来源、版本不足与可安装", () => {
    const market = new Map([
      ["bili", marketPlugin("bili")],
      ["youtube", marketPlugin("youtube", { version: "0.0.1" })],
    ]);
    const installed = new Map([["bili", pluginMeta("bili", "1.0.0")]]);
    const resolutions = resolveBundleMembers(
      bundle(["bili", "missing", "youtube"]),
      market,
      installed,
    );
    expect(resolutions[0]).toMatchObject({
      installed: true,
      installedVersion: "1.0.0",
      installable: false,
      needsUpdate: false,
    });
    expect(resolutions[1]).toMatchObject({
      installed: false,
      unavailable: "missing",
      installable: false,
    });
    expect(resolutions[2]).toMatchObject({
      installed: false,
      installable: true,
    });

    const minRes = resolveBundleMembers(
      bundle(["youtube"], "1.0.0"),
      market,
      installed,
    )[0];
    expect(minRes).toMatchObject({
      unavailable: "minVersion",
      installable: false,
    });
  });

  it("已装但低于 minVersion：市场有更新版本可更新，没有则不可安装", () => {
    const installed = new Map([["bili", pluginMeta("bili", "0.1.0")]]);
    const updatable = resolveBundleMembers(
      bundle(["bili"], "0.2.0"),
      new Map([["bili", marketPlugin("bili", { version: "0.2.0", installed: true, installedVersion: "0.1.0", updateAvailable: true })]]),
      installed,
    )[0];
    expect(updatable).toMatchObject({
      installed: true,
      installedVersion: "0.1.0",
      needsUpdate: true,
      installable: true,
    });

    const stuck = resolveBundleMembers(
      bundle(["bili"], "0.2.0"),
      new Map([["bili", marketPlugin("bili", { version: "0.1.0", installed: true, installedVersion: "0.1.0" })]]),
      installed,
    )[0];
    expect(stuck).toMatchObject({
      installed: true,
      needsUpdate: false,
      unavailable: "minVersion",
      installable: false,
    });

    const marketBelowMin = resolveBundleMembers(
      bundle(["bili"], "0.2.0"),
      new Map([["bili", marketPlugin("bili", { version: "0.1.5", installed: true, installedVersion: "0.1.0" })]]),
      installed,
    )[0];
    expect(marketBelowMin).toMatchObject({
      installed: true,
      needsUpdate: false,
      unavailable: "minVersion",
      installable: false,
    });
  });

  it("市场状态兜底：本地清单没有但市场标了 installed 也算已装", () => {
    const resolutions = resolveBundleMembers(
      bundle(["bili"]),
      new Map([["bili", marketPlugin("bili", { installed: true, installedVersion: "1.0.0" })]]),
      new Map(),
    );
    expect(resolutions[0]).toMatchObject({
      installed: true,
      installable: false,
    });
  });

  it("市场条目没有可安装平台包（如社区条目）标为不可一键安装", () => {
    const resolutions = resolveBundleMembers(
      bundle(["alice/krss-plugin-foo"]),
      new Map([
        [
          "alice/krss-plugin-foo",
          marketPlugin("alice/krss-plugin-foo", {
            tier: "community",
            platforms: {},
          }),
        ],
      ]),
      new Map(),
    );
    expect(resolutions[0]).toMatchObject({
      installed: false,
      unavailable: "notInstallable",
      installable: false,
    });
  });

  it("bundleProgress 只把可安装项计入 pending，全部已装才算完成", () => {
    const resolutions = resolveBundleMembers(
      bundle(["bili"]),
      new Map([["bili", marketPlugin("bili")]]),
      new Map(),
    );
    expect(bundleProgress(resolutions)).toMatchObject({
      done: 0,
      total: 1,
      pending: [resolutions[0]],
      allInstalled: false,
    });

    const missing = resolveBundleMembers(
      bundle(["missing"]),
      new Map(),
      new Map(),
    );
    expect(bundleProgress(missing)).toMatchObject({
      done: 0,
      total: 1,
      pending: [],
      allInstalled: false,
    });

    // 已装但低于 minVersion 且无更新：不可用，不能算作已完成，也不能算「全部已安装」。
    const belowMin = resolveBundleMembers(
      bundle(["bili"], "0.2.0"),
      new Map([
        [
          "bili",
          marketPlugin("bili", {
            version: "0.1.0",
            installed: true,
            installedVersion: "0.1.0",
          }),
        ],
      ]),
      new Map([["bili", pluginMeta("bili", "0.1.0")]]),
    );
    expect(bundleProgress(belowMin)).toMatchObject({
      done: 0,
      total: 1,
      pending: [],
      allInstalled: false,
    });
  });
});