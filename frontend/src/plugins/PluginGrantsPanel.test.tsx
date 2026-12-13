import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PluginGrantsPanel } from "./PluginGrantsPanel";
import { resetPluginAreas } from "./useAreas";
import type { PluginGrants, PluginGrantsInput } from "./grants";

const mocks = vi.hoisted(() => ({
  fetchPluginGrants: vi.fn(),
  savePluginGrants: vi.fn(),
  fetchPluginAreas: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

vi.mock("@/stores/toast-store", () => ({ showToast: mocks.showToast }));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  fetchPluginGrants: mocks.fetchPluginGrants,
  savePluginGrants: mocks.savePluginGrants,
  fetchPluginAreas: mocks.fetchPluginAreas,
}));

const GRANTS: PluginGrants = {
  pluginId: "feed-health",
  builtin: false,
  seeded: true,
  capabilities: ["feeds:read", "network"],
  capabilityEntries: [
    { value: "feeds:read", granted: true, source: "user" },
    { value: "network", granted: false, source: null },
  ],
  hostEntries: [{ value: "example.com", granted: true, source: "migration" }],
};

function echo(input: PluginGrantsInput): PluginGrants {
  const patch = (entries: PluginGrants["capabilityEntries"], values: string[]) =>
    entries.map((entry) => ({
      ...entry,
      granted: values.includes(entry.value),
      source: values.includes(entry.value) ? ("user" as const) : null,
    }));
  return {
    ...GRANTS,
    capabilityEntries: patch(GRANTS.capabilityEntries, input.capabilities),
    hostEntries: patch(GRANTS.hostEntries, input.hosts),
  };
}

/** 面板不依赖 QueryClientProvider：宿主插件页的既有单测都没包它 */
function setup() {
  return render(<PluginGrantsPanel pluginId="feed-health" />);
}

/** 开关顺序 = 能力组（声明顺序）→ 域名组（声明顺序） */
const switches = () => screen.getAllByRole("switch");

function switchAt(index: number): HTMLInputElement {
  const item = switches()[index];
  if (!item) throw new Error(`没有第 ${index} 个开关`);
  return item as HTMLInputElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPluginAreas();
  mocks.fetchPluginAreas.mockResolvedValue({ areas: [], dictionaries: {}, capabilities: [] });
  mocks.fetchPluginGrants.mockResolvedValue(GRANTS);
  mocks.savePluginGrants.mockImplementation(async (_id: string, input: PluginGrantsInput) =>
    echo(input),
  );
});

afterEach(cleanup);

describe("PluginGrantsPanel", () => {
  it("每个声明的能力 / 域名一个开关，并标出这条授权是谁写的", async () => {
    setup();

    await waitFor(() => expect(screen.getByText("feeds:read")).toBeTruthy());
    expect(screen.getByText("network")).toBeTruthy();
    expect(screen.getByText("example.com")).toBeTruthy();
    expect(screen.getByText("plugin_grants.capabilities")).toBeTruthy();
    expect(screen.getByText("plugin_grants.hosts")).toBeTruthy();

    // 手动开的 / 升级播种的 / 没授权的
    expect(screen.getByText("plugin_grants.source.user")).toBeTruthy();
    expect(screen.getByText("plugin_grants.source.migration")).toBeTruthy();
    expect(screen.getByText("plugin_grants.ungranted")).toBeTruthy();

    expect(switches()).toHaveLength(3);
    // HeroUI 的 Switch 是一颗 role=switch 的 checkbox：状态看 checked
    expect(switches().map((item) => (item as HTMLInputElement).checked)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("切换开关 ⇒ PUT 整份替换（只带已授权的词 / 域名），成功后重新拉 areas 贡献表", async () => {
    setup();
    await waitFor(() => expect(screen.getByText("network")).toBeTruthy());

    fireEvent.click(switchAt(1));

    await waitFor(() =>
      expect(mocks.savePluginGrants).toHaveBeenCalledWith("feed-health", {
        capabilities: ["feeds:read", "network"],
        hosts: ["example.com"],
      }),
    );
    // 授权变了 ⇒ 贡献级 requirePermissions 的下发结果也变了：重新拉一次
    await waitFor(() => expect(mocks.fetchPluginAreas).toHaveBeenCalled());
    // 后端回执对齐：这条现在是「手动」
    await waitFor(() => expect(screen.getAllByText("plugin_grants.source.user")).toHaveLength(3));
  });

  it("关掉一个已授权的域名 ⇒ 域名不再出现在 PUT 里", async () => {
    setup();
    await waitFor(() => expect(screen.getByText("example.com")).toBeTruthy());

    fireEvent.click(switchAt(2));

    await waitFor(() =>
      expect(mocks.savePluginGrants).toHaveBeenCalledWith("feed-health", {
        capabilities: ["feeds:read"],
        hosts: [],
      }),
    );
  });

  it("保存失败（后端 400）⇒ 提示后端原文，开关回滚", async () => {
    setup();
    await waitFor(() => expect(screen.getByText("network")).toBeTruthy());
    mocks.savePluginGrants.mockRejectedValue(new Error("只能授予声明里有的能力词"));

    fireEvent.click(switchAt(1));

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith(
        "plugin_grants.save_failed：只能授予声明里有的能力词",
      ),
    );
    await waitFor(() => expect(switchAt(1).checked).toBe(false));
  });

  it("读不到授权（老后端没这个接口）⇒ 整块不渲染，不给用户一组点不动的开关", async () => {
    mocks.fetchPluginGrants.mockRejectedValue(new Error("404"));
    const { container } = setup();

    await waitFor(() => expect(mocks.fetchPluginGrants).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('[data-slot="plugin-grants"]')).toBeNull());
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("内置插件（后端不逐条授权）⇒ 开关全部禁用", async () => {
    mocks.fetchPluginGrants.mockResolvedValue({ ...GRANTS, builtin: true });
    setup();

    await waitFor(() => expect(screen.getByText("plugin_grants.builtin")).toBeTruthy());
    expect(switches().every((item) => item.hasAttribute("disabled") || item.getAttribute("aria-disabled") === "true")).toBe(true);
  });

  it("插件什么都没声明 ⇒ 只说「没有可授权的项」，不画空组", async () => {
    mocks.fetchPluginGrants.mockResolvedValue({
      ...GRANTS,
      capabilityEntries: [],
      hostEntries: [],
    });
    setup();

    await waitFor(() => expect(screen.getByText("plugin_grants.empty")).toBeTruthy());
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
