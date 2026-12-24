import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentTypeSwitcher } from "./ContentTypeSwitcher";
import type { ContentType, ListViewType } from "@/types/api";
import type { AppearanceViewType } from "@/types/settings";

const uiState = vi.hoisted(() => ({
  viewSwitcherStyle: "panel" as "panel" | "classic" | undefined,
}));

vi.mock("@/hooks/useUISettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useUISettings")>()),
  useUISettingKey: (key: string) =>
    key === "viewSwitcherStyle" ? uiState.viewSwitcherStyle : undefined,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));

/** 让测试能塞进超出当前 6 个内置类型的未来视图（推荐/收藏）验证面板不会撑高 */
vi.mock("@/lib/content-type-meta", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/content-type-meta")>();
  const fallbackIcon = () => null;
  return {
    ...actual,
    contentTypeMeta: new Proxy(actual.contentTypeMeta, {
      get(target, prop) {
        if (typeof prop === "string" && !(prop in target)) {
          return { icon: fallbackIcon, labelKey: "content_type.article" };
        }
        return target[prop as keyof typeof target];
      },
    }),
  };
});

const counts = {
  article: 238,
  picture: 0,
  notification: 1123,
  social: 502,
  video: 40,
  podcast: 0,
};

const ALL_TYPES: ContentType[] = [
  "article",
  "social",
  "picture",
  "video",
  "podcast",
  "notification",
];

afterEach(() => {
  uiState.viewSwitcherStyle = "panel";
  cleanup();
});

function renderSwitcher(
  types: AppearanceViewType[],
  {
    active = (types.find((type) => type !== "favorites") as ListViewType | undefined) ?? "article",
    onSelect = vi.fn(),
    favoritesActive = false,
    favoritesCount = 19,
    onSelectFavorites = vi.fn(),
  }: {
    active?: ListViewType;
    onSelect?: (type: ListViewType) => void;
    favoritesActive?: boolean;
    favoritesCount?: number;
    onSelectFavorites?: () => void;
  } = {},
) {
  render(
    <ContentTypeSwitcher
      contentType={active}
      counts={counts}
      onSelect={onSelect}
      visibleViewTypes={types}
      favoritesActive={favoritesActive}
      favoritesCount={favoritesCount}
      onSelectFavorites={onSelectFavorites}
    />,
  );
  return {
    builtin: screen.getByTestId("view-switcher-builtin"),
    onSelect,
    onSelectFavorites,
  };
}

/** 打开「当前视图条」弹出的视图面板（单视图时没有触发器） */
async function openBoard() {
  const trigger = screen.getByTestId("view-switcher-trigger");
  fireEvent.click(trigger);
  const board = await screen.findByTestId("view-switcher-board");
  return { trigger, board };
}

