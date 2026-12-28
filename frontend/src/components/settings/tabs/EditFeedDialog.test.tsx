import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { EditFeedDialog } from "./EditFeedDialog";
import { ApiError } from "@/api";
import type { Feed } from "@/types/api";

const { mockMutateAsync, mockOnOpenChange, mockUseUpdateFeed } = vi.hoisted(
  () => ({
    mockMutateAsync: vi.fn(),
    mockOnOpenChange: vi.fn(),
    mockUseUpdateFeed: vi.fn(),
  }),
);

const { mockUpdateFeedAI } = vi.hoisted(() => ({
  mockUpdateFeedAI: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => {
      if (
        params &&
        typeof params.count !== "undefined" &&
        typeof params.max !== "undefined"
      ) {
        return `${params.count} / ${params.max}`;
      }
      if (params && typeof params.max !== "undefined") {
        return `${key}:${params.max}`;
      }
      return key;
    },
  }),
}));

vi.mock("@/hooks/useFeeds", () => ({
  useUpdateFeed: mockUseUpdateFeed,
  useUpdateFeedAI: () => ({ mutateAsync: mockUpdateFeedAI, isPending: false }),
}));

// 16-14：编辑页里挂了向导（用 folders + queryClient），测试里桩掉
vi.mock("@/hooks/useFolders", () => ({ useFolders: () => ({ data: [] }) }));

// 16-14：编辑页里挂了向导（保存后让 feeds 失效），测试里只桩 useQueryClient，其余透传
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  };
});

// 14 批：弹窗里新增了代理覆盖（三态 + 生效结果）——这些用例只关心标题/提示词/AI 三态，
// 所以把代理那两个 hook 换成不连后端的桩。
const { mockUpdateFeedProxy } = vi.hoisted(() => ({
  mockUpdateFeedProxy: vi.fn(),
}));

vi.mock("@/hooks/useProxySources", () => ({
  useProxySources: () => ({ data: undefined }),
  useUpdateFeedProxy: () => ({
    mutateAsync: mockUpdateFeedProxy,
    isPending: false,
  }),
}));

// 改地址用到的几个接口：只覆盖这四个，其余 @/api 导出透传（向导等模块还要真实导出）
const { mockUpdateFeedUrl, mockGetFeedMergePreview, mockMergeFeed, mockRefreshFeeds } =
  vi.hoisted(() => ({
    mockUpdateFeedUrl: vi.fn(),
    mockGetFeedMergePreview: vi.fn(),
    mockMergeFeed: vi.fn(),
    mockRefreshFeeds: vi.fn(),
  }));

