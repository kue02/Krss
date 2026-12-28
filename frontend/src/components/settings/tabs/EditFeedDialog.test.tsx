import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { EditFeedDialog } from "./EditFeedDialog";
import { ApiError } from "@/api";
import type {
  Feed,
  FeedStats,
  Folder,
  UnreadCountsResponse,
} from "@/types/api";
import type { FilterRule } from "@/types/filters";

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

const {
  mockOpenEditRule,
  mockOpenFilterEditorForFeed,
  mockUpdateFilter,
  mockFilterEditorState,
  mockFilterPending,
  mockDialogHandlers,
  mockFolders,
  mockStats,
  mockUnread,
  mockRules,
} = vi.hoisted(() => ({
  mockOpenEditRule: vi.fn(),
  mockOpenFilterEditorForFeed: vi.fn(),
  mockUpdateFilter: vi.fn(),
  mockFilterEditorState: { open: false },
  mockFilterPending: { current: false },
  mockDialogHandlers: {
    onInteractOutside: undefined as
      | ((event: { preventDefault: () => void }) => void)
      | undefined,
    onEscapeKeyDown: undefined as ((event: KeyboardEvent) => void) | undefined,
  },
  mockFolders: { current: [] as Folder[] },
  mockStats: { current: undefined as FeedStats | undefined },
  mockUnread: { current: { counts: {} } as UnreadCountsResponse | undefined },
  mockRules: { current: [] as FilterRule[] },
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

// 16-14：编辑页里挂了向导（用 folders + queryClient），测试里桩掉；
// 二期：文件夹下拉、统计条、规则分区、未读数也统一走可配置桩
vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => ({ data: mockFolders.current }),
}));
vi.mock("@/hooks/useFeedStats", () => ({
  useFeedStats: () => ({ data: mockStats.current }),
}));
vi.mock("@/hooks/useEntries", () => ({
  useUnreadCounts: () => ({ data: mockUnread.current }),
}));
vi.mock("@/hooks/useFilters", () => ({
  useFilters: () => ({ data: mockRules.current, isLoading: false }),
  useFilterMutations: () => ({
    update: {
      mutateAsync: mockUpdateFilter,
      isPending: mockFilterPending.current,
    },
  }),
}));
vi.mock("@/stores/filter-editor-store", () => ({
  useFilterEditorStore: (
    selector: (state: {
      open: boolean;
      openEdit: typeof mockOpenEditRule;
    }) => unknown,
  ) => selector({ open: mockFilterEditorState.open, openEdit: mockOpenEditRule }),
  openFilterEditorForFeed: mockOpenFilterEditorForFeed,
}));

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
    onInteractOutside,
    onEscapeKeyDown,
  }: {
    children: ReactNode;
    className?: string;
    onInteractOutside?: (event: { preventDefault: () => void }) => void;
    onEscapeKeyDown?: (event: KeyboardEvent) => void;
  }) => {
    mockDialogHandlers.onInteractOutside = onInteractOutside;
    mockDialogHandlers.onEscapeKeyDown = onEscapeKeyDown;
    return <div className={className}>{children}</div>;
  },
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

function goToRulesSection() {
  fireEvent.click(
    screen.getByRole("button", { name: /feeds\.edit_section_rules/ }),
  );
}

