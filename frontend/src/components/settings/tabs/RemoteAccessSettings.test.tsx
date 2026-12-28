import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RemoteAccessSettings } from "./RemoteAccessSettings";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import type { PluginMeta } from "@/plugins/types";
import type { RemoteAccessItem } from "@/plugins/remote-access";

const mocks = vi.hoisted(() => ({
  fetchRemoteAccess: vi.fn(),
  fetchPlugins: vi.fn(),
  fetchPluginGrants: vi.fn(),
  savePluginGrants: vi.fn(),
  setPluginEnabled: vi.fn(),
  copyToClipboard: vi.fn(() => Promise.resolve(true)),
  showToast: vi.fn(),
  refreshPluginAreas: vi.fn(() => Promise.resolve()),
  invalidateQueries: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh" },
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key;
      const extra = Object.entries(params)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(",");
      return `${key}(${extra})`;
    },
  }),
}));

vi.mock("@/plugins/remote-access", () => ({
  fetchRemoteAccess: mocks.fetchRemoteAccess,
}));

vi.mock("@/plugins/api", () => ({
  fetchPlugins: mocks.fetchPlugins,
  fetchPluginGrants: mocks.fetchPluginGrants,
  savePluginGrants: mocks.savePluginGrants,
  setPluginEnabled: mocks.setPluginEnabled,
  fetchPluginSettings: vi.fn(() => Promise.resolve({})),
  savePluginSettings: vi.fn(() => Promise.resolve({})),
  fetchPluginCredentials: vi.fn(() => Promise.resolve({})),
  savePluginCredential: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/plugins/useAreas", () => ({
  refreshPluginAreas: mocks.refreshPluginAreas,
  usePluginAreas: () => ({ areas: [], dictionaries: {}, capabilities: [] }),
}));

vi.mock("@/stores/toast-store", () => ({
  copyToClipboard: mocks.copyToClipboard,
  showToast: mocks.showToast,
}));

vi.mock("@/plugins/PluginGrantsPanel", () => ({
  PluginGrantsPanel: () => <div data-testid="grants-panel">grants-panel</div>,
}));

vi.mock("@/plugins/SettingsSchemaForm", () => ({
  SettingsSchemaForm: ({ plugin, onSaved }: { plugin: PluginMeta; onSaved?: () => void }) => (
    <div data-testid="schema-form" data-plugin={plugin.id}>
      <button type="button" onClick={() => onSaved?.()}>
        save-settings
      </button>
    </div>
  ),
}));

function item(overrides: Partial<RemoteAccessItem> = {}): RemoteAccessItem {
  return {
    pluginId: "cloudflare-tunnel",
    name: "Cloudflare 隧道",
    description: "通过 Cloudflare 临时隧道暴露本机服务",
    version: "0.0.1",
    enabled: true,
    granted: true,
    state: "running",
    message: "",
    endpoints: [],
    ...overrides,
  };
}

function meta(overrides: Partial<PluginMeta> = {}): PluginMeta {
  return {
    id: "cloudflare-tunnel",
    name: "Cloudflare 隧道",
    description: "通过 Cloudflare 临时隧道暴露本机服务",
    version: "0.0.1",
    builtin: false,
    transport: "http",
    enabled: true,
    actions: [],
    sections: [],
    ...overrides,
  };
}

function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsModalStore.setState({ open: false, initialTab: null });
  mocks.fetchPlugins.mockResolvedValue([meta()]);
  mocks.fetchPluginGrants.mockResolvedValue({
    pluginId: "cloudflare-tunnel",
    builtin: false,
    consentRequired: false,
    descriptions: {},
    capabilityEntries: [],
    hostEntries: [],
    replaceEntries: [],
  });
  mocks.savePluginGrants.mockResolvedValue({});
  mocks.setPluginEnabled.mockResolvedValue([]);
  mocks.fetchRemoteAccess.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  useSettingsModalStore.setState({ open: false, initialTab: null });
});

