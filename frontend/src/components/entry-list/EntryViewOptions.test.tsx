import { useEffect, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EntryViewOptions } from "./EntryViewOptions";

/**
 * 清空模块级续开请求：挂载-卸载一个其它视图实例，其挂载 effect 会清掉残留请求，
 * 避免前一个用例点选后留下的请求串到下一个用例。
 */
function resetReopenState() {
  const { unmount } = render(
    <EntryViewOptions view="video" current="grid" order={["grid"]} />,
  );
  unmount();
}

/**
 * 条目栏「查看选项」面板：档位点选即生效、选中态高亮、文章视图独有「打开文章」
 * 区块（推入方向 + 覆盖开关）、关闭方式与样式约束。设置读写全部打桩到 hook 层，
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
    resetReopenState();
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
    resetReopenState();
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

describe("EntryViewOptions · 关闭与样式约束", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReopenState();
  });

  it("不含「布局和外观…」底部入口", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    expect(
      within(dialog).queryByTestId("entry-view-options-open-settings"),
    ).toBeNull();
    expect(
      within(dialog).queryByText("entry.layout_and_appearance"),
    ).toBeNull();
  });

  it("选项卡片只靠边框表达选中态，不带 hover/transition/scale 等悬浮类", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    const activeCard = within(dialog).getByTestId("view-option-list");
    const inactiveCard = within(dialog).getByTestId("view-option-inoreader");
    const activeBox = activeCard.firstElementChild as HTMLElement;
    const inactiveBox = inactiveCard.firstElementChild as HTMLElement;

    expect(activeBox.className).toContain("border-primary");
    expect(inactiveBox.className).toContain("border-border/70");
    expect(activeBox.className).not.toContain("ring-primary");
    expect(activeBox.className).not.toContain("bg-primary/5");
    for (const box of [activeBox, inactiveBox]) {
      expect(box.className).not.toMatch(/hover:|group-hover:|transition|scale|translate|bg-background/);
    }
    // 外框按钮同样不带悬浮类
    for (const card of [activeCard, inactiveCard]) {
      expect(card.className).not.toMatch(/hover:|transition|scale|translate/);
    }
    // 推入方向卡片同样约束
    const directionCard = within(dialog).getByTestId("push-direction-right");
    expect(directionCard.className).not.toMatch(/hover:|transition|scale|translate/);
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

describe("EntryViewOptions · 边界与跨重挂续开", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReopenState();
    state.articlePushDirection = "right";
    state.articleCoverList = false;
  });

  it("当前档不在 order 里：没有选中态，其它可见档仍可点选生效", () => {
    render(
      <EntryViewOptions
        view="article"
        current="rows"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    const densityButtons = ["view-option-list", "view-option-inoreader"].map(
      (id) => within(dialog).getByTestId(id),
    );
    expect(
      densityButtons.filter(
        (btn) => btn.getAttribute("aria-pressed") === "true",
      ),
    ).toHaveLength(0);
    fireEvent.click(within(dialog).getByTestId("view-option-inoreader"));
    expect(actions.setArticleLayout).toHaveBeenCalledWith("inoreader");
  });

  it("选项组带可访问名（role=group），按钮用 aria-pressed 而非 radio", () => {
    render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    expect(
      within(dialog).getByRole("group", { name: "entry.view_options_density" }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("group", {
        name: "entry.view_options_open_article",
      }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("radio")).toBeNull();
  });

  /** 模拟真实宿主：点选 setter 引发父级结构变化 → 整个面板同一次提交里卸载重挂 */
  function RemountHarness() {
    const [inline, setInline] = useState(false);
    useEffect(() => {
      remountHost = () => setInline((value) => !value);
    });
    return (
      <div key={inline ? "inline" : "columns"}>
        <EntryViewOptions
          view="article"
          current={inline ? "inoreader" : "list"}
          order={["list", "inoreader"]}
        />
      </div>
    );
  }
  let remountHost: () => void = () => {};

  it("点选布局后宿主重挂（切合列/覆盖导致 EntryList 重新挂载）：面板按续开请求保持打开", () => {
    actions.setArticleLayout.mockImplementation(() => remountHost());
    const first = render(<RemountHarness />);
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("view-option-inoreader"));
    expect(actions.setArticleLayout).toHaveBeenCalledWith("inoreader");
    // 同名面板由新实例续开，仍是打开态且选中态跟随新 current
    const reopened = screen.getByRole("dialog");
    expect(
      within(reopened).getByTestId("view-option-inoreader").getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    first.unmount();
  });

  it("点选推入方向后重挂同样续开；其它视图不会误开", () => {
    actions.setArticlePushDirection.mockImplementation(() => remountHost());
    const first = render(<RemountHarness />);
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("push-direction-down"));
    expect(actions.setArticlePushDirection).toHaveBeenCalledWith("down");
    expect(screen.getByRole("dialog")).toBeTruthy();
    first.unmount();
    // 续开请求已被新实例消费：换视图重挂不应自动打开
    render(
      <EntryViewOptions
        view="notification"
        current="timeline"
        order={["timeline", "cards"]}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("宿主异步重挂（真实提交延迟约 16ms）：请求在窗口内仍命中，面板续开", async () => {
    actions.setArticlePushDirection.mockImplementation((direction: string) => {
      state.articlePushDirection = direction;
      // 真实浏览器里重挂发生在点击之后的异步提交，不是同步重挂
      setTimeout(() => remountHost(), 20);
    });
    const first = render(<RemountHarness />);
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("push-direction-down"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const reopened = screen.getByRole("dialog");
    expect(
      within(reopened)
        .getByTestId("push-direction-down")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    first.unmount();
  });

  it("宿主没重挂时请求不跨视图误开，且 300ms 窗口过期后同视图挂载也不自动打开", () => {
    const first = render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    openPanel();
    fireEvent.click(screen.getByTestId("view-option-inoreader"));
    first.unmount();
    // 其它视图挂载：不自动打开，并清掉 article 的残留请求
    const other = render(
      <EntryViewOptions
        view="notification"
        current="timeline"
        order={["timeline", "cards"]}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    other.unmount();

    // 重新点一次但不重挂，等窗口过期后再挂载同视图：不再自动打开
    const again = render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    openPanel();
    fireEvent.click(screen.getByTestId("view-option-inoreader"));
    again.unmount();
    const expiredNow = Date.now() + 700;
    const spy = vi.spyOn(Date, "now").mockReturnValue(expiredNow);
    try {
      render(
        <EntryViewOptions
          view="article"
          current="inoreader"
          order={["list", "inoreader"]}
        />,
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("面板手动关闭后不残留续开请求（重挂仍默认收起）", () => {
    const first = render(
      <EntryViewOptions
        view="article"
        current="list"
        order={["list", "inoreader"]}
      />,
    );
    const dialog = openPanel();
    fireEvent.click(within(dialog).getByTestId("view-option-inoreader"));
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    first.unmount();
    render(
      <EntryViewOptions
        view="article"
        current="inoreader"
        order={["list", "inoreader"]}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
