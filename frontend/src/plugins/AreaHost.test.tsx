import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError } from "@/api";
import { AreaEntryList, AreaHostDialog, AreaQueryPanel } from "./AreaHost";
import { useAreaHostStore } from "./areaHostStore";
import { normalizeArea, type AreaContribution } from "./areas";
import { resetPluginAreas } from "./useAreas";
import type { PluginSelection } from "./types";

const mocks = vi.hoisted(() => ({
  invokePluginAction: vi.fn(),
  fetchPluginAreas: vi.fn(),
  exportPluginFiles: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    // 宿主的键直接回显，带插值的把插值拼上去（断言里能一眼看出用了哪条）
    t: (key: string, options?: Record<string, unknown>) =>
      options && "kind" in options ? `${key}:${String(options.kind)}` : key,
    i18n: { language: "zh" },
  }),
}));

vi.mock("@/stores/toast-store", () => ({ showToast: mocks.showToast }));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  invokePluginAction: mocks.invokePluginAction,
  fetchPluginAreas: mocks.fetchPluginAreas,
  exportPluginFiles: mocks.exportPluginFiles,
}));

const DICTIONARIES = {
  "feed-health": {
    zh: {
      title: "订阅源健康检查",
      description: "逐个检查订阅源",
      "search.placeholder": "搜索订阅源",
      "row.probe": "探测",
      "row.details": "详情",
      "state.loading.title": "正在检查…",
      "state.empty.title": "没有订阅源",
      "state.empty.description": "先添加一个订阅源",
      "state.error.title": "检查失败",
    },
    en: {
      title: "Feed health check",
      description: "Check every feed",
      "search.placeholder": "Search feeds",
      "row.probe": "Probe",
      "row.details": "Details",
      "state.loading.title": "Checking…",
      "state.empty.title": "No feeds",
      "state.empty.description": "Add a feed first",
      "state.error.title": "Check failed",
    },
  },
};

/** 任务书里的示例插件夹具（键名以 area.go 为准）。 */
const AREA_FIXTURE = {
  id: "feed-health:health",
  plugin: "feed-health",
  area: "settings.general",
  title: { $t: "title" },
  description: { $t: "description" },
  icon: "activity",
  order: 10,
  visible: true,
  source: "plugin:feed-health",
  selection: "none",
  query: {
    action: "check",
    auto: true,
    debounceMs: 400,
    placeholder: { $t: "search.placeholder" },
    item: { component: "list-item" },
    actions: [
      { id: "probe", label: { $t: "row.probe" }, icon: "refresh", style: "default" },
      {
        id: "details",
        label: { $t: "row.details" },
        icon: "info",
        style: "primary",
        confirm: "确定查看详情？",
      },
    ],
    states: {
      loading: { title: { $t: "state.loading.title" }, rows: 3 },
      empty: {
        title: { $t: "state.empty.title" },
        description: { $t: "state.empty.description" },
        icon: "inbox",
      },
      error: { title: { $t: "state.error.title" } },
    },
  },
  requirePermissions: ["feeds:read"],
};

const ROW_A = { key: "a", props: { title: "订阅源 A", subtitle: "https://a.example/feed" } };
const ROW_B = { key: "b", props: { title: "订阅源 B" } };
const NO_SELECTION: PluginSelection = {};

function area(overrides: Record<string, unknown> = {}): AreaContribution {
  const normalized = normalizeArea({ ...AREA_FIXTURE, ...overrides });
  if (!normalized) throw new Error("夹具被 normalizeArea 拒了");
  return normalized;
}

/** 只有动作、没有数据源的贡献（用来测未知 kind / 403 / modal 结果）。 */
function actionArea(overrides: Record<string, unknown> = {}): AreaContribution {
  const { query: _query, ...rest } = AREA_FIXTURE;
  const normalized = normalizeArea({ ...rest, action: "check", ...overrides });
  if (!normalized) throw new Error("夹具被 normalizeArea 拒了");
  return normalized;
}

function Wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <AreaHostDialog />
    </QueryClientProvider>
  );
}

function renderHost(children: ReactNode) {
  return render(<Wrapper>{children}</Wrapper>);
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);

