import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EntryViewOptions } from "./EntryViewOptions";
import { useSettingsModalStore } from "@/stores/settings-modal-store";

/**
 * 条目栏「查看选项」面板：档位点选即生效、选中态高亮、文章视图独有「打开文章」
 * 区块（推入方向 + 覆盖开关）、底部深链入口。设置读写全部打桩到 hook 层，
 * 不碰真实 localStorage / 服务端同步。
 */
const state = vi.hoisted(() => ({
  articleLayout: "list",
  notificationLayout: "timeline",
  pictureLayout: "grid",
  videoLayout: "grid",
  articlePushDirection: "right",
  articleCoverList: false,
}));

const actions = vi.hoisted(() => ({
  setArticleLayout: vi.fn(),
  setPictureLayout: vi.fn(),
  setArticlePushDirection: vi.fn(),
  setArticleCoverList: vi.fn(),
}));

const setUISetting = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/hooks/useUISettings", () => ({
  useUISettingKey: (key: string) => state[key as keyof typeof state],
  useUISettingActions: () => actions,
  setUISetting,
}));

function openPanel() {
  fireEvent.click(screen.getByTestId("entry-view-options-trigger"));
  return screen.getByRole("dialog");
}

describe("EntryViewOptions · 密度档位", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsModalStore.setState({
      open: false,
      initialTab: null,
      appearanceRequest: null,
    });
  });

  it("文章视图：按 order 渲染档位，点选调用 setArticleLayout 且不关闭面板", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader", "rows"]}
      />,
    );
    const dialog = openPanel();

    expect(
      within(dialog).getByTestId("view-option-list"),
    ).toBeTruthy();
    expect(
      within(dialog).getByTestId("view-option-inoreader"),
    ).toBeTruthy();
    expect(within(dialog).getByTestId("view-option-rows")).toBeTruthy();

    fireEvent.click(within(dialog).getByTestId("view-option-rows"));
    expect(actions.setArticleLayout).toHaveBeenCalledWith("rows");
    // 点选不关闭面板：面板仍在
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("order 过滤：实验档关闭时 rows 不出现", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    expect(within(dialog).queryByTestId("view-option-rows")).toBeNull();
    expect(within(dialog).getByTestId("view-option-inoreader")).toBeTruthy();
  });

  it("通知视图：点选写 notificationLayout，且不出现「打开文章」区块", () => {
    render(
      <EntryViewOptions
        view="notification"
        current="timeline"
        order={["timeline", "cards"]}
      />,
    );
    const dialog = openPanel();
    expect(
      within(dialog).queryByText("entry.view_options_open_article"),
    ).toBeNull();

    fireEvent.click(within(dialog).getByTestId("view-option-cards"));
    expect(setUISetting).toHaveBeenCalledWith("notificationLayout", "cards");
  });

  it("图片视图：点选调用 setPictureLayout", () => {
    render(
      <EntryViewOptions
        view="picture"
        current="grid"
        order={["grid", "hover"]}
      />,
    );
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("view-option-hover"));
    expect(actions.setPictureLayout).toHaveBeenCalledWith("hover");
  });

  it("视频视图：点选归一后写 videoLayout", () => {
    render(
      <EntryViewOptions view="video" current="grid" order={["grid", "list"]} />,
    );
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("view-option-list"));
    expect(setUISetting).toHaveBeenCalledWith("videoLayout", "list");
  });

  it("当前档选中态：aria-pressed=true，其余为 false", () => {
    render(
      <EntryViewOptions
        view="notification"
        current="cards"
        order={["timeline", "cards"]}
      />,
    );
    const dialog = openPanel();
    expect(
      within(dialog).getByTestId("view-option-cards").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(dialog)
        .getByTestId("view-option-timeline")
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe("EntryViewOptions · 打开文章（仅文章视图）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.articlePushDirection = "right";
    state.articleCoverList = false;
  });

  it("渲染四档推入方向，点选调用 setArticlePushDirection", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    for (const direction of ["right", "bottom", "down", "none"]) {
      expect(
        within(dialog).getByTestId(`push-direction-${direction}`),
      ).toBeTruthy();
    }
    fireEvent.click(within(dialog).getByTestId("push-direction-bottom"));
    expect(actions.setArticlePushDirection).toHaveBeenCalledWith("bottom");
  });

  it("方向为「向下」时隐藏覆盖条目栏开关行", () => {
    state.articlePushDirection = "down";
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    expect(
      within(dialog).queryByLabelText("appearance_view.article_cover_list"),
    ).toBeNull();
  });

  it("其它方向：覆盖开关可见，切换调用 setArticleCoverList", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    const switchEl = within(dialog).getByLabelText(
      "appearance_view.article_cover_list",
    );
    fireEvent.click(switchEl);
    expect(actions.setArticleCoverList).toHaveBeenCalledWith(true);
  });

  it("非文章视图不渲染推入方向区块", () => {
    render(
      <EntryViewOptions
        view="picture"
        current="grid"
        order={["grid", "hover"]}
      />,
    );
    const dialog = openPanel();
    expect(within(dialog).queryByTestId("push-direction-right")).toBeNull();
  });
});

describe("EntryViewOptions · 底部深链与关闭", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsModalStore.setState({
      open: false,
      initialTab: null,
      appearanceRequest: null,
    });
  });

  it("点「布局和外观…」写入外观深链请求并关闭面板", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    openPanel();
    fireEvent.click(screen.getByTestId("entry-view-options-open-settings"));

    expect(useSettingsModalStore.getState().appearanceRequest).toBe("article");
    expect(useSettingsModalStore.getState().initialTab).toBe("appearance");
    // 面板已关闭：不再有 dialog
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("通知视图深链落点为 notification", () => {
    render(
      <EntryViewOptions
        view="notification"
        current="timeline"
        order={["timeline", "cards"]}
      />,
    );
    openPanel();
    fireEvent.click(screen.getByTestId("entry-view-options-open-settings"));
    expect(useSettingsModalStore.getState().appearanceRequest).toBe(
      "notification",
    );
  });

  it("Esc 关闭面板", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    // RAC 打开后焦点落在弹层（真实浏览器行为）；jsdom 下手动聚焦后再派发 Esc。
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("点击外部关闭面板", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    openPanel();
    // RAC 在 pointerdown 记录按压、click 时判定是否外部交互（与真实浏览器事件序列一致）。
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