describe("ContentTypeSwitcher「当前视图条 + 视图面板」重做（2026-12-23）", () => {
  it("一行固定 44px 的当前视图条：图标 + 名称 + 未读数，不再把视图摊成多行", () => {
    const { builtin } = renderSwitcher(ALL_TYPES);
    const trigger = within(builtin).getByTestId("view-switcher-trigger");
    expect(trigger.className).toContain("h-11");
    expect(trigger.textContent).toContain("content_type.article");
    expect(trigger.textContent).toContain("238");
    expect(trigger.getAttribute("aria-label")).toContain(
      "content_type.switch_view",
    );
    // 未读数也进触发条的无障碍名称，读屏不会漏读
    expect(trigger.getAttribute("aria-label")).toContain("238");
    // 面板默认关闭：视图选项不占任何页面高度
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
  });

  it("只有 1 个可见内容类型 + 固定推荐 → 视图条可展开，面板 2 项", async () => {
    const { builtin } = renderSwitcher(["article"]);
    expect(within(builtin).getByTestId("view-switcher-trigger")).toBeTruthy();
    const { board } = await openBoard();
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items.map((el) => el.getAttribute("data-type"))).toEqual([
      "recommended",
      "article",
    ]);
  });

  it("2 个可见视图 + 推荐：视图条 + 面板恰好 3 项（推荐固定最前）", async () => {
    renderSwitcher(["article", "video"]);
    const { board } = await openBoard();
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items.map((el) => el.getAttribute("data-type"))).toEqual([
      "recommended",
      "article",
      "video",
    ]);
  });

  it("面板两列网格、高度有上限且内部滚动：6 个视图一样高，8 个视图也不撑高", async () => {
    renderSwitcher(ALL_TYPES);
    const { board } = await openBoard();
    const grid = within(board).getAllByTestId(
      "view-switcher-board-item",
    )[0]!.parentElement!;
    // 面板标题与选项组关联，读屏能听出这是一组视图切换
    expect(
      within(board).getByRole("group", { name: "content_type.switch_view" }),
    ).toBe(grid);
    expect(grid.className).toContain("grid-cols-2");
    expect(grid.className).toContain("overflow-y-auto");
    expect(grid.className).toContain("max-h-[min(60vh,18rem)]");
    // 6 个内容类型 + 固定推荐 = 7 项
    expect(within(board).getAllByTestId("view-switcher-board-item")).toHaveLength(
      7,
    );
  });

  it("推荐/收藏共 8 个视图：面板 8 项全在、网格不增高外部", async () => {
    const eight = [
      "article",
      "social",
      "picture",
      "video",
      "podcast",
      "notification",
      "favorites",
    ] as unknown as AppearanceViewType[];
    renderSwitcher(eight);
    const { board } = await openBoard();
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items).toHaveLength(8);
    expect(items.map((el) => el.getAttribute("data-type"))).toEqual([
      "recommended",
      ...eight,
    ]);
    // 触发条仍是同一行 h-11，不随视图数变高
    expect(screen.getByTestId("view-switcher-trigger").className).toContain(
      "h-11",
    );
  });

  it("当前视图 tile 带 aria-pressed；点另一个 tile 回调 onSelect 并关闭面板", async () => {
    const { onSelect } = renderSwitcher(ALL_TYPES, { active: "video" });
    const { board } = await openBoard();
    const items = within(board).getAllByTestId("view-switcher-board-item");
    const video = items.find((el) => el.getAttribute("data-type") === "video")!;
    const article = items.find(
      (el) => el.getAttribute("data-type") === "article",
    )!;
    expect(video.getAttribute("aria-pressed")).toBe("true");
    expect(article.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(article);
    expect(onSelect).toHaveBeenCalledWith("article");
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
  });

  it("每个视图 tile 显示名称与计数（未读数不丢）", async () => {
    renderSwitcher(ALL_TYPES);
    const { board } = await openBoard();
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items[0]!.textContent).toContain("content_type.recommended");
    expect(items[1]!.textContent).toContain("content_type.article");
    expect(items[1]!.textContent).toContain("238");
    expect(items[6]!.textContent).toContain("content_type.notification");
    expect(items[6]!.textContent).toContain("1123");
  });

  it("选中 tile 不再显示右上角勾选图标，只靠底色表示当前", async () => {
    renderSwitcher(ALL_TYPES, { active: "video" });
    const { board } = await openBoard();
    const video = within(board)
      .getAllByTestId("view-switcher-board-item")
      .find((el) => el.getAttribute("data-type") === "video")!;
    expect(video.getAttribute("aria-pressed")).toBe("true");
    expect(video.querySelector("svg.lucide-check")).toBeNull();
    expect(board.querySelector("svg.lucide-check")).toBeNull();
  });
});