/** react-aria 的 `onPress` 认「按下 → 松开 → click」这一串，单发 click 不算。 */
function press(element: Element) {
  fireEvent.mouseDown(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

beforeEach(() => {
  vi.clearAllMocks();
  useAreaHostStore.getState().clear();
  // 贡献表是模块级小仓：每个用例从「还没拉过」开始，别让上一个用例的字典漏过来
  resetPluginAreas();
  mocks.fetchPluginAreas.mockResolvedValue({
    areas: [],
    dictionaries: DICTIONARIES,
    capabilities: [],
  });
});

afterEach(() => {
  cleanup();
  useAreaHostStore.getState().clear();
});

describe("area 挂点：没有贡献就零残留", () => {
  it("这个 area 一条贡献都没有 ⇒ 什么都不渲染", () => {
    const { container } = renderHost(
      <AreaEntryList area="sidebar" contributions={[]} variant="block" wrapperClassName="space-y-2" />,
    );
    expect(container.querySelector('[data-slot="plugin-area-list"]')).toBeNull();
    expect(container.querySelector('[data-slot="plugin-area-block"]')).toBeNull();
    expect(container.querySelector('[data-slot="plugin-area-button"]')).toBeNull();
  });

  it("别的 area 的贡献、入口不合法的贡献、visible=false 的贡献都不画", () => {
    // normalizeArea 会直接把 visible=false 的贡献拒掉；这里手搓一条，测宿主渲染层自己也不画
    const invisible: AreaContribution = { ...actionArea(), visible: false };
    const { container } = renderHost(
      <AreaEntryList
        area="sidebar"
        contributions={[
          area(), // area 是 settings.general，不是 sidebar
          invisible,
          normalizeArea({
            id: "feed-health:bare",
            plugin: "feed-health",
            area: "sidebar",
            title: { $t: "title" },
          }) as AreaContribution, // 既没 action 也没 modal / query
        ]}
        variant="block"
        wrapperClassName="space-y-2"
      />,
    );
    expect(container.querySelector('[data-slot="plugin-area-list"]')).toBeNull();
    expect(screen.queryByText("订阅源健康检查")).toBeNull();
  });
});

describe("插件 i18n", () => {
  it("贡献里的 {$t:key} 按当前语言解析成插件字典里的文案", async () => {
    renderHost(
      <AreaEntryList area="settings.general" contributions={[area()]} variant="block" />,
    );
    expect(await screen.findByText("订阅源健康检查")).toBeTruthy();
    expect(screen.getByText("逐个检查订阅源")).toBeTruthy();
  });

  it("字典里缺这个键 ⇒ 回落成键本身，不显示空串", async () => {
    renderHost(
      <AreaEntryList
        area="settings.general"
        contributions={[area({ title: { $t: "missing.key" } })]}
        variant="block"
      />,
    );
    expect(await screen.findByText("missing.key")).toBeTruthy();
  });
});

describe("异步数据源：三态由宿主画", () => {
  it("loading：骨架行数按 states.loading.rows", async () => {
    let release: (value: unknown) => void = () => {};
    mocks.invokePluginAction.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);

    await waitFor(() => expect(slot("plugin-area-loading")).not.toBeNull());
    // 字典是异步拉来的：先回落宿主文案，字典到了才换成插件的
    await waitFor(() => expect(screen.getByText("正在检查…")).toBeTruthy());
    expect(slot("plugin-area-loading")?.querySelector("div")?.childElementCount).toBe(3);

    release({ kind: "data", payload: { items: [ROW_A], total: 1 } });
    await waitFor(() => expect(slot("plugin-area-loading")).toBeNull());
  });

  it("empty：插件回空列表 ⇒ 画 states.empty 的文案", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "data", payload: { items: [], total: 0 } });

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);

    await waitFor(() => expect(slot("plugin-area-empty")).not.toBeNull());
    expect(screen.getByText("没有订阅源")).toBeTruthy();
    expect(screen.getByText("先添加一个订阅源")).toBeTruthy();
  });

  it("error：403（未授权）⇒ 宿主错误态，带后端给的原文，不崩", async () => {
    mocks.invokePluginAction.mockRejectedValue(
      new ApiError("插件未获授权：缺少 feeds:read", 403),
    );

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);

    await waitFor(() => expect(slot("plugin-area-error")).not.toBeNull());
    expect(screen.getByText("检查失败")).toBeTruthy();
    const error = slot("plugin-area-error");
    expect(error?.textContent).toContain("plugin_area.error.forbidden");
    expect(error?.textContent).toContain("插件未获授权：缺少 feeds:read");
  });

  it("error：插件没响应（502）⇒ 宿主错误态", async () => {
    mocks.invokePluginAction.mockRejectedValue(new ApiError("插件没有响应", 502));

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);

    await waitFor(() => expect(slot("plugin-area-error")).not.toBeNull());
    expect(slot("plugin-area-error")?.textContent).toContain("plugin_area.error.unreachable");
  });

  it("states.* 缺省 ⇒ 用宿主内置文案", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "data", payload: { items: [], total: 0 } });
    const bare = area({ query: { ...AREA_FIXTURE.query, states: undefined } });

    renderHost(<AreaQueryPanel contribution={bare} selection={NO_SELECTION} />);

    await waitFor(() => expect(slot("plugin-area-empty")).not.toBeNull());
    expect(screen.getByText("plugin_area.state.empty.title")).toBeTruthy();
  });
});