vi.mock("@/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api")>();
  return {
    ...actual,
    updateFeedUrl: mockUpdateFeedUrl,
    getFeedMergePreview: mockGetFeedMergePreview,
    mergeFeed: mockMergeFeed,
    refreshFeeds: mockRefreshFeeds,
  };
});

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
  // MCPSubscriptionWizard 也走这个 dialog mock，需要 DialogHeader
  DialogHeader: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function buildFeed(overrides: Partial<Feed> = {}): Feed {
  return {
    id: "feed-1",
    title: "Feed Title",
    url: "https://example.com/feed.xml",
    folderId: "folder-1",
    type: "article",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** 点击左侧/顶部的分区导航（桌面端是普通按钮，无障碍名 = 文案 key）。 */
function goToSection(key: string) {
  fireEvent.click(screen.getByRole("button", { name: key }));
}

describe("EditFeedDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMutateAsync.mockResolvedValue(undefined);
    mockUpdateFeedAI.mockResolvedValue(undefined);
    mockUseUpdateFeed.mockReturnValue({
      mutateAsync: mockMutateAsync,
      isPending: false,
    });
    // 代理覆盖的 PATCH：回显里带实际生效结果（弹窗保存时要读它）
    mockUpdateFeedProxy.mockResolvedValue({
      feed: { id: "feed-1" },
      effective: { mode: "direct", source: "global" },
    });
    // 改地址相关接口默认桩：无撞车
    mockUpdateFeedUrl.mockResolvedValue(undefined);
    mockMergeFeed.mockResolvedValue({
      targetId: "feed-2",
      movedEntries: 1,
      dedupedEntries: 0,
    });
    mockRefreshFeeds.mockResolvedValue(undefined);
    mockGetFeedMergePreview.mockResolvedValue({
      source: { id: "feed-1", title: "Feed Title", entries: 1, starred: 0 },
      target: null,
    });
  });

  it("会带上代理三态，并在保存后回显生效结果", async () => {
    render(
      <EditFeedDialog
        feed={buildFeed({ proxyMode: "direct" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    goToSection("feeds.edit_section_network");

    // 三态初始档位跟着 feed.proxyMode 走（direct → 选中「直连」那一档）
    const directButton = screen.getByRole("button", { name: "proxy.direct" });
    expect(directButton.className).toContain("bg-item-active");

    // 切成「走代理」再保存：PATCH 收到的 mode 必须是 proxy
    fireEvent.click(screen.getByRole("button", { name: "proxy.use_proxy" }));
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockUpdateFeedProxy).toHaveBeenCalledWith({
        id: "feed-1",
        override: { mode: "proxy" },
      });
    });
    // 服务端回显的生效结果直接显示在行上
    await waitFor(() => {
      expect(
        screen.getByText("proxy.result_direct · proxy.from_global"),
      ).not.toBeNull();
    });
  });

  it("会回填 feed 标题和摘要自定义提示词", () => {
    render(
      <EditFeedDialog
        feed={buildFeed({ summaryPromptReminder: "关注核心结论" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getByLabelText("feeds.feed_title")).toHaveProperty(
      "value",
      "Feed Title",
    );
    goToSection("feeds.edit_section_ai");
    expect(
      screen.getByLabelText("feeds.summary_prompt_reminder"),
    ).toHaveProperty("value", "关注核心结论");
  });

  it("保存时会提交摘要自定义提示词", async () => {
    render(
      <EditFeedDialog
        feed={buildFeed({ summaryPromptReminder: "旧提示" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("feeds.feed_title"), {
      target: { value: "新标题" },
    });
    goToSection("feeds.edit_section_ai");
    fireEvent.change(screen.getByLabelText("feeds.summary_prompt_reminder"), {
      target: { value: "优先概括关键数据" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "新标题",
        folderId: "folder-1",
        summaryPromptReminder: "优先概括关键数据",
      });
    });
    expect(mockOnOpenChange).toHaveBeenCalledWith(false);
  });

  it("超出长度限制时会禁用保存", () => {
    render(
      <EditFeedDialog
        feed={buildFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    goToSection("feeds.edit_section_ai");
    fireEvent.change(screen.getByLabelText("feeds.summary_prompt_reminder"), {
      target: { value: "a".repeat(2001) },
    });

    expect(
      screen.getByText("feeds.summary_prompt_reminder_too_long:2000"),
    ).not.toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "actions.save",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("MCP 订阅多一块取数配置入口；RSS 订阅没有（16-14）", () => {
    const { rerender } = render(
      <EditFeedDialog
        feed={buildFeed({
          sourceType: "mcp",
          mcpConfig: {
            serverId: "s1",
            kind: "tool",
            toolName: "search",
            mapping: {},
          },
        })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getByText("feeds.mcp_config_title")).toBeTruthy();
    expect(screen.getByText("feeds.mcp_config_edit")).toBeTruthy();

    rerender(
      <EditFeedDialog
        feed={buildFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );
    expect(screen.queryByText("feeds.mcp_config_title")).toBeNull();
  });

  it("改订阅地址：保存时 PATCH 新地址并立即用新地址刷新一次", async () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://new.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockGetFeedMergePreview).toHaveBeenCalledWith(
        "feed-1",
        "https://new.example.com/rss",
      );
    });
    await waitFor(() => {
      expect(mockUpdateFeedUrl).toHaveBeenCalledWith(
        "feed-1",
        "https://new.example.com/rss",
      );
    });
    expect(mockRefreshFeeds).toHaveBeenCalledWith(["feed-1"], true);
    expect(mockOnOpenChange).toHaveBeenCalledWith(false);
  });

  it("地址未改动时不调用改地址接口", async () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalled();
    });
    expect(mockGetFeedMergePreview).not.toHaveBeenCalled();
    expect(mockUpdateFeedUrl).not.toHaveBeenCalled();
    expect(mockRefreshFeeds).not.toHaveBeenCalled();
  });

  it("地址不合法时不提交，并提示地址无效", async () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "not-a-url" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(screen.getByText("feeds.url_invalid")).toBeTruthy();
    });
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockUpdateFeedUrl).not.toHaveBeenCalled();
  });

  it("地址撞到别的订阅：显示内联确认合并，确认后合并过去", async () => {
    mockGetFeedMergePreview.mockResolvedValueOnce({
      source: { id: "feed-1", title: "Feed Title", entries: 3, starred: 1 },
      target: { id: "feed-2", title: "Other Feed", entries: 5, starred: 2 },
    });

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://taken.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(screen.getByText("feeds.url_conflict_title")).toBeTruthy();
    });
    // 撞车时还没写库
    expect(mockUpdateFeedUrl).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "feeds.url_merge_confirm" }),
    );

    await waitFor(() => {
      expect(mockMergeFeed).toHaveBeenCalledWith("feed-1", "feed-2");
    });
    expect(mockOnOpenChange).toHaveBeenCalledWith(false);
  });

  it("改地址 PATCH 返回 409 时二次探测并转内联合并", async () => {
    mockGetFeedMergePreview
      .mockResolvedValueOnce({
        source: { id: "feed-1", title: "Feed Title", entries: 3, starred: 1 },
        target: null,
      })
      .mockResolvedValueOnce({
        source: { id: "feed-1", title: "Feed Title", entries: 3, starred: 1 },
        target: { id: "feed-2", title: "Other Feed", entries: 5, starred: 2 },
      });
    mockUpdateFeedUrl.mockRejectedValueOnce(new ApiError("conflict", 409));

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://taken.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(screen.getByText("feeds.url_conflict_title")).toBeTruthy();
    });
    expect(mockGetFeedMergePreview).toHaveBeenCalledTimes(2);
    expect(mockMergeFeed).not.toHaveBeenCalled();
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("确认合并双击只发一次合并请求", async () => {
    let resolveMerge: ((value: unknown) => void) | undefined;
    mockMergeFeed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMerge = resolve;
        }),
    );
    mockGetFeedMergePreview.mockResolvedValueOnce({
      source: { id: "feed-1", title: "Feed Title", entries: 3, starred: 1 },
      target: { id: "feed-2", title: "Other Feed", entries: 5, starred: 2 },
    });

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://taken.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
    await waitFor(() => {
      expect(screen.getByText("feeds.url_conflict_title")).toBeTruthy();
    });

    const confirm = screen.getByRole("button", {
      name: "feeds.url_merge_confirm",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mockMergeFeed).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveMerge?.({
        targetId: "feed-2",
        movedEntries: 1,
        dedupedEntries: 0,
      });
    });
    await waitFor(() => {
      expect(mockOnOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it("地址默认只读展示，点「修改」后才可编辑并显示下面的说明", () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    const input = screen.getByLabelText("feeds.feed_url") as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    expect(screen.queryByText("feeds.url_change_hint")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));

    expect(
      (screen.getByLabelText("feeds.feed_url") as HTMLInputElement).readOnly,
    ).toBe(false);
    expect(screen.getByText("feeds.url_change_hint")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "feeds.url_edit_cancel" }),
    ).toBeTruthy();
  });

  it("点「取消修改」会把地址复位回已保存值并退出编辑态", () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://dirty.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit_cancel" }));

    const input = screen.getByLabelText("feeds.feed_url") as HTMLInputElement;
    expect(input.value).toBe("https://example.com/feed.xml");
    expect(input.readOnly).toBe(true);
    expect(screen.queryByText("feeds.url_change_hint")).toBeNull();
    expect(screen.getByRole("button", { name: "feeds.url_edit" })).toBeTruthy();
  });

  it("分区导航可切换，只渲染当前分区的字段", () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    // 默认在常规：有标题/地址，没有 AI/阅读/网络字段
    expect(screen.getByLabelText("feeds.feed_title")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "feeds.on" })).toBeNull();

    goToSection("feeds.edit_section_ai");
    expect(screen.queryByLabelText("feeds.feed_title")).toBeNull();
    expect(
      screen.getByLabelText("feeds.summary_prompt_reminder"),
    ).toBeTruthy();
    expect(screen.getByText("feeds.overrides_group")).toBeTruthy();

    goToSection("feeds.edit_section_reading");
    expect(screen.getByText("feeds.reader_mode")).toBeTruthy();
    expect(screen.getByText("feeds.r18_content")).toBeTruthy();

    goToSection("feeds.edit_section_network");
    expect(screen.getByText("proxy.override_label")).toBeTruthy();

    goToSection("feeds.edit_section_general");
    expect(screen.getByLabelText("feeds.feed_title")).toBeTruthy();
  });

  it("跨分区编辑汇总一次提交", async () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.change(screen.getByLabelText("feeds.feed_title"), {
      target: { value: "跨区新标题" },
    });

    goToSection("feeds.edit_section_ai");
    fireEvent.change(screen.getByLabelText("feeds.summary_prompt_reminder"), {
      target: { value: "跨区提示词" },
    });
    // 覆盖行按顺序：自动翻译 / 自动摘要 / 自动质量打分（每行 3 个按钮，取第一行「开」）
    const onButtons = screen.getAllByRole("button", { name: "feeds.on" });
    const firstOn = onButtons[0];
    expect(firstOn).toBeTruthy();
    if (firstOn) fireEvent.click(firstOn);

    goToSection("feeds.edit_section_reading");
    fireEvent.click(screen.getByRole("button", { name: "feeds.reader_mode_on" }));
    fireEvent.click(screen.getByRole("switch", { name: "feeds.r18_content" }));

    goToSection("feeds.edit_section_network");
    fireEvent.click(screen.getByRole("button", { name: "proxy.use_proxy" }));

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "跨区新标题",
        folderId: "folder-1",
        summaryPromptReminder: "跨区提示词",
      });
    });
    expect(mockUpdateFeedAI).toHaveBeenCalledWith({
      id: "feed-1",
      autoTranslate: true,
      autoSummary: null,
      qualityAutoScore: null,
      readerMode: true,
      isR18: true,
    });
    expect(mockUpdateFeedProxy).toHaveBeenCalledWith({
      id: "feed-1",
      override: { mode: "proxy" },
    });
  });

  it("右上关闭按钮会调用 onOpenChange(false)", () => {
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "entry.close" }));
    expect(mockOnOpenChange).toHaveBeenCalledWith(false);
  });

  it("身份栏显示域名，并随标题输入实时联动", () => {
    render(
      <EditFeedDialog
        feed={buildFeed({ title: "小众软件", siteUrl: "https://www.appinn.com/" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getByText("appinn.com")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("feeds.feed_title"), {
      target: { value: "新订阅名" },
    });
    // 输入框的可访问值 + 左栏身份标题都跟着变成新标题
    expect(
      (screen.getByLabelText("feeds.feed_title") as HTMLInputElement).value,
    ).toBe("新订阅名");
    expect(screen.getByText("新订阅名")).toBeTruthy();
  });

  it("冲突态显示确认卡、禁用分区切换，取消后回到表单并复位地址", async () => {
    mockGetFeedMergePreview.mockResolvedValueOnce({
      source: { id: "feed-1", title: "Feed Title", entries: 3, starred: 1 },
      target: { id: "feed-2", title: "Other Feed", entries: 5, starred: 2 },
    });

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(screen.getByLabelText("feeds.feed_url"), {
      target: { value: "https://taken.example.com/rss" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(screen.getByText("feeds.url_conflict_title")).toBeTruthy();
    });
    // 冲突态：分区导航禁用、保存按钮换成确认合并
    expect(
      (
        screen.getByRole("button", {
          name: "feeds.edit_section_ai",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "feeds.url_merge_confirm" }),
    ).toBeTruthy();

    // 取消合并：回到常规表单，地址复位回原值
    fireEvent.click(screen.getByRole("button", { name: "actions.cancel" }));

    await waitFor(() => {
      expect(screen.queryByText("feeds.url_conflict_title")).toBeNull();
    });
    const input = screen.getByLabelText("feeds.feed_url") as HTMLInputElement;
    expect(input.value).toBe("https://example.com/feed.xml");
    expect(input.readOnly).toBe(true);
  });

  it("移动端（窄屏）渲染全屏壳与角色为 tab 的分段导航", () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 390,
    });
    try {
      render(
        <EditFeedDialog
          feed={buildFeed()}
          open
          onOpenChange={mockOnOpenChange}
        />,
      );

      const tabs = screen.getAllByRole("tab");
      expect(tabs.length).toBe(4);
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

      fireEvent.click(screen.getByRole("tab", { name: "feeds.edit_section_ai" }));
      expect(
        screen.getByLabelText("feeds.summary_prompt_reminder"),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "actions.save" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "entry.close" })).toBeTruthy();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: originalWidth,
      });
    }
  });
});