import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

vi.mock("./api", () => ({ fetchPluginGrants: vi.fn() }));

import { useAuthStore } from "@/stores/auth-store";
import { fetchPluginGrants } from "./api";
import { emptyGrants, type PluginGrants } from "./grants";
import { notifyPluginGrantsChanged } from "./grant-events";
import { setPluginCatalogSnapshot } from "./plugin-catalog-store";
import type { PluginMeta } from "./types";
import { useHostEffectOwnerActive } from "./useHostEffectOwnerActive";

const grantsMock = vi.mocked(fetchPluginGrants);

function plugin(overrides: Partial<PluginMeta> & { id: string }): PluginMeta {
  return {
    name: overrides.id,
    description: "",
    version: "1.0.0",
    builtin: false,
    transport: "http",
    enabled: true,
    permissions: ["screen.write"],
    actions: [],
    sections: [],
    ...overrides,
  };
}

function grantsFor(id: string, granted: boolean, builtin = false): PluginGrants {
  const grants = emptyGrants(id);
  grants.builtin = builtin;
  grants.capabilities = ["screen.write"];
  grants.declared = ["screen.write"];
  grants.granted = granted ? ["screen.write"] : [];
  grants.capabilityEntries = [
    { value: "screen.write", granted, source: granted ? "user" : null },
  ];
  return grants;
}

beforeEach(() => {
  grantsMock.mockReset();
  useAuthStore.setState({ state: "authenticated" });
  setPluginCatalogSnapshot(undefined);
});

afterEach(() => {
  act(() => setPluginCatalogSnapshot(undefined));
});

describe("useHostEffectOwnerActive", () => {
  it("owner 插件已启用且授权 → 生效", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    grantsMock.mockResolvedValue(grantsFor("paper-screen", true));
    const { result } = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    await waitFor(() => expect(result.current).toBe(true));
    expect(grantsMock).toHaveBeenCalledWith("paper-screen");
  });

  it("owner 插件停用 / 卸载 / 未载入目录 → 立即不生效，且不查授权", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen", enabled: false })]);
    const disabled = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    expect(disabled.result.current).toBe(false);
    disabled.unmount();

    setPluginCatalogSnapshot([plugin({ id: "other" })]);
    const missing = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    expect(missing.result.current).toBe(false);
    missing.unmount();

    setPluginCatalogSnapshot(undefined);
    const loading = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    expect(loading.result.current).toBe(false);
    expect(grantsMock).not.toHaveBeenCalled();
  });

  it("owner 插件未授权 / 查授权失败 → 不生效", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    grantsMock.mockResolvedValueOnce(grantsFor("paper-screen", false));
    const denied = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    await waitFor(() => expect(grantsMock).toHaveBeenCalledTimes(1));
    expect(denied.result.current).toBe(false);
    denied.unmount();

    grantsMock.mockRejectedValueOnce(new Error("network"));
    const failed = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    await waitFor(() => expect(grantsMock).toHaveBeenCalledTimes(2));
    expect(failed.result.current).toBe(false);
  });

  it("授权变更事件后重查：撤权立即失效，重新授权恢复", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    grantsMock
      .mockResolvedValueOnce(grantsFor("paper-screen", true))
      .mockResolvedValueOnce(grantsFor("paper-screen", false))
      .mockResolvedValueOnce(grantsFor("paper-screen", true));
    const { result } = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write"),
    );
    await waitFor(() => expect(result.current).toBe(true));

    act(() => notifyPluginGrantsChanged("paper-screen"));
    await waitFor(() => expect(result.current).toBe(false));

    act(() => notifyPluginGrantsChanged("paper-screen"));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("内置插件视为已授权，不发授权请求", async () => {
    setPluginCatalogSnapshot([plugin({ id: "builtin-screen", builtin: true })]);
    const { result } = renderHook(() =>
      useHostEffectOwnerActive("builtin-screen", "screen.write"),
    );
    await waitFor(() => expect(result.current).toBe(true));
    expect(grantsMock).not.toHaveBeenCalled();
  });

  it("旧数据无 owner：仅当启用且声明该能力的插件恰好一个时生效", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    grantsMock.mockResolvedValue(grantsFor("paper-screen", true));
    const single = renderHook(() =>
      useHostEffectOwnerActive(undefined, "screen.write"),
    );
    await waitFor(() => expect(single.result.current).toBe(true));
    single.unmount();

    act(() => {
      setPluginCatalogSnapshot([
        plugin({ id: "paper-screen" }),
        plugin({ id: "another-screen" }),
      ]);
    });
    const ambiguous = renderHook(() =>
      useHostEffectOwnerActive(undefined, "screen.write"),
    );
    expect(ambiguous.result.current).toBe(false);
  });

  it("未登录时不生效且不查授权，登录后恢复判断", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    grantsMock.mockResolvedValue(grantsFor("paper-screen", true));
    useAuthStore.setState({ state: "unauthenticated" });
    const { result, rerender } = renderHook(
      ({ enabled }) => useHostEffectOwnerActive("paper-screen", "screen.write", enabled),
      { initialProps: { enabled: true } },
    );
    expect(result.current).toBe(false);
    expect(grantsMock).not.toHaveBeenCalled();

    act(() => useAuthStore.setState({ state: "authenticated" }));
    rerender({ enabled: true });
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("enabled=false 时不查授权且不生效", async () => {
    setPluginCatalogSnapshot([plugin({ id: "paper-screen" })]);
    const { result } = renderHook(() =>
      useHostEffectOwnerActive("paper-screen", "screen.write", false),
    );
    expect(result.current).toBe(false);
    expect(grantsMock).not.toHaveBeenCalled();
  });
});