describe("行内动作", () => {
  it("把该行 {key, props} 作为 payload、连同 area 与输入框内容传给插件", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "data", payload: { items: [ROW_A], total: 1 } });

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);
    await screen.findByText("订阅源 A");

    press(screen.getByRole("button", { name: "探测" }));

    await waitFor(() =>
      expect(mocks.invokePluginAction).toHaveBeenCalledWith(
        "feed-health",
        "probe",
        expect.objectContaining({
          surface: "settings.general",
          query: "",
          payload: { key: "a", props: ROW_A.props },
        }),
      ),
    );
  });

  it("带 confirm 的动作：先弹宿主确认框，确认后才调", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "data", payload: { items: [ROW_A], total: 1 } });

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);
    await screen.findByText("订阅源 A");
    mocks.invokePluginAction.mockClear();

    press(screen.getByRole("button", { name: "详情" }));
    expect(await screen.findByTestId("plugin-area-confirm")).toBeTruthy();
    expect(screen.getByText("确定查看详情？")).toBeTruthy();
    expect(mocks.invokePluginAction).not.toHaveBeenCalled();

    press(screen.getByRole("button", { name: "plugin_area.confirm.ok" }));
    await waitFor(() =>
      expect(mocks.invokePluginAction).toHaveBeenCalledWith(
        "feed-health",
        "details",
        expect.objectContaining({ payload: { key: "a", props: ROW_A.props } }),
      ),
    );
  });

  it("动作回 kind=data ⇒ 刷新当前列表", async () => {
    mocks.invokePluginAction
      .mockResolvedValueOnce({ kind: "data", payload: { items: [ROW_A], total: 1 } })
      .mockResolvedValueOnce({ kind: "data", payload: { items: [ROW_A, ROW_B], total: 2 } })
      .mockResolvedValue({ kind: "data", payload: { items: [ROW_A, ROW_B], total: 2 } });

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);
    await screen.findByText("订阅源 A");

    press(screen.getByRole("button", { name: "探测" }));

    expect(await screen.findByText("订阅源 B")).toBeTruthy();
    expect(mocks.invokePluginAction).toHaveBeenCalledTimes(3);
  });

  it("行内动作失败（422 插件自己报错）⇒ 行内错误态，不影响列表", async () => {
    mocks.invokePluginAction
      .mockResolvedValueOnce({ kind: "data", payload: { items: [ROW_A], total: 1 } })
      .mockRejectedValue(new ApiError("探测超时：目标站点没有响应", 422));

    renderHost(<AreaQueryPanel contribution={area()} selection={NO_SELECTION} />);
    await screen.findByText("订阅源 A");

    press(screen.getByRole("button", { name: "探测" }));

    await waitFor(() => expect(slot("plugin-area-row-error")).not.toBeNull());
    expect(slot("plugin-area-row-error")?.textContent).toContain("plugin_area.error.plugin_reported");
    expect(slot("plugin-area-row-error")?.textContent).toContain("探测超时：目标站点没有响应");
    expect(screen.getByText("订阅源 A")).toBeTruthy();
  });
});

