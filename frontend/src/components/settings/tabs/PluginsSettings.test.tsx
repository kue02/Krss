import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PluginsSettings } from "./PluginsSettings";
import { ApiError } from "@/api";
import type { MarketPlugin } from "@/plugins/api";
import type { PluginMeta, PluginSection } from "@/plugins/types";

const mocks = vi.hoisted(() => ({
  fetchPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  rescanPlugins: vi.fn(),
  uninstallPlugin: vi.fn(),
  uploadPlugin: vi.fn(),
  fetchPluginMarket: vi.fn(),
  searchPluginMarket: vi.fn(),
  installFromMarket: vi.fn(),
  importPluginBundle: vi.fn(),
  removeImportedPluginBundle: vi.fn(),
  addInstalledPluginBundle: vi.fn(),
  removeInstalledPluginBundle: vi.fn(),
  installDefaultBundleMember: vi.fn(),
  fetchPluginGrants: vi.fn(),
  savePluginGrants: vi.fn(),
  fetchPluginSettings: vi.fn(),
  savePluginSettings: vi.fn(),
  fetchPluginMirrors: vi.fn(() => Promise.resolve({ enabled: true, prefixes: ["https://gh-proxy.com"] })),
  savePluginMirrors: vi.fn((cfg: unknown) => Promise.resolve(cfg)),
  fetchPluginCredentials: vi.fn(() => Promise.resolve({})),
  savePluginCredential: vi.fn(() => Promise.resolve({})),
  fetchPluginReadme: vi.fn(() => Promise.resolve("")),
  fetchProviders: vi.fn(),
  selectProvider: vi.fn(),
  fetchSyncSourceStatus: vi.fn(),
  fetchSyncSourceManagedCounts: vi.fn(() => Promise.resolve({})),
  convertAllSyncSourceFeedsToLocal: vi.fn(),
  // 贡献项按 surface 过滤：默认空，单条用例可改
  useContributions: vi.fn((_surface: string): unknown[] => []),
  // 插件字典（`GET /api/plugins/areas` 的 `i18n`）：pluginId → lang → key → 文案
  dictionaries: {} as Record<string, Record<string, Record<string, string>>>,
  refreshPluginAreas: vi.fn(() => Promise.resolve()),
  // 当前界面语言（单条用例可改，用来验卡片标题走插件字典）
  lang: "zh",
}));

/** 只回 key，不拉 i18n 资源（与同目录既有测试一致）；带 params 的键把插值拼进结果 */
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: mocks.lang },
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key;
      const extra = Object.entries(params)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(",");
      return `${key}(${extra})`;
    },
  }),
}));

vi.mock("@/plugins/api", () => ({
  fetchPlugins: mocks.fetchPlugins,
  setPluginEnabled: mocks.setPluginEnabled,
  rescanPlugins: mocks.rescanPlugins,
  uninstallPlugin: mocks.uninstallPlugin,
  uploadPlugin: mocks.uploadPlugin,
  fetchPluginMarket: mocks.fetchPluginMarket,
  searchPluginMarket: mocks.searchPluginMarket,
  installFromMarket: mocks.installFromMarket,
  importPluginBundle: mocks.importPluginBundle,
  removeImportedPluginBundle: mocks.removeImportedPluginBundle,
  addInstalledPluginBundle: mocks.addInstalledPluginBundle,
  removeInstalledPluginBundle: mocks.removeInstalledPluginBundle,
  installDefaultBundleMember: mocks.installDefaultBundleMember,
  fetchPluginGrants: mocks.fetchPluginGrants,
  savePluginGrants: mocks.savePluginGrants,
  fetchPluginSettings: mocks.fetchPluginSettings,
  savePluginSettings: mocks.savePluginSettings,
  fetchPluginMirrors: mocks.fetchPluginMirrors,
  savePluginMirrors: mocks.savePluginMirrors,
  fetchPluginCredentials: mocks.fetchPluginCredentials,
  savePluginCredential: mocks.savePluginCredential,
  fetchPluginReadme: mocks.fetchPluginReadme,
  fetchProviders: mocks.fetchProviders,
  selectProvider: mocks.selectProvider,
  fetchSyncSourceStatus: mocks.fetchSyncSourceStatus,
  fetchSyncSourceManagedCounts: mocks.fetchSyncSourceManagedCounts,
  convertAllSyncSourceFeedsToLocal: mocks.convertAllSyncSourceFeedsToLocal,
}));

/**
 * 设置区改为「由插件声明驱动」后，页面通过 useContributions("settings.section"/
 * "app.command") 拉贡献；这里直接 mock 掉，避免测试里搭 QueryClientProvider。
 */
vi.mock("@/plugins/useContributions", () => ({
  PLUGIN_CONTRIBUTIONS_QUERY_KEY: ["pluginContributions"],
  useContributions: mocks.useContributions,
}));

// 卡片标题的字典来自 useAreas 的模块级小仓（一次拉全语种），这里直接喂数据。
vi.mock("@/plugins/useAreas", () => ({
  refreshPluginAreas: mocks.refreshPluginAreas,
  usePluginAreas: () => ({
    areas: [],
    dictionaries: mocks.dictionaries,
    capabilities: [],
  }),
}));

// 动作调用 hook 依赖 QueryClient；命令区用例只验证「渲染成按钮」，调动作不是重点，mock 掉。
vi.mock("@/plugins/useInvokePluginAction", () => ({
  useInvokePluginAction: () => ({ mutate: vi.fn(), isPending: false }),
}));

function plugin(overrides: Partial<PluginMeta> = {}): PluginMeta {
  return {
    id: "demo",
    name: "Demo 插件",
    description: "演示用的内置插件",
    version: "0.1.0",
    builtin: true,
    transport: "builtin",
    enabled: false,
    actions: [],
    sections: [],
    ...overrides,
  };
}

function marketItem(overrides: Partial<MarketPlugin> = {}): MarketPlugin {
  return {
    id: "bark",
    kind: "plugin",
    name: "Bark 推送",
    description: "",
    version: "0.0.1",
    tier: "official",
    permissions: ["network"],
    hosts: ["bilibili.com"],
    platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
    installed: false,
    updateAvailable: false,
    ...overrides,
  };
}