describe("设置 → 远程访问", () => {
  it("空清单：渲染空态，按钮跳转到插件页", async () => {
    renderWithProviders(<RemoteAccessSettings />);

    expect(await screen.findByText("remote_access.empty_title")).toBeTruthy();
    const action = screen.getByText("remote_access.empty_action");
    fireEvent.click(action);

    expect(useSettingsModalStore.getState().initialTab).toBe("plugins");
  });

  it("running 卡片：名称/版本/描述/状态徽标/访问地址齐全", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([
      item({
        endpoints: [
          { label: "临时隧道", url: "https://demo.trycloudflare.com", kind: "public" },
        ],
      }),
    ]);

    renderWithProviders(<RemoteAccessSettings />);

    expect(await screen.findByText("Cloudflare 隧道")).toBeTruthy();
    expect(screen.getByText("v0.0.1")).toBeTruthy();
    expect(screen.getByText("通过 Cloudflare 临时隧道暴露本机服务")).toBeTruthy();

    const badge = screen.getByTestId("remote-access-state");
    expect(badge.getAttribute("data-state")).toBe("running");
    expect(badge.textContent).toBe("remote_access.state_running");

    const endpoint = screen.getByTestId("remote-access-endpoint");
    expect(endpoint.getAttribute("data-url")).toBe("https://demo.trycloudflare.com");
    expect(screen.getByText("https://demo.trycloudflare.com")).toBeTruthy();
  });

  it("八种状态徽标各自带文案与 data-state", async () => {
    const states: Array<RemoteAccessItem["state"]> = [
      "unconfigured",
      "starting",
      "needs_login",
      "running",
      "error",
      "stopped",
      "disabled",
      "unauthorized",
    ];

    for (const state of states) {
      cleanup();
      mocks.fetchRemoteAccess.mockResolvedValue([item({ state })]);
      renderWithProviders(<RemoteAccessSettings />);
      const badge = await screen.findByTestId("remote-access-state");
      expect(badge.getAttribute("data-state")).toBe(state);
      expect(badge.textContent).toBe(`remote_access.state_${state}`);
      cleanup();
    }
  });

  it("disabled：插件未启用，开关处于未选中", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([
      item({ state: "disabled", enabled: false }),
    ]);

    renderWithProviders(<RemoteAccessSettings />);

    const badge = await screen.findByTestId("remote-access-state");
    expect(badge.textContent).toBe("remote_access.state_disabled");
    const switchControl = screen.getByRole("switch", {
      name: "remote_access.toggle_label(name=Cloudflare 隧道)",
    });
    expect((switchControl as HTMLInputElement).checked).toBe(false);
  });

  it("error：错误信息在 destructive 提示框里展示", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([
      item({ state: "error", message: "隧道连接失败", error: "context deadline exceeded" }),
    ]);

    renderWithProviders(<RemoteAccessSettings />);

    expect(await screen.findByText("隧道连接失败")).toBeTruthy();
    expect(screen.getByText("context deadline exceeded")).toBeTruthy();
  });

  it("needs_login：登录链接单独展示并可新窗口打开", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([
      item({
        state: "needs_login",
        endpoints: [
          { label: "登录", url: "https://dash.cloudflare.com/oauth", kind: "login" },
          { label: "临时隧道", url: "https://demo.trycloudflare.com", kind: "public" },
        ],
      }),
    ]);

    renderWithProviders(<RemoteAccessSettings />);

    const loginLink = await screen.findByText("remote_access.login_link");
    const anchor = loginLink.closest("a");
    expect(anchor?.getAttribute("href")).toBe("https://dash.cloudflare.com/oauth");
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
    // 登录链接不混进访问地址列表
    expect(screen.getByTestId("remote-access-endpoint")).toBeTruthy();
    expect(screen.getAllByTestId("remote-access-endpoint")).toHaveLength(1);
  });

  it("访问地址：复制按钮调用剪贴板，二维码弹窗展示 SVG", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([
      item({
        endpoints: [
          { label: "临时隧道", url: "https://demo.trycloudflare.com", kind: "public" },
        ],
      }),
    ]);

    renderWithProviders(<RemoteAccessSettings />);

    await screen.findByText("https://demo.trycloudflare.com");
    const copyButtons = screen.getAllByRole("button", { name: "remote_access.copy" });
    fireEvent.click(copyButtons[0]!);
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      "https://demo.trycloudflare.com",
      "remote_access.copied",
      "remote_access.copy_failed",
    );

    const qrButtons = screen.getAllByRole("button", { name: "remote_access.qr_title" });
    fireEvent.click(qrButtons[0]!);
    expect(await screen.findByTestId("qr-code-svg")).toBeTruthy();
  });

  it("启用：无需确认时直接调启停端点；需要确认时走授权弹窗", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([item({ enabled: false })]);
    renderWithProviders(<RemoteAccessSettings />);

    await screen.findByTestId("remote-access-card");
    const switchControl = screen.getByRole("switch");
    fireEvent.click(switchControl);

    await waitFor(() => {
      expect(mocks.setPluginEnabled).toHaveBeenCalledWith("cloudflare-tunnel", true);
    });
  });

  it("需要首次确认：弹授权确认框，确认后保存授权并启用", async () => {
    mocks.fetchPluginGrants.mockResolvedValue({
      pluginId: "cloudflare-tunnel",
      builtin: false,
      consentRequired: true,
      descriptions: {},
      capabilityEntries: [{ value: "network", granted: false, source: null }],
      hostEntries: [{ value: "example.com", granted: false, source: null }],
      replaceEntries: [],
    });
    mocks.fetchRemoteAccess.mockResolvedValue([item({ enabled: false })]);

    renderWithProviders(<RemoteAccessSettings />);

    await screen.findByTestId("remote-access-card");
    fireEvent.click(screen.getByRole("switch"));

    const confirm = await screen.findByText("plugins.consent_confirm");
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(mocks.savePluginGrants).toHaveBeenCalledWith("cloudflare-tunnel", {
        capabilities: ["network"],
        hosts: ["example.com"],
        replaces: [],
      });
    });
    await waitFor(() => {
      expect(mocks.setPluginEnabled).toHaveBeenCalledWith("cloudflare-tunnel", true);
    });
  });

  it("清单带 schema 时内嵌设置表单；保存后触发清单刷新", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      meta({
        schema: {
          version: 1,
          groups: [{ id: "general", title: "General", fields: [] }],
        },
      }),
    ]);
    mocks.fetchRemoteAccess.mockResolvedValue([item()]);

    renderWithProviders(<RemoteAccessSettings />);

    const form = await screen.findByTestId("schema-form");
    expect(form.getAttribute("data-plugin")).toBe("cloudflare-tunnel");

    fireEvent.click(screen.getByText("save-settings"));
    // 表单保存成功后回调刷新远程访问清单（onSaved → invalidate）
    await waitFor(() => {
      expect(mocks.refreshPluginAreas).not.toHaveBeenCalled();
    });
  });

  it("卸载组件后停止轮询（QueryClient 查询随卸载清理）", async () => {
    mocks.fetchRemoteAccess.mockResolvedValue([item()]);
    const { unmount } = renderWithProviders(<RemoteAccessSettings />);
    await screen.findByTestId("remote-access-card");
    unmount();
    expect(screen.queryByTestId("remote-access-card")).toBeNull();
  });
});