describe("动作结果分派", () => {
  it("未知 kind：不摊 JSON，渲染宿主自己的提示态", async () => {
    mocks.invokePluginAction.mockResolvedValue({
      kind: "hologram",
      payload: { secret: "不该被画出来" },
    });

    renderHost(
      <AreaEntryList area="settings.general" contributions={[actionArea()]} variant="block" />,
    );
    press(await screen.findByRole("button", { name: "plugin_area.run" }));

    expect(await screen.findByTestId("plugin-area-notice")).toBeTruthy();
    expect(screen.getByText("plugin_area.unknown_kind:hologram")).toBeTruthy();
    expect(document.body.textContent).not.toContain("不该被画出来");
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("kind=modal：payload 是 ModalSpec ⇒ 宿主模态框里画声明式组件树", async () => {
    mocks.invokePluginAction.mockResolvedValue({
      kind: "modal",
      payload: {
        title: "订阅源详情",
        body: [
          { type: "list-item", props: { title: "订阅源 A", subtitle: "https://a.example/feed" } },
          { type: "alert", props: { tone: "warning", title: "注意", description: "最近一次抓取超时" } },
        ],
      },
    });

    renderHost(
      <AreaEntryList area="settings.general" contributions={[actionArea()]} variant="block" />,
    );
    press(await screen.findByRole("button", { name: "plugin_area.run" }));

    expect(await screen.findByTestId("plugin-area-modal")).toBeTruthy();
    expect(screen.getByText("订阅源详情")).toBeTruthy();
    expect(screen.getByText("最近一次抓取超时")).toBeTruthy();
  });

  it("kind=modal 但 payload 形状不对 ⇒ 宿主只说形状不对，不替插件猜", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "modal", payload: { html: "<b>x</b>" } });

    renderHost(
      <AreaEntryList area="settings.general" contributions={[actionArea()]} variant="block" />,
    );
    press(await screen.findByRole("button", { name: "plugin_area.run" }));

    expect(await screen.findByTestId("plugin-area-notice")).toBeTruthy();
    expect(screen.getByText("plugin_area.invalid_payload:modal")).toBeTruthy();
    expect(document.body.querySelector("b")).toBeNull();
  });

  it("toast：插件给一句话 ⇒ 弹宿主提示", async () => {
    mocks.invokePluginAction.mockResolvedValue({ kind: "toast", message: "已刷新 2 个订阅源" });

    renderHost(
      <AreaEntryList area="settings.general" contributions={[actionArea()]} variant="block" />,
    );
    press(await screen.findByRole("button", { name: "plugin_area.run" }));

    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("已刷新 2 个订阅源"));
    expect(screen.queryByTestId("plugin-area-notice")).toBeNull();
  });

  it("动作被 403（贡献声明的能力没授权）⇒ 宿主错误态", async () => {
    mocks.invokePluginAction.mockRejectedValue(new ApiError("插件未获授权：缺少 feeds:read", 403));

    renderHost(
      <AreaEntryList area="settings.general" contributions={[actionArea()]} variant="block" />,
    );
    press(await screen.findByRole("button", { name: "plugin_area.run" }));

    const notice = await screen.findByTestId("plugin-area-notice");
    expect(notice.textContent).toContain("plugin_area.error.forbidden");
    expect(notice.textContent).toContain("插件未获授权：缺少 feeds:read");
  });

  it("贡献自带 modal：点开就是宿主模态框", async () => {
    const withModal = actionArea({
      action: undefined,
      modal: {
        title: { $t: "title" },
        body: [{ type: "list-item", props: { title: "订阅源 A" } }],
      },
    });

    renderHost(<AreaEntryList area="settings.general" contributions={[withModal]} variant="block" />);
    press(await screen.findByRole("button", { name: "plugin_area.open" }));

    expect(await screen.findByTestId("plugin-area-modal")).toBeTruthy();
    expect(screen.getAllByText("订阅源健康检查").length).toBeGreaterThan(0);
    expect(screen.getByText("订阅源 A")).toBeTruthy();
    expect(mocks.invokePluginAction).not.toHaveBeenCalled();
  });
});