function marketBundle(overrides: Partial<MarketPlugin> = {}): MarketPlugin {
  return {
    id: "starter",
    kind: "bundle",
    name: "开箱即用",
    description: "常用插件一次装好",
    version: "",
    tier: "official",
    platforms: {},
    plugins: [{ id: "bili" }, { id: "youtube" }],
    installed: false,
    updateAvailable: false,
    ...overrides,
  };
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lang = "zh";
  mocks.dictionaries = {};
  mocks.refreshPluginAreas.mockImplementation(() => Promise.resolve());
  mocks.fetchPlugins.mockResolvedValue([plugin()]);
  mocks.setPluginEnabled.mockImplementation(
    async (id: string, enabled: boolean) => [plugin({ id, enabled })],
  );
  mocks.uninstallPlugin.mockResolvedValue([]);
  mocks.uploadPlugin.mockResolvedValue([]);
  mocks.fetchPluginMarket.mockResolvedValue([]);
  mocks.searchPluginMarket.mockResolvedValue([]);
  mocks.installFromMarket.mockResolvedValue([]);
  mocks.removeImportedPluginBundle.mockResolvedValue(undefined);
  mocks.addInstalledPluginBundle.mockImplementation(async (id: string) =>
    marketBundle({ id, bundleInstalled: true }),
  );
  mocks.removeInstalledPluginBundle.mockResolvedValue({
    plugins: [],
    failed: [],
  });
  mocks.installDefaultBundleMember.mockResolvedValue([]);
  mocks.fetchPluginSettings.mockResolvedValue({});
  mocks.savePluginSettings.mockResolvedValue({});
  mocks.fetchPluginGrants.mockResolvedValue({
    pluginId: "demo",
    builtin: false,
    declared: [],
    granted: [],
    hostsDeclared: [],
    hostsGranted: [],
    unknownCapabilities: [],
    consentRequired: false,
    descriptions: {},
    capabilityEntries: [],
    hostEntries: [],
  });
  mocks.savePluginGrants.mockResolvedValue({});
  mocks.useContributions.mockImplementation(() => []);
  mocks.fetchProviders.mockResolvedValue([]);
  mocks.selectProvider.mockResolvedValue(undefined);
  mocks.fetchSyncSourceStatus.mockResolvedValue({
    configured: false,
    pluginId: "",
    providerId: "",
    label: "",
    enabled: false,
    reason: "",
    syncing: false,
    lastSyncAt: "",
    lastAttemptAt: "",
    lastError: "",
    lastWarning: "",
    pendingChanges: 0,
  });
});

/** 一份「需要确认」的授权声明：两项能力 + 一个域名，均未授权。 */
function consentGrants(id: string) {
  return {
    pluginId: id,
    builtin: false,
    declared: ["feeds:read", "network"],
    granted: [],
    hostsDeclared: ["example.com"],
    hostsGranted: [],
    unknownCapabilities: [],
    consentRequired: true,
    descriptions: {},
    capabilityEntries: [
      { value: "feeds:read", granted: false, source: null },
      { value: "network", granted: false, source: null },
    ],
    hostEntries: [{ value: "example.com", granted: false, source: null }],
  };
}

