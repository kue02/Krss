import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SyncSourcePluginSection } from "./SyncSourcePluginSection";
import type { PluginMeta, PluginProvider } from "./types";

const mocks = vi.hoisted(() => ({
  fetchProviders: vi.fn(),
  selectProvider: vi.fn(),
  fetchSyncSourceStatus: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));
vi.mock("@/stores/toast-store", () => ({ showToast: mocks.showToast }));
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  fetchProviders: mocks.fetchProviders,
  selectProvider: mocks.selectProvider,
  fetchSyncSourceStatus: mocks.fetchSyncSourceStatus,
}));

function plugin(over: Partial<PluginMeta> = {}): PluginMeta {
  return {
    id: "miniflux",
    name: "Miniflux",
    description: "",
    version: "0.1.0",
    builtin: false,
    transport: "http",
    enabled: true,
    icon: "miniflux",
    actions: [],
    sections: [],
    ...over,
  };
}

function provider(over: Partial<PluginProvider>): PluginProvider {
  return {
    kind: "sync.source",
    pluginId: "miniflux",
    id: "default",
    label: "Miniflux",
    order: 0,
    selected: false,
    ...over,
  };
}

const activeStatus = {
  configured: true,
  pluginId: "miniflux",
  providerId: "default",
  label: "Miniflux",
  enabled: true,
  reason: "",
  syncing: false,
  lastSyncAt: "",
  lastAttemptAt: "",
  lastError: "",
  lastWarning: "",
  pendingChanges: 0,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  mocks.fetchProviders.mockResolvedValue([]);
  mocks.selectProvider.mockResolvedValue(undefined);
  mocks.fetchSyncSourceStatus.mockResolvedValue({ ...activeStatus });
});

describe("SyncSourcePluginSection", () => {
  it("当前生效源：卡片内渲染完整同步状态面板", async () => {
    mocks.fetchProviders.mockResolvedValue([provider({ selected: true })]);
    render(<SyncSourcePluginSection plugin={plugin()} />);

    await waitFor(() =>
      expect(document.querySelector('[data-slot="sync-status"]')).toBeTruthy(),
    );
  });

  it("多个 Provider：非当前源卡片只给切换入口，不渲染别的插件同步详情", async () => {
    mocks.fetchProviders.mockResolvedValue([
      provider({ selected: true }),
      provider({
        pluginId: "other",
        id: "other",
        label: "Other Reader",
        selected: false,
      }),
    ]);
    mocks.fetchSyncSourceStatus.mockResolvedValue({
      ...activeStatus,
      pluginId: "miniflux",
    });

    render(
      <SyncSourcePluginSection plugin={plugin({ id: "other", name: "Other Reader" })} />,
    );

    await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalled());
    expect(document.querySelector('[data-slot="sync-status"]')).toBeNull();
    expect(screen.getByText("plugins.sync_source_set_active")).toBeTruthy();
  });

  it("点「设为当前同步源」调用 selectProvider 并刷新清单", async () => {
    mocks.fetchProviders.mockResolvedValue([provider({ selected: false })]);
    mocks.fetchSyncSourceStatus.mockResolvedValue({
      ...activeStatus,
      pluginId: "other",
    });

    render(<SyncSourcePluginSection plugin={plugin()} />);
    await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalled());

    fireEvent.click(screen.getByText("plugins.sync_source_set_active"));

    await waitFor(() =>
      expect(mocks.selectProvider).toHaveBeenCalledWith(
        "sync.source",
        "miniflux",
        "default",
      ),
    );
  });

  it("插件未暴露 Provider：显示启用 / 授权引导", async () => {
    mocks.fetchProviders.mockResolvedValue([]);
    mocks.fetchSyncSourceStatus.mockResolvedValue({
      ...activeStatus,
      configured: false,
      pluginId: "",
    });

    render(<SyncSourcePluginSection plugin={plugin()} />);

    await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalled());
    expect(screen.getByText("plugins.sync_manage_hint")).toBeTruthy();
  });
});