function buildFolder(overrides: Partial<Folder> = {}): Folder {
  return {
    id: "folder-1",
    name: "技术",
    type: "article",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function buildRule(overrides: Partial<FilterRule> = {}): FilterRule {
  return {
    id: "rule-1",
    name: "只看评测",
    enabled: true,
    position: 0,
    kind: "rule",
    scopeType: "feed",
    scopeId: "feed-1",
    conditions: [{ field: "title", operator: "contains", value: "评测" }],
    actions: { mute: true },
    matchCount: 5,
    lastMatchedAt: "2026-12-28T08:00:00Z",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** HeroUI Select：react-aria 在 jsdom 里要 pointerdown + mousedown + click 才展开弹层。 */
async function openSelect(ariaLabel: string) {
  const trigger = screen.getByRole("button", {
    name: new RegExp(ariaLabel),
  });
  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.click(trigger);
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
    mockUpdateFilter.mockResolvedValue(undefined);
    mockFilterEditorState.open = false;
    mockFilterPending.current = false;
    mockDialogHandlers.onInteractOutside = undefined;
    mockDialogHandlers.onEscapeKeyDown = undefined;
    mockFolders.current = [];
    mockStats.current = undefined;
    mockUnread.current = { counts: {} };
    mockRules.current = [];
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
      (
        screen.getByRole("button", {
          name: /feeds\.edit_section_rules/,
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
      expect(tabs.length).toBe(5);
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
      expect(tabs[1]?.textContent).toContain("feeds.edit_section_rules");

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

  it("常规分区顶部渲染统计条：四格数值、未读数、四周柱图 title/aria-label", () => {
    mockStats.current = {
      latestEntryAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      entriesPerDay: 12.4,
      weeklyCounts: [3, 6, 9, 12],
    };
    mockUnread.current = { counts: { "feed-1": 27 } };

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    expect(screen.getByTestId("feed-stats-desktop")).toBeTruthy();
    expect(screen.queryByTestId("feed-stats-mobile")).toBeNull();
    expect(screen.getByText("feeds.edit_stats_latest")).toBeTruthy();
    expect(screen.getByText("feeds.edit_stats_per_day")).toBeTruthy();
    expect(screen.getByText("feeds.edit_stats_unread")).toBeTruthy();
    expect(screen.getByText("feeds.edit_stats_weekly")).toBeTruthy();
    // 最新帖子相对时间（formatRelativeTime 走 i18n key 桩）
    expect(screen.getByText("add_feed.hours_ago")).toBeTruthy();
    expect(screen.getByText("12.4")).toBeTruthy();
    expect(screen.getByText("feeds.edit_stats_unread_count")).toBeTruthy();

    const chart = screen.getByRole("img", {
      name: "feeds.edit_stats_weekly_aria",
    });
    const bars = chart.querySelectorAll<HTMLSpanElement>("span[title]");
    expect(bars).toHaveLength(4);
    // 旧→新：前三根是 N 周前，最后一根是本周；最大值为 12 → 22px
    expect(bars[0]?.getAttribute("title")).toBe("feeds.edit_stats_week_ago");
    expect(bars[2]?.getAttribute("title")).toBe("feeds.edit_stats_week_ago");
    expect(bars[3]?.getAttribute("title")).toBe("feeds.edit_stats_this_week");
    expect(bars[3]?.style.height).toBe("22px");
    expect(bars[0]?.style.height).toBe("6px");
  });

  it("统计条加载/失败占位：值显示 —，柱图仍是 4 根 2px 矮柱", () => {
    mockStats.current = undefined;
    mockUnread.current = undefined;

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    expect(screen.getAllByText("feeds.edit_stats_no_data")).toHaveLength(3);
    const chart = screen.getByRole("img", {
      name: "feeds.edit_stats_weekly",
    });
    const bars = chart.querySelectorAll<HTMLSpanElement>("span[title]");
    expect(bars).toHaveLength(4);
    for (const bar of bars) {
      expect(bar.style.height).toBe("2px");
    }
  });

  it("无条目统计：最新帖子 —、日均 0.0、四周全 0 仍显示 4 根 2px 矮柱", () => {
    mockStats.current = {
      latestEntryAt: null,
      entriesPerDay: 0,
      weeklyCounts: [0, 0, 0, 0],
    };
    mockUnread.current = { counts: {} };

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    expect(screen.getByText("feeds.edit_stats_no_data")).toBeTruthy();
    expect(screen.getByText("0.0")).toBeTruthy();
    const chart = screen.getByRole("img", {
      name: "feeds.edit_stats_weekly_aria",
    });
    const bars = chart.querySelectorAll<HTMLSpanElement>("span[title]");
    expect(bars).toHaveLength(4);
    for (const bar of bars) {
      expect(bar.style.height).toBe("2px");
    }
  });

  it("文件夹下拉只列同内容类型文件夹，改选后随保存提交 folderId", async () => {
    mockFolders.current = [
      buildFolder({ id: "folder-1", name: "技术", type: "article" }),
      buildFolder({ id: "folder-3", name: "子文件夹", type: "article", parentId: "folder-1" }),
      buildFolder({ id: "folder-video", name: "视频", type: "video" }),
    ];

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    await openSelect("feeds.edit_folder_label");
    expect(await screen.findByRole("option", { name: "子文件夹" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "feeds.no_folder" })).toBeTruthy();
    // 其他内容类型的文件夹不出现在选项里
    expect(screen.queryByRole("option", { name: "视频" })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "子文件夹" }));
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "Feed Title",
        folderId: "folder-3",
        summaryPromptReminder: "",
      });
    });
  });

  it("选「无文件夹」保存时清空 folderId（传 undefined，让后端把 folder_id 置空）", async () => {
    mockFolders.current = [
      buildFolder({ id: "folder-1", name: "技术", type: "article" }),
    ];

    render(
      <EditFeedDialog
        feed={buildFeed({ folderId: "folder-1" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    await openSelect("feeds.edit_folder_label");
    fireEvent.click(
      await screen.findByRole("option", { name: "feeds.no_folder" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "Feed Title",
        folderId: undefined,
        summaryPromptReminder: "",
      });
    });
  });

  it("规则分区：直接规则列表 + 命中/最近命中/停用标注 + 继承规则（文件夹祖先链 / 全部）", () => {
    mockFolders.current = [
      buildFolder({ id: "folder-parent", name: "技术", type: "article" }),
      buildFolder({
        id: "folder-1",
        name: "子分类",
        type: "article",
        parentId: "folder-parent",
      }),
      buildFolder({ id: "folder-other", name: "视频", type: "video" }),
    ];
    mockRules.current = [
      buildRule({
        id: "rule-1",
        name: "只看评测",
        position: 1,
        scopeIds: ["feed-1", "feed-2"],
        contentTypes: ["article"],
        icon: "builtin:star",
        matchCount: 128,
      }),
      buildRule({
        id: "rule-2",
        name: "跳过快讯",
        enabled: false,
        position: 2,
        lastMatchedAt: undefined,
      }),
      buildRule({
        id: "rule-view",
        name: "视图规则",
        kind: "view",
      }),
      buildRule({
        id: "rule-other-feed",
        name: "别人的规则",
        scopeId: "feed-2",
      }),
      buildRule({
        id: "rule-folder-parent",
        name: "过滤广告与推广",
        scopeType: "folder",
        scopeId: "folder-parent",
      }),
      buildRule({
        id: "rule-all",
        name: "全局规则",
        scopeType: "all",
        scopeId: undefined,
      }),
      buildRule({
        id: "rule-folder-unrelated",
        name: "无关规则",
        scopeType: "folder",
        scopeId: "folder-other",
      }),
    ];

    render(
      <EditFeedDialog
        feed={buildFeed({ type: "article", folderId: "folder-1" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    // 桌面导航规则项带直接规则数角标（2）
    const rulesNav = screen.getByRole("button", {
      name: /feeds\.edit_section_rules/,
    });
    expect(rulesNav.textContent).toContain("2");

    goToRulesSection();

    // 直接规则：列表 + 摘要 + 命中 + 最近命中/停用
    expect(screen.getByText("只看评测")).toBeTruthy();
    expect(screen.getByText("跳过快讯")).toBeTruthy();
    expect(screen.queryByText("视图规则")).toBeNull();
    expect(screen.queryByText("别人的规则")).toBeNull();
    expect(screen.queryByText("无关规则")).toBeNull();
    expect(screen.getAllByText("automation.hits")).toHaveLength(2);
    expect(screen.getByText("automation.last_matched")).toBeTruthy();
    expect(screen.getByText("automation.never_matched")).toBeTruthy();
    expect(screen.getByText("feeds.edit_rules_disabled")).toBeTruthy();
    expect(screen.getAllByText(/automation.op_contains/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("automation.action_mute").length).toBeGreaterThan(0);

    // 继承规则卡：默认展开，文件夹范围（祖先链命中）+ 全部订阅；不显示开关
    expect(screen.getByText("feeds.edit_rules_inherited")).toBeTruthy();
    expect(screen.getByText("过滤广告与推广")).toBeTruthy();
    expect(screen.getByText("全局规则")).toBeTruthy();
    expect(screen.getByText("feeds.edit_rules_scope_folder")).toBeTruthy();
    expect(screen.getByText("feeds.edit_rules_scope_all")).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    expect(screen.getByText("feeds.edit_rules_live_hint")).toBeTruthy();

    // 新建规则：复用 openFilterEditorForFeed（带 mergeNote）
    fireEvent.click(screen.getByRole("button", { name: "feeds.edit_rules_new" }));
    expect(mockOpenFilterEditorForFeed).toHaveBeenCalledWith(
      expect.objectContaining({ id: "feed-1", folderId: "folder-1" }),
      mockRules.current,
      "automation.rule_merged_note",
    );

    // 点规则名 / 铅笔：打开同一规则抽屉
    fireEvent.click(screen.getByText("只看评测"));
    expect(mockOpenEditRule).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rule-1" }),
    );
    mockOpenEditRule.mockClear();
    const editButtons = screen.getAllByRole("button", {
      name: "automation.edit",
    });
    expect(editButtons.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(editButtons[1]!);
    expect(mockOpenEditRule).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rule-2" }),
    );
  });

  it("规则行内开关提交与 AutomationSettings 等价的完整 payload（含 scopeIds/contentTypes/icon）", async () => {
    const rule = buildRule({
      id: "rule-1",
      name: "只看评测",
      position: 3,
      scopeIds: ["feed-1", "feed-2"],
      contentTypes: ["article", "video"],
      icon: "builtin:star",
    });
    mockRules.current = [rule];

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    goToRulesSection();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(1);
    await act(async () => {
      fireEvent.click(switches[0]!);
    });

    await waitFor(() => {
      expect(mockUpdateFilter).toHaveBeenCalledWith({
        id: "rule-1",
        payload: {
          name: "只看评测",
          enabled: false,
          position: 3,
          kind: "rule",
          scopeType: "feed",
          scopeId: "feed-1",
          scopeIds: ["feed-1", "feed-2"],
          contentTypes: ["article", "video"],
          icon: "builtin:star",
          conditions: rule.conditions,
          actions: rule.actions,
        },
      });
    });
  });

  it("规则开关 mutation pending 时禁用并拦下重复点击", () => {
    mockRules.current = [buildRule()];
    mockFilterPending.current = true;

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    goToRulesSection();
    const toggle = screen.getByRole("switch");
    fireEvent.click(toggle);
    expect(mockUpdateFilter).not.toHaveBeenCalled();
  });

  it("无直接规则时显示空状态并引导新建", () => {
    mockRules.current = [];

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    goToSection("feeds.edit_section_rules");
    expect(screen.getByText("automation.empty")).toBeTruthy();
    expect(screen.getByText("feeds.edit_rules_empty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "feeds.edit_rules_new" })).toBeTruthy();
    expect(screen.queryByText("feeds.edit_rules_inherited")).toBeNull();
    // 0 条规则时导航不显示角标
    expect(
      screen.getByRole("button", { name: "feeds.edit_section_rules" }).textContent,
    ).toBe("feeds.edit_section_rules");
  });

  it("继承规则卡可折叠/展开", () => {
    mockRules.current = [
      buildRule({ id: "rule-all", name: "全局规则", scopeType: "all", scopeId: undefined }),
    ];

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    goToRulesSection();
    const header = screen.getByRole("button", {
      name: /feeds\.edit_rules_inherited/,
    });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("全局规则")).toBeTruthy();

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("全局规则")).toBeNull();

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("全局规则")).toBeTruthy();
  });

  it("规则抽屉打开时：外部点击与 Esc 都不关闭编辑订阅弹窗（保留 alertdialog 判断）", () => {
    mockFilterEditorState.open = true;

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    const outsideEvent = { preventDefault: vi.fn() };
    mockDialogHandlers.onInteractOutside?.(outsideEvent);
    expect(outsideEvent.preventDefault).toHaveBeenCalledTimes(1);

    const escapeEvent = { preventDefault: vi.fn() } as unknown as KeyboardEvent;
    mockDialogHandlers.onEscapeKeyDown?.(escapeEvent);
    expect(escapeEvent.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("规则抽屉未打开时：外部点击/普通 Esc 正常关闭；有 alertdialog 时 Esc 仍被拦住", () => {
    mockFilterEditorState.open = false;

    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    const outsideEvent = { preventDefault: vi.fn() };
    mockDialogHandlers.onInteractOutside?.(outsideEvent);
    expect(outsideEvent.preventDefault).not.toHaveBeenCalled();

    const escEvent = { preventDefault: vi.fn() } as unknown as KeyboardEvent;
    mockDialogHandlers.onEscapeKeyDown?.(escEvent);
    expect(escEvent.preventDefault).not.toHaveBeenCalled();

    const alertDialog = document.createElement("div");
    alertDialog.setAttribute("role", "alertdialog");
    document.body.appendChild(alertDialog);
    try {
      const escWithAlert = { preventDefault: vi.fn() } as unknown as KeyboardEvent;
      mockDialogHandlers.onEscapeKeyDown?.(escWithAlert);
      expect(escWithAlert.preventDefault).toHaveBeenCalledTimes(1);
    } finally {
      alertDialog.remove();
    }
  });

  it("移动端：2×2 统计白卡、5 个分段 tab 等宽且规则带 10px 小角标", () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 390,
    });
    mockStats.current = {
      latestEntryAt: null,
      entriesPerDay: 12.4,
      weeklyCounts: [1, 2, 3, 4],
    };
    mockUnread.current = { counts: { "feed-1": 27 } };
    mockRules.current = [buildRule(), buildRule({ id: "rule-2", name: "第二条", position: 2 })];
    try {
      render(
        <EditFeedDialog
          feed={buildFeed()}
          open
          onOpenChange={mockOnOpenChange}
        />,
      );

      expect(screen.getByTestId("feed-stats-mobile")).toBeTruthy();
      expect(screen.queryByTestId("feed-stats-desktop")).toBeNull();

      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(5);
      expect(tabs[1]?.textContent).toContain("feeds.edit_section_rules");
      expect(tabs[1]?.textContent).toContain("2");

      fireEvent.click(tabs[1]!);
      expect(screen.getByText("只看评测")).toBeTruthy();
      expect(screen.getByText("feeds.edit_rules_live_hint")).toBeTruthy();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: originalWidth,
      });
    }
  });
});