describe("设置 → 插件（55-8）", () => {
  it("卡片标题走插件字典：title 是 {$t} 引用时按当前语言解析，缺省回落 name（审查 P2-10）", async () => {
    mocks.dictionaries = {
      "feed-health": {
        zh: { title: "订阅源健康检查" },
        en: { title: "Feed health check" },
      },
    };
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "feed-health",
        name: "订阅源健康检查（原始名）",
        builtin: false,
        transport: "http",
        title: { $t: "title" },
      }),
      plugin({ id: "plain", name: "裸插件" }),
    ]);

    const { unmount } = render(<PluginsSettings />);
    expect(await screen.findByText("订阅源健康检查")).toBeTruthy();
    expect(screen.queryByText("订阅源健康检查（原始名）")).toBeNull();
    // 没声明 title 的插件照旧显示 name
    expect(screen.getByText("裸插件")).toBeTruthy();
    unmount();

    mocks.lang = "en";
    render(<PluginsSettings />);
    expect(await screen.findByText("Feed health check")).toBeTruthy();
    expect(screen.queryByText("订阅源健康检查")).toBeNull();
  });

  it("列出插件：名称 + 已停用 + 开关未勾", async () => {
    render(<PluginsSettings />);

    expect(await screen.findByText("Demo 插件")).toBeTruthy();
    expect(screen.getByText("plugins.disabled")).toBeTruthy();
    expect(screen.getByText("演示用的内置插件")).toBeTruthy();

    const toggle = screen.getByRole("switch") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
  });

  it("勾开关即落库：以 (id, true) 调 PATCH，随后卡片变「已启用」", async () => {
    render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    fireEvent.click(screen.getByRole("switch"));

    await waitFor(() =>
      expect(mocks.setPluginEnabled).toHaveBeenCalledWith("demo", true),
    );
    expect(await screen.findByText("plugins.enabled")).toBeTruthy();
  });

  it("外部插件首次启用：先弹权限确认，取消则保持停用且不写授权", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo-ext", name: "Demo Ext", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue(consentGrants("demo-ext"));
    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByRole("switch"));

    await screen.findByText("plugins.consent_title");
    expect(screen.getAllByText("feeds:read").length).toBeGreaterThan(0);
    expect(screen.getAllByText("network").length).toBeGreaterThan(0);
    expect(screen.getAllByText("example.com").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("plugins.consent_cancel"));

    await waitFor(() => expect(mocks.setPluginEnabled).not.toHaveBeenCalled());
    expect(mocks.savePluginGrants).not.toHaveBeenCalled();
  });

  it("确认弹窗点「允许并启用」：先全量保存声明授权，再启用", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo-ext", name: "Demo Ext", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue(consentGrants("demo-ext"));
    mocks.savePluginGrants.mockResolvedValue(consentGrants("demo-ext"));
    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByRole("switch"));
    await screen.findByText("plugins.consent_title");
    const grantsFetchesBefore = mocks.fetchPluginGrants.mock.calls.length;
    fireEvent.click(screen.getByText("plugins.consent_confirm"));

    await waitFor(() =>
      expect(mocks.savePluginGrants).toHaveBeenCalledWith("demo-ext", {
        capabilities: ["feeds:read", "network"],
        hosts: ["example.com"],
        replaces: [],
      }),
    );
    await waitFor(() => expect(mocks.setPluginEnabled).toHaveBeenCalledWith("demo-ext", true));
    // 允许后授权面板换 key 重挂：重新拉一次 grants，摘要立刻反映全开。
    await waitFor(() =>
      expect(mocks.fetchPluginGrants.mock.calls.length).toBeGreaterThan(grantsFetchesBefore),
    );
  });

  it("启用竞态（后端回 409 plugin_consent_required）⇒ 自动转入权限确认弹窗", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo-ext", name: "Demo Ext", builtin: false, transport: "http", enabled: false }),
    ]);
    // 首次拉取显示不需要确认；PATCH 时后端回 409，之后重拉拿到需要确认的声明。
    mocks.fetchPluginGrants.mockResolvedValue({ ...consentGrants("demo-ext"), consentRequired: false });
    mocks.setPluginEnabled.mockImplementationOnce(async () => {
      mocks.fetchPluginGrants.mockResolvedValue(consentGrants("demo-ext"));
      throw new ApiError("plugin consent required", 409, "plugin_consent_required");
    });
    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByRole("switch"));

    await screen.findByText("plugins.consent_title");
    expect(mocks.setPluginEnabled).toHaveBeenCalledWith("demo-ext", true);
    expect(mocks.savePluginGrants).not.toHaveBeenCalled();
  });

  it("确认弹窗保存授权失败 ⇒ 保持停用（不调用启用）", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo-ext", name: "Demo Ext", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue(consentGrants("demo-ext"));
    mocks.savePluginGrants.mockRejectedValue(new Error("未知能力词"));
    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByRole("switch"));
    await screen.findByText("plugins.consent_title");
    fireEvent.click(screen.getByText("plugins.consent_confirm"));

    await waitFor(() =>
      expect(screen.getByText("plugins.consent_failed(reason=未知能力词)")).toBeTruthy(),
    );
    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
    expect(screen.getByText("plugins.consent_title")).toBeTruthy();
  });

  it("停用后再启用（声明未变）：不弹窗，直接启用", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo-ext", name: "Demo Ext", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue({ ...consentGrants("demo-ext"), consentRequired: false });
    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByRole("switch"));

    await waitFor(() => expect(mocks.setPluginEnabled).toHaveBeenCalledWith("demo-ext", true));
    expect(mocks.savePluginGrants).not.toHaveBeenCalled();
  });

  it("市场新装后保持停用且不主动弹窗：去已安装页点「启用」才弹权限确认", async () => {
    mocks.fetchPlugins.mockResolvedValue([]);
    mocks.fetchPluginMarket.mockResolvedValue([
      {
        id: "bark",
        name: "Bark 推送",
        description: "",
        version: "0.0.1",
        tier: "official",
        permissions: ["network"],
        hosts: ["bilibili.com"],
        platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
        installed: false,
        updateAvailable: false,
      },
    ]);
    mocks.installFromMarket.mockResolvedValue([
      plugin({ id: "bark", name: "Bark 推送", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue({
      pluginId: "bark",
      builtin: false,
      declared: ["network"],
      granted: [],
      hostsDeclared: ["bilibili.com"],
      hostsGranted: [],
      unknownCapabilities: [],
      consentRequired: true,
      descriptions: {},
      capabilityEntries: [{ value: "network", granted: false, source: null }],
      hostEntries: [{ value: "bilibili.com", granted: false, source: null }],
    });

    render(<PluginsSettings />);
    fireEvent.click(screen.getByText("plugins.tab_discover"));
    await screen.findByText("Bark 推送");
    fireEvent.click(screen.getByText("plugins.market_install"));
    await screen.findByText("plugins.install_permissions");
    fireEvent.click(screen.getByText("actions.confirm"));

    await waitFor(() => expect(mocks.installFromMarket).toHaveBeenCalledWith("bark", "0.0.1"));
    // 新装不自动弹权限确认：停用态先落在已安装列表里
    expect(screen.queryByText("plugins.consent_title")).toBeNull();

    fireEvent.click(screen.getByText("plugins.tab_installed"));
    await screen.findByText("Bark 推送");
    fireEvent.click(screen.getByRole("switch"));
    await screen.findByText("plugins.consent_title");
  });

  it("市场更新新增声明权限：更新后插件停用并自动弹确认弹窗", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "bark", name: "Bark 推送", builtin: false, transport: "http", enabled: true }),
    ]);
    mocks.fetchPluginMarket.mockResolvedValue([
      {
        id: "bark",
        name: "Bark 推送",
        description: "",
        version: "0.0.2",
        tier: "official",
        permissions: ["network", "feeds:read"],
        hosts: ["bilibili.com"],
        platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
        installed: true,
        installedVersion: "0.0.1",
        updateAvailable: true,
      },
    ]);
    mocks.installFromMarket.mockResolvedValue([
      plugin({ id: "bark", name: "Bark 推送", builtin: false, transport: "http", enabled: false }),
    ]);
    mocks.fetchPluginGrants.mockResolvedValue({
      pluginId: "bark",
      builtin: false,
      declared: ["network", "feeds:read"],
      granted: ["network"],
      hostsDeclared: ["bilibili.com"],
      hostsGranted: ["bilibili.com"],
      unknownCapabilities: [],
      consentRequired: true,
      descriptions: {},
      capabilityEntries: [
        { value: "network", granted: true, source: "user" },
        { value: "feeds:read", granted: false, source: null },
      ],
      hostEntries: [{ value: "bilibili.com", granted: true, source: "user" }],
    });

    render(<PluginsSettings />);
    fireEvent.click(screen.getByText("plugins.tab_discover"));
    await screen.findByText("Bark 推送");
    fireEvent.click(screen.getByText("plugins.market_update"));
    await screen.findByText("plugins.install_permissions");
    fireEvent.click(screen.getByText("actions.confirm"));

    await waitFor(() => expect(mocks.installFromMarket).toHaveBeenCalledWith("bark", "0.0.2"));
    await screen.findByText("plugins.consent_title");
  });

  it("添加插件：选 zip 后调用上传并用返回清单刷新", async () => {
    mocks.uploadPlugin.mockResolvedValue([
      plugin({ id: "pack1", name: "包里的插件", builtin: false, transport: "http" }),
    ]);
    const { container } = render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    const input = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File(["zip"], "pack1.zip", {
      type: "application/zip",
    });
    fireEvent.change(input, { target: { files: [file] } });

    // 选包后先弹未签名确认，点头才带 acknowledgeUnsigned 上传。
    await screen.findByText("plugins.upload_unsigned_title");
    fireEvent.click(screen.getByText("plugins.upload_unsigned_confirm"));
    await waitFor(() =>
      expect(mocks.uploadPlugin).toHaveBeenCalledWith(file, true),
    );
    expect(await screen.findByText("包里的插件")).toBeTruthy();
  });

  it("来源徽章按 tier 显示，不再用「内置 / 外部」", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "demo-ext",
        name: "Demo Ext",
        builtin: false,
        transport: "http",
        enabled: true,
        tier: "thirdparty",
      }),
    ]);

    render(<PluginsSettings />);

    expect(await screen.findByText("Demo Ext")).toBeTruthy();
    expect(screen.getByText("plugins.tier_thirdparty")).toBeTruthy();
    expect(screen.queryByText("plugins.external")).toBeNull();
    expect(screen.queryByText("plugins.builtin")).toBeNull();
  });

  it("官方插件安装后仍显示「官方」徽章", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "bark", name: "Bark 推送", transport: "http", enabled: true, tier: "official" }),
    ]);
    render(<PluginsSettings />);
    expect(await screen.findByText("Bark 推送")).toBeTruthy();
    expect(screen.getByText("plugins.tier_official")).toBeTruthy();
  });

  it("宿主写了 lastError（崩溃 / 起不来）就红字显示原因", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "demo-ext",
        name: "Demo Ext",
        transport: "http",
        enabled: false,
        lastError: "process exited with code 2",
      }),
    ]);

    render(<PluginsSettings />);

    const reason = await screen.findByText("process exited with code 2");
    expect(reason.className).toContain("text-destructive");
  });

  const demoSection: PluginSection = {
    id: "push",
    title: "推送设置",
    fields: [{ key: "url", label: "推送地址", type: "text" }],
  };
  // 启用后列表由 PATCH 返回值替换，返回的插件必须同样带 sections，否则设置区会消失。
  const enableWithSection = async (id: string, enabled: boolean) => [
    plugin({ id, enabled, sections: [demoSection] }),
  ];

  it("manifest sections 只在「启用 + 有字段」时渲染（通用字段表单）", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ enabled: false, sections: [demoSection] }),
    ]);
    mocks.setPluginEnabled.mockImplementation(enableWithSection);
    render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    expect(screen.queryByText("推送地址")).toBeNull();

    fireEvent.click(screen.getByRole("switch"));

    expect(await screen.findByText("推送地址")).toBeTruthy();
  });

  it("manifest sections 落在该插件的分组里：启用后出现，停用后消失", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ enabled: false, sections: [demoSection] }),
    ]);
    mocks.setPluginEnabled.mockImplementation(enableWithSection);
    render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    expect(screen.queryByText("推送地址")).toBeNull();

    fireEvent.click(screen.getByRole("switch"));

    expect(await screen.findByText("推送地址")).toBeTruthy();
    const group = screen.getByTestId("plugin-item-demo");
    expect(group.contains(screen.getByText("Demo 插件"))).toBe(true);
    expect(group.contains(screen.getByText("推送地址"))).toBe(true);
  });

  it("settings.section 带 page 的贡献渲染成沙箱 iframe 面板", async () => {
    mocks.fetchPlugins.mockResolvedValue([plugin({ enabled: true })]);
    mocks.useContributions.mockImplementation((surface: string) =>
      surface === "settings.section"
        ? [
            {
              plugin: "demo",
              id: "demo-page",
              surface: "settings.section",
              action: "",
              label: "插件自定义设置",
              selection: "none",
              page: "settings.html",
              permissions: ["settings"],
            },
          ]
        : [],
    );
    const { container } = render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    expect(await screen.findByText("插件自定义设置")).toBeTruthy();
    const iframe = container.querySelector("iframe");
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute("src")).toContain(
      "/api/plugins/demo/ui/settings.html",
    );
  });

  it("app.command 有贡献时渲染命令区，没有时不出现", async () => {
    mocks.fetchPlugins.mockResolvedValue([]);
    const { rerender } = render(<PluginsSettings />);
    await screen.findByText("plugins.installed_empty_title");
    expect(screen.queryByText("plugins.commands_title")).toBeNull();

    mocks.useContributions.mockImplementation((surface: string) =>
      surface === "app.command"
        ? [
            {
              plugin: "demo",
              id: "demo-cmd",
              surface: "app.command",
              action: "run",
              label: "刷新全部",
              selection: "none",
            },
          ]
        : [],
    );
    rerender(<PluginsSettings />);
    expect(await screen.findByText("plugins.commands_title")).toBeTruthy();
    expect(await screen.findByText("刷新全部")).toBeTruthy();
  });

  it("内置插件没有「卸载」入口（内置不能卸载）", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({ id: "demo", builtin: true, transport: "builtin" }),
    ]);

    render(<PluginsSettings />);
    await screen.findByText("Demo 插件");

    // 卸载收在行尾「⋯」菜单里：内置插件连菜单都不给
    expect(screen.queryByLabelText("automation.more_actions")).toBeNull();
    expect(screen.queryByText("plugins.uninstall")).toBeNull();
  });

  it("外部插件：点「卸载」弹二次确认，确认后调 DELETE 一次并用返回清单刷新", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "demo-ext",
        name: "Demo Ext",
        builtin: false,
        transport: "http",
        enabled: true,
      }),
    ]);
    mocks.uninstallPlugin.mockResolvedValue([]);
  mocks.uploadPlugin.mockResolvedValue([]);

    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    // 行尾「⋯」菜单 → 「卸载」→ 二次确认弹窗
    fireEvent.click(screen.getByLabelText("automation.more_actions"));
    fireEvent.click(await screen.findByText("plugins.uninstall"));
    expect(
      await screen.findByText("plugins.uninstall_confirm_title"),
    ).toBeTruthy();

    // 确认：DELETE 一次，清单换成空列表，卡片消失
    fireEvent.click(screen.getByText("plugins.uninstall_confirm"));

    await waitFor(() =>
      expect(mocks.uninstallPlugin).toHaveBeenCalledWith("demo-ext"),
    );
    expect(mocks.uninstallPlugin).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText("Demo Ext")).toBeNull());
    // 卸载后必须重拉市场：发现页那份清单只会在挂载时取一次，
    // 不重拉的话卸载完回去还挂着「已安装」。
    await waitFor(() => expect(mocks.fetchPluginMarket).toHaveBeenCalledTimes(2));
  });

  it("外部插件：取消确认不调 DELETE", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "demo-ext",
        name: "Demo Ext",
        builtin: false,
        transport: "http",
        enabled: true,
      }),
    ]);

    render(<PluginsSettings />);
    await screen.findByText("Demo Ext");

    fireEvent.click(screen.getByLabelText("automation.more_actions"));
    fireEvent.click(await screen.findByText("plugins.uninstall"));
    await screen.findByText("plugins.uninstall_confirm_title");

    fireEvent.click(screen.getByText("actions.cancel"));

    await waitFor(() =>
      expect(screen.queryByText("plugins.uninstall_confirm_title")).toBeNull(),
    );
    expect(mocks.uninstallPlugin).not.toHaveBeenCalled();
    // 卡片还在
    expect(screen.getByText("Demo Ext")).toBeTruthy();
  });
  it("发现：切到发现页签才显示市场清单，点安装调用 installFromMarket", async () => {
    mocks.fetchPlugins.mockResolvedValue([]);
    mocks.fetchPluginMarket.mockResolvedValue([
      {
        id: "bark",
        name: "Bark 推送",
        description: "推送到手机",
        version: "0.0.1",
        tier: "official",
        permissions: ["network"],
        hosts: ["bilibili.com"],
        platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
        installed: false,
        updateAvailable: false,
      },
    ]);
    mocks.installFromMarket.mockResolvedValue([
      plugin({ id: "bark", name: "Bark 推送", builtin: false, transport: "http" }),
    ]);

    render(<PluginsSettings />);
    // 市场清单在「发现」页签里
    fireEvent.click(screen.getByText("plugins.tab_discover"));
    await screen.findByText("Bark 推送");
    fireEvent.click(screen.getByText("plugins.market_install"));

    // 先弹安装确认：亮出权限与代抓主机，点「确认」才真正安装
    await screen.findByText("plugins.install_permissions");
    expect(screen.getAllByText("network").length).toBeGreaterThan(0);
    expect(screen.getAllByText("bilibili.com").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText("actions.confirm"));

    await waitFor(() =>
      expect(mocks.installFromMarket).toHaveBeenCalledWith("bark", "0.0.1"),
    );
  });

  it("发现：点「查看详情」弹窗渲染 README 与主页外链，未装也能看", async () => {
    mocks.fetchPlugins.mockResolvedValue([]);
    mocks.fetchPluginMarket.mockResolvedValue([
      {
        id: "bark",
        name: "Bark 推送",
        description: "推送到手机",
        version: "0.0.1",
        author: "krss",
        homepage: "https://github.com/kue02/krss/tree/main/plugins/bark",
        readmeHtml: "<h2>配置</h2><p>填 <code>device_key</code> 即可。</p>",
        tier: "official",
        platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
        installed: false,
        updateAvailable: false,
      },
    ]);

    render(<PluginsSettings />);
    fireEvent.click(screen.getByText("plugins.tab_discover"));
    await screen.findByText("Bark 推送");

    fireEvent.click(screen.getByTestId("plugin-market-item-bark"));

    // README 是后端转好的 HTML，前端消毒后渲染 —— 标题/正文/行内代码都要在
    expect(await screen.findByText("配置")).toBeTruthy();
    expect(screen.getByText("device_key")).toBeTruthy();
    const link = screen.getByText("plugins.detail_homepage").closest("a");
    expect(link?.getAttribute("href")).toBe(
      "https://github.com/kue02/krss/tree/main/plugins/bark",
    );
    // 外链必须新开标签，否则详情弹窗里点一下就把应用导走了
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toContain("noopener");
  });

  it("发现：插件没有 README 时详情弹窗给占位文案，不崩", async () => {
    mocks.fetchPlugins.mockResolvedValue([]);
    mocks.fetchPluginMarket.mockResolvedValue([
      {
        id: "bare",
        name: "裸插件",
        description: "",
        version: "0.0.1",
        platforms: { "darwin-arm64": { url: "https://x", sha256: "a", size: 1 } },
        installed: false,
        updateAvailable: false,
      },
    ]);

    render(<PluginsSettings />);
    fireEvent.click(screen.getByText("plugins.tab_discover"));
    await screen.findByText("裸插件");

    fireEvent.click(screen.getByTestId("plugin-market-item-bare"));

    expect(await screen.findByText("plugins.detail_empty")).toBeTruthy();
  });

  it("已安装页顶部不再渲染全局 Provider 选择 / 同步状态区块", async () => {
    render(<PluginsSettings />);
    await screen.findByText("Demo 插件");
    expect(screen.queryByText("plugins.providers_title")).toBeNull();
    expect(document.querySelector('[data-slot="providers"]')).toBeNull();
    expect(document.querySelector('[data-slot="sync-status"]')).toBeNull();
  });

  it("声明 sync.source 权限的插件：当前生效源卡片内渲染完整同步状态面板", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "miniflux",
        name: "Miniflux",
        enabled: true,
        icon: "miniflux",
        permissions: ["sync.source"],
      }),
    ]);
    mocks.fetchProviders.mockResolvedValue([
      {
        kind: "sync.source",
        pluginId: "miniflux",
        id: "default",
        label: "Miniflux",
        icon: "miniflux",
        order: 0,
        selected: true,
      },
    ]);
    mocks.fetchSyncSourceStatus.mockResolvedValue({
      configured: true,
      pluginId: "miniflux",
      providerId: "default",
      label: "Miniflux",
      enabled: true,
      reason: "",
      syncing: false,
      lastSyncAt: "2026-12-28T10:00:00.000Z",
      lastAttemptAt: "2026-12-28T10:00:00.000Z",
      lastError: "",
      lastWarning: "",
      pendingChanges: 3,
    });

    render(<PluginsSettings />);
    const card = await screen.findByTestId("plugin-item-miniflux");
    await waitFor(() =>
      expect(card.querySelector('[data-slot="sync-status"]')).toBeTruthy(),
    );
    expect(within(card).getByText("plugins.sync_last_sync")).toBeTruthy();
  });

  it("非当前生效的 sync.source 卡片：只给切换入口，不展示别的插件同步详情", async () => {
    mocks.fetchPlugins.mockResolvedValue([
      plugin({
        id: "miniflux",
        name: "Miniflux",
        enabled: true,
        permissions: ["sync.source"],
      }),
      plugin({
        id: "other",
        name: "Other Reader",
        enabled: true,
        permissions: ["sync.source"],
      }),
    ]);
    mocks.fetchProviders.mockResolvedValue([
      {
        kind: "sync.source",
        pluginId: "miniflux",
        id: "default",
        label: "Miniflux",
        order: 0,
        selected: true,
      },
      {
        kind: "sync.source",
        pluginId: "other",
        id: "default",
        label: "Other Reader",
        order: 1,
        selected: false,
      },
    ]);
    mocks.fetchSyncSourceStatus.mockResolvedValue({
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
    });

    render(<PluginsSettings />);
    const otherCard = await screen.findByTestId("plugin-item-other");
    expect(otherCard.querySelector('[data-slot="sync-status"]')).toBeNull();
    expect(
      within(otherCard).getByText("plugins.sync_source_set_active"),
    ).toBeTruthy();
  });

  describe("插件包", () => {
    it("搜索命中插件包但过滤掉成员插件时，打开包仍能从完整市场索引解析成员", async () => {
      const bundle = marketBundle({ plugins: [{ id: "bark" }] });
      const bark = marketItem({
        id: "bark",
        name: "Bark 推送",
        version: "0.0.1",
      });
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([bundle, bark]);
      // 搜索只返回包本身，成员插件不在展示列表里。
      mocks.searchPluginMarket.mockResolvedValue([bundle]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      await screen.findByTestId("plugin-bundle-item-starter");
      fireEvent.change(screen.getByLabelText("plugins.market_search"), {
        target: { value: "开箱即用" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "plugins.market_search" }),
      );
      await waitFor(() =>
        expect(mocks.searchPluginMarket).toHaveBeenCalledWith("开箱即用"),
      );
      await waitFor(() =>
        expect(mocks.fetchPluginMarket).toHaveBeenCalledTimes(2),
      );

      fireEvent.click(
        await screen.findByTestId("plugin-bundle-item-starter"),
      );
      const row = await screen.findByTestId("bundle-member-bark");
      expect(within(row).getByText("Bark 推送")).toBeTruthy();
      expect(within(row).getByText("v0.0.1")).toBeTruthy();
      expect(within(row).getByText("plugins.market_install")).toBeTruthy();
      expect(
        within(row).queryByText("plugins.bundle_member_unavailable"),
      ).toBeNull();
    });

    it("社区或无平台成员显示暂不可安装，不给安装按钮", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({
          plugins: [{ id: "alice/krss-plugin-foo" }],
        }),
        marketItem({
          id: "alice/krss-plugin-foo",
          name: "社区插件",
          tier: "community",
          platforms: {},
        }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      const row = await screen.findByTestId(
        "bundle-member-alice/krss-plugin-foo",
      );
      expect(
        within(row).getByText("plugins.bundle_member_not_installable_desc"),
      ).toBeTruthy();
      expect(within(row).getByText("plugins.market_unavailable")).toBeTruthy();
      expect(within(row).queryByText("plugins.market_install")).toBeNull();
    });

    it("安装进行中头部显示进度且动作禁用，收起后仍保留进度", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({ plugins: [{ id: "bili" }] }),
        marketItem({ id: "bili", name: "B站评论" }),
      ]);
      mocks.installFromMarket.mockImplementation(
        () => new Promise(() => {}),
      );

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      const row = await screen.findByTestId("bundle-member-bili");
      fireEvent.click(within(row).getByText("plugins.market_install"));
      fireEvent.click(await screen.findByText("actions.confirm"));
      await waitFor(() =>
        expect(mocks.installFromMarket).toHaveBeenCalledTimes(1),
      );

      const card = screen.getByTestId("plugin-bundle-item-starter");
      await waitFor(() =>
        expect(
          within(card).getAllByText(
            "plugins.bundle_installing_progress(done=0,total=1)",
          ).length,
        ).toBeGreaterThan(0),
      );
      const updating = within(card).getByText("plugins.market_updating");
      expect(updating.closest("button")?.disabled).toBe(true);

      // 没有包级弹窗可关：收起后头部仍保留安装中进度，重新展开成员行仍在。
      fireEvent.click(card);
      expect(screen.queryByTestId("bundle-member-bili")).toBeNull();
      expect(
        within(card).getByText(
          "plugins.bundle_installing_progress(done=0,total=1)",
        ),
      ).toBeTruthy();
      fireEvent.click(card);
      expect(await screen.findByTestId("bundle-member-bili")).toBeTruthy();
    });

    it("发现列表混排展示插件包，点击原位展开列出成员与不可用原因", async () => {
      mocks.fetchPlugins.mockResolvedValue([
        plugin({
          id: "bili",
          name: "B站评论",
          version: "0.0.1",
          builtin: false,
          transport: "http",
        }),
      ]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({
          plugins: [
            { id: "bili" },
            { id: "missing" },
            { id: "youtube", minVersion: "9.0.0" },
          ],
        }),
        marketItem({ id: "youtube", name: "YouTube 评论", version: "0.0.1" }),
        marketItem({ id: "bark", name: "Bark 推送" }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      const card = await screen.findByTestId("plugin-bundle-item-starter");
      expect(within(card).getByText("开箱即用")).toBeTruthy();
      expect(within(card).getByText("plugins.bundle_badge")).toBeTruthy();
      expect(
        within(card).getByText("plugins.bundle_members_count(count=3)"),
      ).toBeTruthy();
      await waitFor(() =>
        expect(
          within(card).getByText(
            "plugins.bundle_installed_progress(done=1,total=3)",
          ),
        ).toBeTruthy(),
      );
      // 插件与插件包混排
      expect(screen.getByTestId("plugin-market-item-bark")).toBeTruthy();

      fireEvent.click(card);
      expect(await screen.findByTestId("bundle-member-bili")).toBeTruthy();
      const biliRow = screen.getByTestId("bundle-member-bili");
      expect(within(biliRow).getByText("plugins.market_installed")).toBeTruthy();
      expect(within(biliRow).getByText("v0.0.1")).toBeTruthy();

      const missingRow = screen.getByTestId("bundle-member-missing");
      expect(
        within(missingRow).getByText("plugins.bundle_member_unavailable"),
      ).toBeTruthy();
      expect(
        within(missingRow).getByText("plugins.bundle_member_missing_desc"),
      ).toBeTruthy();

      const youtubeRow = screen.getByTestId("bundle-member-youtube");
      expect(
        within(youtubeRow).getByText(
          "plugins.bundle_member_min_version(version=9.0.0)",
        ),
      ).toBeTruthy();
      expect(
        within(youtubeRow).getByText("plugins.market_unavailable"),
      ).toBeTruthy();
    });

    it("单个成员安装走权限确认，确认后只装该成员并刷新状态", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      const initial = [
        marketBundle({ plugins: [{ id: "bili" }] }),
        marketItem({
          id: "bili",
          name: "B站评论",
          permissions: ["network"],
          hosts: ["api.bilibili.com"],
        }),
      ];
      const updated = [
        marketBundle({ plugins: [{ id: "bili" }] }),
        marketItem({
          id: "bili",
          name: "B站评论",
          permissions: ["network"],
          hosts: ["api.bilibili.com"],
          installed: true,
          installedVersion: "0.0.1",
        }),
      ];
      mocks.fetchPluginMarket
        .mockResolvedValueOnce(initial)
        .mockResolvedValue(updated);
      mocks.installFromMarket.mockResolvedValue([
        plugin({
          id: "bili",
          name: "B站评论",
          version: "0.0.1",
          builtin: false,
          transport: "http",
          enabled: false,
        }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      const row = await screen.findByTestId("bundle-member-bili");
      fireEvent.click(within(row).getByText("plugins.market_install"));

      await screen.findByText(
        "plugins.bundle_install_confirm_title(name=开箱即用,count=1)",
      );
      expect(screen.getByText(/plugins\.install_permissions/)).toBeTruthy();
      expect(screen.getByText("api.bilibili.com")).toBeTruthy();
      fireEvent.click(screen.getByText("actions.confirm"));

      await waitFor(() =>
        expect(mocks.installFromMarket).toHaveBeenCalledWith("bili", "0.0.1"),
      );
      await waitFor(() =>
        expect(
          within(screen.getByTestId("bundle-member-bili")).getByText(
            "plugins.market_installed",
          ),
        ).toBeTruthy(),
      );
      expect(screen.queryByText("plugins.consent_title")).toBeNull();
    });

    it("安装全部逐个调用安装接口；单成员失败不中断，其他成员照常安装", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      const market = [
        marketBundle({
          plugins: [{ id: "a" }, { id: "b" }, { id: "c" }],
        }),
        marketItem({ id: "a", name: "A插件", version: "1.0.0" }),
        marketItem({ id: "b", name: "B插件", version: "1.0.0" }),
        marketItem({ id: "c", name: "C插件", version: "1.0.0" }),
      ];
      mocks.fetchPluginMarket
        .mockResolvedValueOnce(market)
        .mockResolvedValue(market);
      const installedList: PluginMeta[] = [];
      mocks.installFromMarket.mockImplementation(async (id: string) => {
        if (id === "a") throw new Error("下载失败");
        installedList.push(
          plugin({
            id,
            name: `${id.toUpperCase()}插件`,
            version: "1.0.0",
            builtin: false,
            transport: "http",
            enabled: false,
          }),
        );
        return [...installedList];
      });

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      await screen.findByTestId("bundle-member-a");
      fireEvent.click(
        screen.getByText("plugins.bundle_install_all(count=3)"),
      );

      await screen.findByText(
        "plugins.bundle_install_confirm_title(name=开箱即用,count=3)",
      );
      fireEvent.click(screen.getByText("actions.confirm"));

      await waitFor(() =>
        expect(mocks.installFromMarket.mock.calls.map((call) => call[0])).toEqual(
          ["a", "b", "c"],
        ),
      );
      await waitFor(() => {
        expect(
          screen.getByTestId("bundle-member-a").textContent,
        ).toContain("plugins.install_failed(reason=下载失败)");
        expect(
          within(screen.getByTestId("bundle-member-b")).getByText(
            "plugins.market_installed",
          ),
        ).toBeTruthy();
        expect(
          within(screen.getByTestId("bundle-member-c")).getByText(
            "plugins.market_installed",
          ),
        ).toBeTruthy();
      });
    });

    it("安装记录写入失败时中止后续成员安装并显示错误", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({ plugins: [{ id: "a" }, { id: "b" }] }),
        marketItem({ id: "a", name: "A 插件" }),
        marketItem({ id: "b", name: "B 插件" }),
      ]);
      mocks.addInstalledPluginBundle.mockRejectedValueOnce(new Error("保存失败"));

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      fireEvent.click(
        await screen.findByText("plugins.bundle_install_all(count=2)"),
      );
      await screen.findByText(
        "plugins.bundle_install_confirm_title(name=开箱即用,count=2)",
      );
      fireEvent.click(screen.getByText("actions.confirm"));

      await waitFor(() =>
        expect(mocks.addInstalledPluginBundle).toHaveBeenCalledWith("starter"),
      );
      await waitFor(() =>
        expect(
          within(screen.getByTestId("plugin-bundle-item-starter")).getByText(
            "plugins.install_failed(reason=保存失败)",
          ),
        ).toBeTruthy(),
      );
      expect(mocks.installFromMarket).not.toHaveBeenCalled();
    });

    it("A 包安装中不影响 B 包的安装动作可用", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({ id: "pack-a", name: "A 包", plugins: [{ id: "a" }] }),
        marketBundle({ id: "pack-b", name: "B 包", plugins: [{ id: "b" }] }),
        marketItem({ id: "a", name: "A 插件" }),
        marketItem({ id: "b", name: "B 插件" }),
      ]);
      mocks.installFromMarket.mockImplementationOnce(
        () => new Promise(() => {}),
      );

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-pack-a"));
      const rowA = await screen.findByTestId("bundle-member-a");
      fireEvent.click(within(rowA).getByText("plugins.market_install"));
      fireEvent.click(await screen.findByText("actions.confirm"));
      await waitFor(() =>
        expect(mocks.installFromMarket).toHaveBeenCalledTimes(1),
      );

      fireEvent.click(
        await screen.findByTestId("plugin-bundle-item-pack-b"),
      );
      const rowB = await screen.findByTestId("bundle-member-b");
      const installB = within(rowB)
        .getByText("plugins.market_install")
        .closest("button");
      expect(installB?.disabled).toBe(false);
    });

    it("导入插件包成功后留在列表并自动原位展开成员", async () => {
      const imported = marketBundle({
        id: "imported:starter",
        name: "导入的包",
        tier: "imported",
        imported: true,
        source: "https://example.com/bundle.json",
        plugins: [{ id: "bili" }],
      });
      mocks.fetchPluginMarket
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          imported,
          marketItem({ id: "bili", name: "B站评论" }),
        ]);
      mocks.importPluginBundle.mockResolvedValue(imported);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      await screen.findByText("plugins.market_empty");
      fireEvent.click(screen.getByText("plugins.bundle_import"));

      const input = await screen.findByPlaceholderText(
        "plugins.bundle_import_placeholder",
      );
      fireEvent.change(input, {
        target: { value: "https://example.com/bundle.json" },
      });
      fireEvent.click(screen.getByText("plugins.bundle_import_submit"));

      await waitFor(() =>
        expect(mocks.importPluginBundle).toHaveBeenCalledWith(
          "https://example.com/bundle.json",
        ),
      );
      await screen.findByTestId("bundle-member-bili");
      expect(
        screen.getAllByText("plugins.tier_imported").length,
      ).toBeGreaterThan(0);

      // 导入成功后在原位自动展开，不弹包级详情框。
      const card = await screen.findByTestId(
        "plugin-bundle-item-imported:starter",
      );
      expect(within(card).getByText("导入的包")).toBeTruthy();
      expect(
        within(card).getByText("plugins.bundle_remove_source"),
      ).toBeTruthy();
      expect(screen.queryByText("actions.close")).toBeNull();
    });

    it("导入失败保留弹窗并显示原因", async () => {
      mocks.importPluginBundle.mockRejectedValue(
        new ApiError("缺少 plugins 字段", 400),
      );

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      await screen.findByText("plugins.market_empty");
      fireEvent.click(screen.getByText("plugins.bundle_import"));
      fireEvent.change(
        await screen.findByPlaceholderText(
          "plugins.bundle_import_placeholder",
        ),
        { target: { value: "https://example.com/bad.json" } },
      );
      fireEvent.click(screen.getByText("plugins.bundle_import_submit"));

      await screen.findByText(
        "plugins.bundle_import_failed(reason=缺少 plugins 字段)",
      );
      expect(screen.getByText("plugins.bundle_import_title")).toBeTruthy();
      expect(mocks.fetchPluginMarket).toHaveBeenCalledTimes(1);
    });

    it("导入的插件包移除来源需展开并二次确认，确认后卡片消失", async () => {
      const imported = marketBundle({
        id: "imported:starter",
        name: "导入的包",
        tier: "imported",
        imported: true,
        source: "https://example.com/bundle.json",
        plugins: [{ id: "bili" }],
      });
      mocks.fetchPluginMarket
        .mockResolvedValueOnce([imported])
        .mockResolvedValue([]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      const card = await screen.findByTestId(
        "plugin-bundle-item-imported:starter",
      );
      // 卡片行尾不再有 X，来源操作收进展开区。
      expect(within(card).queryByLabelText("plugins.bundle_remove")).toBeNull();
      fireEvent.click(card);
      fireEvent.click(
        await screen.findByText("plugins.bundle_remove_source"),
      );
      expect(
        await screen.findByText("plugins.bundle_remove_source_title"),
      ).toBeTruthy();
      expect(mocks.removeImportedPluginBundle).not.toHaveBeenCalled();
      fireEvent.click(
        await screen.findByText("plugins.bundle_remove_source_confirm"),
      );

      await waitFor(() =>
        expect(mocks.removeImportedPluginBundle).toHaveBeenCalledWith(
          "https://example.com/bundle.json",
        ),
      );
      await waitFor(() =>
        expect(
          screen.queryByTestId("plugin-bundle-item-imported:starter"),
        ).toBeNull(),
      );
    });

    it("导入包拉取失败卡片保留为不可用占位，详情里可移除", async () => {
      const failed = marketBundle({
        id: "imported:failed:abc",
        name: "https://bad.example/bundle.json",
        tier: "imported",
        imported: true,
        source: "https://bad.example/bundle.json",
        error: "插件包加载失败：404",
        plugins: [],
      });
      mocks.fetchPluginMarket.mockResolvedValue([failed]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      const card = await screen.findByTestId(
        "plugin-bundle-item-imported:failed:abc",
      );
      expect(within(card).getByText("plugins.bundle_load_failed")).toBeTruthy();
      expect(within(card).getByText("插件包加载失败：404")).toBeTruthy();

      fireEvent.click(card);
      fireEvent.click(
        await screen.findByText("plugins.bundle_remove_source"),
      );
      fireEvent.click(
        await screen.findByText("plugins.bundle_remove_source_confirm"),
      );
      await waitFor(() =>
        expect(mocks.removeImportedPluginBundle).toHaveBeenCalledWith(
          "https://bad.example/bundle.json",
        ),
      );
    });

    it("默认包卡片带默认徽标；后台安装中显示进度并禁用主按钮", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({
          id: "builtin:starter",
          name: "开箱即用",
          default: true,
          bundleInstalled: true,
          installing: true,
          plugins: [{ id: "bili" }],
        }),
        marketItem({ id: "bili", name: "B站评论" }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      const card = await screen.findByTestId(
        "plugin-bundle-item-builtin:starter",
      );
      expect(within(card).getByText("plugins.bundle_default_badge")).toBeTruthy();
      expect(
        within(card).getByText(
          "plugins.bundle_installing_progress(done=0,total=1)",
        ),
      ).toBeTruthy();
      fireEvent.click(card);
      const main = within(card)
        .getAllByRole("button")
        .find(
          (button): button is HTMLButtonElement =>
            button instanceof HTMLButtonElement &&
            Boolean(
              button.textContent?.includes(
                "plugins.bundle_installing_progress(done=0,total=1)",
              ),
            ),
        );
      expect(main?.disabled).toBe(true);
    });

    it("点击插件包成员行打开现有插件详情弹窗，不弹包级弹框", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({ plugins: [{ id: "bark" }] }),
        marketItem({ id: "bark", name: "Bark 推送" }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(await screen.findByTestId("plugin-bundle-item-starter"));
      const row = await screen.findByTestId("bundle-member-bark");
      fireEvent.click(within(row).getByText("Bark 推送"));
      expect(await screen.findByText("plugins.detail_empty")).toBeTruthy();
    });

    it("默认包成员安装走自动启用接口，确认文案说明会自动启用", async () => {
      mocks.fetchPlugins.mockResolvedValue([]);
      const market = [
        marketBundle({
          id: "builtin:starter",
          name: "开箱即用",
          default: true,
          bundleInstalled: true,
          plugins: [{ id: "bili" }],
        }),
        marketItem({ id: "bili", name: "B站评论", version: "0.0.1" }),
      ];
      mocks.fetchPluginMarket.mockResolvedValue(market);
      mocks.installDefaultBundleMember.mockResolvedValue([
        plugin({
          id: "bili",
          name: "B站评论",
          version: "0.0.1",
          builtin: false,
          transport: "http",
          enabled: true,
        }),
      ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(
        await screen.findByTestId("plugin-bundle-item-builtin:starter"),
      );
      const row = await screen.findByTestId("bundle-member-bili");
      fireEvent.click(within(row).getByText("plugins.market_install"));
      expect(
        await screen.findByText("plugins.bundle_install_confirm_intro_default"),
      ).toBeTruthy();
      fireEvent.click(screen.getByText("actions.confirm"));
      await waitFor(() =>
        expect(mocks.installDefaultBundleMember).toHaveBeenCalledWith(
          "builtin:starter",
          "bili",
          "0.0.1",
        ),
      );
      expect(mocks.installFromMarket).not.toHaveBeenCalled();
    });

    it("全部已装但无安装记录时主按钮为添加到已安装，点击后写入记录", async () => {
      const installedPlugin = plugin({
        id: "bili",
        name: "B站评论",
        version: "0.0.1",
        builtin: false,
        transport: "http",
        enabled: true,
      });
      mocks.fetchPlugins.mockResolvedValue([installedPlugin]);
      const bundle = marketBundle({
        id: "builtin:starter",
        default: true,
        bundleInstalled: false,
        plugins: [{ id: "bili" }],
      });
      mocks.fetchPluginMarket
        .mockResolvedValueOnce([
          bundle,
          marketItem({
            id: "bili",
            name: "B站评论",
            installed: true,
            installedVersion: "0.0.1",
          }),
        ])
        .mockResolvedValue([
          { ...bundle, bundleInstalled: true },
          marketItem({
            id: "bili",
            name: "B站评论",
            installed: true,
            installedVersion: "0.0.1",
          }),
        ]);

      render(<PluginsSettings />);
      fireEvent.click(screen.getByText("plugins.tab_discover"));
      fireEvent.click(
        await screen.findByTestId("plugin-bundle-item-builtin:starter"),
      );
      fireEvent.click(
        await screen.findByText("plugins.bundle_add_installed"),
      );
      await waitFor(() =>
        expect(mocks.addInstalledPluginBundle).toHaveBeenCalledWith(
          "builtin:starter",
        ),
      );
      await waitFor(() =>
        expect(
          within(
            screen.getByTestId("plugin-bundle-item-builtin:starter"),
          ).getAllByText("plugins.bundle_all_installed").length,
        ).toBeGreaterThan(0),
      );
    });

    it("已安装页展示插件包区与下方插件区，展开后可选择仅移除插件包或连同成员卸载", async () => {
      mocks.fetchPlugins.mockResolvedValue([
        plugin({
          id: "bili",
          name: "B站评论",
          version: "0.0.1",
          builtin: false,
          transport: "http",
          enabled: true,
        }),
      ]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({
          id: "builtin:starter",
          name: "开箱即用",
          default: true,
          bundleInstalled: true,
          plugins: [{ id: "bili" }],
        }),
        marketItem({
          id: "bili",
          name: "B站评论",
          installed: true,
          installedVersion: "0.0.1",
        }),
      ]);
      mocks.removeInstalledPluginBundle.mockResolvedValue({
        plugins: [],
        failed: [],
      });

      render(<PluginsSettings />);
      expect(
        await screen.findByText("plugins.bundle_installed_section"),
      ).toBeTruthy();
      expect(screen.getByText("plugins.bundle_plugins_section")).toBeTruthy();
      const card = await screen.findByTestId(
        "plugin-bundle-item-builtin:starter",
      );
      expect(
        within(card).getAllByText("plugins.bundle_all_installed"),
      ).toHaveLength(1);
      fireEvent.click(card);
      expect(
        within(card).getAllByText("plugins.bundle_all_installed"),
      ).toHaveLength(1);
      fireEvent.click(
        await screen.findByText("plugins.bundle_uninstall"),
      );
      expect(
        await screen.findByText("plugins.bundle_uninstall_title(name=开箱即用)"),
      ).toBeTruthy();
      expect(screen.getByText("plugins.bundle_uninstall_keep")).toBeTruthy();
      expect(
        screen.getByText("plugins.bundle_uninstall_members(count=1)"),
      ).toBeTruthy();
      // 默认保留插件包记录时是普通主操作，不是破坏性操作；底部也不再重复「全部已安装」按钮。
      const keepConfirm = screen
        .getByText("plugins.bundle_uninstall_confirm_keep")
        .closest("button");
      expect(keepConfirm?.className).toContain("button--primary");
      expect(keepConfirm?.className).not.toContain("button--danger");
      // 默认保留已装插件。
      fireEvent.click(screen.getByText("plugins.bundle_uninstall_confirm_keep"));
      await waitFor(() =>
        expect(mocks.removeInstalledPluginBundle).toHaveBeenCalledWith(
          "builtin:starter",
          false,
        ),
      );
    });

    it("卸载插件包选择同时卸载成员时传 uninstallMembers=true", async () => {
      mocks.fetchPlugins.mockResolvedValue([
        plugin({
          id: "bili",
          name: "B站评论",
          version: "0.0.1",
          builtin: false,
          transport: "http",
          enabled: true,
        }),
      ]);
      mocks.fetchPluginMarket.mockResolvedValue([
        marketBundle({
          id: "builtin:starter",
          name: "开箱即用",
          default: true,
          bundleInstalled: true,
          plugins: [{ id: "bili" }],
        }),
        marketItem({
          id: "bili",
          name: "B站评论",
          installed: true,
          installedVersion: "0.0.1",
        }),
      ]);

      render(<PluginsSettings />);
      const card = await screen.findByTestId(
        "plugin-bundle-item-builtin:starter",
      );
      fireEvent.click(card);
      fireEvent.click(
        await screen.findByText("plugins.bundle_uninstall"),
      );
      fireEvent.click(
        await screen.findByText("plugins.bundle_uninstall_members(count=1)"),
      );
      const memberConfirm = screen
        .getByText("plugins.bundle_uninstall_confirm_members")
        .closest("button");
      expect(memberConfirm?.className).toContain("button--danger");
      fireEvent.click(
        screen.getByText("plugins.bundle_uninstall_confirm_members"),
      );
      await waitFor(() =>
        expect(mocks.removeInstalledPluginBundle).toHaveBeenCalledWith(
          "builtin:starter",
          true,
        ),
      );
    });
  });
});