describe("ContentTypeSwitcher 经典样式（分段胶囊，2026-12-24）", () => {
  it("未设置/默认时按经典渲染（不是面板）", () => {
    uiState.viewSwitcherStyle = undefined;
    renderSwitcher(ALL_TYPES.slice(0, 5));
    expect(screen.getByTestId("view-switcher-classic")).toBeTruthy();
    expect(screen.queryByTestId("view-switcher-trigger")).toBeNull();
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
  });

  it("切回经典样式：渲染分段胶囊而不是当前视图条，选中项只保留原样高亮", () => {
    uiState.viewSwitcherStyle = "classic";
    const onSelect = vi.fn();
    // 推荐固定占一档：5 个可见内容类型 + 推荐 = 6 档，仍走 fit 等分撑满
    renderSwitcher(ALL_TYPES.slice(0, 5), { active: "video", onSelect });
    const classic = screen.getByTestId("view-switcher-classic");
    const items = within(classic).getAllByTestId("view-switcher-classic-item");
    expect(items).toHaveLength(6);
    expect(items.find((el) => el.getAttribute("data-type") === "video")!
      .getAttribute("aria-pressed")).toBe("true");
    expect(classic.getAttribute("data-layout")).toBe("fit");
    expect(screen.queryByTestId("view-switcher-trigger")).toBeNull();
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
    // 6 个默认视图以内沿用旧版等分撑满，不改成固定宽度轨道
    for (const item of items) {
      expect(item.className).toContain("shrink-0");
      expect(item.className).toContain("grow");
    }
    fireEvent.click(items.find((el) => el.getAttribute("data-type") === "article")!);
    expect(onSelect).toHaveBeenCalledWith("article");
  });

  it("经典样式下视图超过 6 个：固定 44px 宽单行横滑，不撑爆侧栏", () => {
    uiState.viewSwitcherStyle = "classic";
    const eight = [
      "article",
      "social",
      "picture",
      "video",
      "podcast",
      "notification",
      "favorites",
    ] as unknown as AppearanceViewType[];
    renderSwitcher(eight);
    const classic = screen.getByTestId("view-switcher-classic");
    expect(classic.getAttribute("data-layout")).toBe("rail");
    expect(classic.className).toContain("overflow-x-auto");
    expect(classic.className).toContain("overscroll-x-contain");
    for (const item of within(classic).getAllByTestId("view-switcher-classic-item")) {
      expect(item.className).toContain("w-11");
      expect(item.className).toContain("shrink-0");
    }
  });

  it("经典样式下插件视图激活时内置项不标当前，插件分组仍保留", () => {
    uiState.viewSwitcherStyle = "classic";
    const pluginViews = [
      {
        plugin: "alpha",
        id: "picks",
        label: "精选",
        icon: "star",
        kind: "custom" as const,
        entry: "index.html",
      },
    ];
    render(
      <ContentTypeSwitcher
        contentType="article"
        counts={counts}
        onSelect={() => undefined}
        visibleViewTypes={["article", "video"]}
        pluginViews={pluginViews}
        activePluginView="alpha:picks"
        onSelectPluginView={() => undefined}
      />,
    );
    const items = screen.getAllByTestId("view-switcher-classic-item");
    expect(items.map((el) => el.getAttribute("aria-pressed"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    expect(screen.getByTestId("view-switcher-plugin")).toBeTruthy();
  });
});

describe("ContentTypeSwitcher 插件视图激活态（2026-12-23 审查修复）", () => {
  const pluginViews = [
    {
      plugin: "alpha",
      id: "picks",
      label: "精选",
      icon: "star",
      kind: "custom" as const,
      entry: "index.html",
    },
  ];

  function renderWithPlugin(
    types: AppearanceViewType[],
    onSelect = vi.fn(),
    activePluginView: string | null = "alpha:picks",
  ) {
    render(
      <ContentTypeSwitcher
        contentType="article"
        counts={counts}
        onSelect={onSelect}
        visibleViewTypes={types}
        pluginViews={pluginViews}
        activePluginView={activePluginView}
        onSelectPluginView={() => undefined}
      />,
    );
    return { onSelect };
  }

  it("触发条显示实际激活的插件视图，面板不再把内置视图标成当前", async () => {
    renderWithPlugin(["article", "video"]);
    const trigger = screen.getByTestId("view-switcher-trigger");
    expect(trigger.textContent).toContain("精选");
    expect(trigger.textContent).not.toContain("content_type.article");
    expect(trigger.getAttribute("aria-label")).toContain(
      "content_type.switch_view_label:精选",
    );

    fireEvent.click(trigger);
    const board = await screen.findByTestId("view-switcher-board");
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items.map((el) => el.getAttribute("aria-pressed"))).toEqual([
      "false",
      "false",
      "false",
    ]);
  });

  it("只有 1 个内置视图 + 插件视图激活时，触发条仍可点开面板切回内置视图", async () => {
    const { onSelect } = renderWithPlugin(["article"]);
    const trigger = screen.getByTestId("view-switcher-trigger");
    fireEvent.click(trigger);
    const board = await screen.findByTestId("view-switcher-board");
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items).toHaveLength(2);
    fireEvent.click(items[1]!);
    expect(onSelect).toHaveBeenCalledWith("article");
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
  });

  it("插件视图不在列表里（回落）时仍按内置当前视图渲染", () => {
    render(
      <ContentTypeSwitcher
        contentType="article"
        counts={counts}
        onSelect={() => undefined}
        visibleViewTypes={["article", "video"]}
        pluginViews={[]}
        activePluginView={null}
      />,
    );
    const trigger = screen.getByTestId("view-switcher-trigger");
    expect(trigger.textContent).toContain("content_type.article");
    expect(trigger.textContent).toContain("238");
  });
});


describe("ContentTypeSwitcher 收藏入口（合入主树）", () => {
  it("当前样式（视图面板）：收藏排在分类视图配置的位置，带图标与计数，点击回调收藏", async () => {
    const { onSelectFavorites } = renderSwitcher(
      ["video", "favorites", "article"],
      { favoritesCount: 19 },
    );
    const trigger = screen.getByTestId("view-switcher-trigger");
    expect(trigger.textContent).toContain("content_type.video");
    fireEvent.click(trigger);
    const board = await screen.findByTestId("view-switcher-board");
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items.map((el) => el.getAttribute("data-type"))).toEqual([
      "recommended",
      "video",
      "favorites",
      "article",
    ]);
    const favorite = items[2]!;
    expect(favorite.textContent).toContain("favorites.title");
    expect(favorite.textContent).toContain("19");
    fireEvent.click(favorite);
    expect(onSelectFavorites).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("view-switcher-board")).toBeNull();
  });

  it("当前样式：停在收藏时触发条显示收藏名称与数量，内容类型 tile 不高亮", async () => {
    renderSwitcher(["article", "favorites"], {
      favoritesActive: true,
      favoritesCount: 19,
    });
    const trigger = screen.getByTestId("view-switcher-trigger");
    expect(trigger.textContent).toContain("favorites.title");
    expect(trigger.textContent).toContain("19");
    fireEvent.click(trigger);
    const board = await screen.findByTestId("view-switcher-board");
    const items = within(board).getAllByTestId("view-switcher-board-item");
    expect(items[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(items[1]!.getAttribute("aria-pressed")).toBe("false");
    expect(items[2]!.getAttribute("aria-pressed")).toBe("true");
  });

  it("隐藏收藏（visibleViewTypes 不含 favorites）后面板和经典样式都不渲染收藏入口", async () => {
    renderSwitcher(["article", "social"]);
    fireEvent.click(screen.getByTestId("view-switcher-trigger"));
    const board = await screen.findByTestId("view-switcher-board");
    expect(
      within(board).getAllByTestId("view-switcher-board-item").map((el) => el.getAttribute("data-type")),
    ).toEqual(["recommended", "article", "social"]);

    cleanup();
    uiState.viewSwitcherStyle = "classic";
    renderSwitcher(["article", "social"]);
    expect(screen.queryByTestId("view-switcher-favorites")).toBeNull();
  });

  it("经典样式（分段胶囊）：收藏和内容类型同排，选中收藏时高亮且不点亮内容类型", () => {
    uiState.viewSwitcherStyle = "classic";
    const { onSelectFavorites } = renderSwitcher(
      ["video", "favorites", "article"],
      { favoritesActive: true },
    );
    const classic = screen.getByTestId("view-switcher-classic");
    const buttons = within(classic).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    const favorite = within(classic).getByTestId("view-switcher-favorites");
    expect(favorite.getAttribute("data-active")).toBe("true");
    expect(favorite.className).toContain("bg-card");
    expect(buttons[0]!.className).not.toContain("bg-card");
    expect(buttons[1]!.className).not.toContain("bg-card");
    expect(buttons[3]!.className).not.toContain("bg-card");
    fireEvent.click(favorite);
    expect(onSelectFavorites).toHaveBeenCalledTimes(1);
  });
});
