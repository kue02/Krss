import { afterEach, describe, expect, it, vi } from "vitest";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("@/api", () => ({
  ApiError: class ApiError extends Error {},
  request: requestMock,
}));

import {
  fetchPlugins,
  removeInstalledPluginBundle,
  setPluginEnabled,
  uninstallPlugin,
} from "./api";
import {
  getPluginCatalogSnapshot,
  setPluginCatalogSnapshot,
} from "./plugin-catalog-store";
import type { PluginMeta } from "./types";

const META: PluginMeta = {
  id: "paper-screen",
  name: "纸感屏幕",
  description: "",
  version: "1.0.0",
  builtin: false,
  transport: "http",
  enabled: true,
  permissions: ["screen.write"],
  actions: [],
  sections: [],
};

afterEach(() => {
  setPluginCatalogSnapshot(undefined);
  requestMock.mockReset();
});

describe("插件清单接口同步目录快照", () => {
  it("setPluginEnabled 返回的整份清单立即写入目录快照", async () => {
    requestMock.mockResolvedValue({
      plugins: [{ ...META, enabled: false }],
    });
    const list = await setPluginEnabled("paper-screen", false);
    expect(list[0]?.enabled).toBe(false);
    expect(getPluginCatalogSnapshot()?.[0]).toMatchObject({
      id: "paper-screen",
      enabled: false,
    });
  });

  it("uninstallPlugin 返回的整份清单立即写入目录快照（插件消失）", async () => {
    setPluginCatalogSnapshot([META]);
    requestMock.mockResolvedValue({ plugins: [] });
    await uninstallPlugin("paper-screen");
    expect(getPluginCatalogSnapshot()).toEqual([]);
  });

  it("慢的 fetchPlugins 晚到不覆盖刚回来的启停清单", async () => {
    let resolveFetch: (value: unknown) => void = () => {};
    requestMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    requestMock.mockResolvedValueOnce({ plugins: [{ ...META, enabled: false }] });

    const slowFetch = fetchPlugins();
    await setPluginEnabled("paper-screen", false);
    expect(getPluginCatalogSnapshot()?.[0]?.enabled).toBe(false);

    resolveFetch({ plugins: [{ ...META, enabled: true }] });
    const staleList = await slowFetch;
    expect(staleList[0]?.enabled).toBe(true);
    expect(getPluginCatalogSnapshot()?.[0]?.enabled).toBe(false);
  });

  it("移除包响应缺 plugins 时不清空目录快照", async () => {
    setPluginCatalogSnapshot([META]);
    requestMock.mockResolvedValue({ plugins: null, failed: [] });
    const result = await removeInstalledPluginBundle("bundle", true);
    expect(result.plugins).toEqual([]);
    expect(getPluginCatalogSnapshot()).toEqual([META]);
  });
});
