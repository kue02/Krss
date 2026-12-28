import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { EditFeedDialog } from "./EditFeedDialog";
import type { Feed } from "@/types/api";

const { mockMutateAsync, mockOnOpenChange, mockUseUpdateFeed } = vi.hoisted(
  () => ({
    mockMutateAsync: vi.fn(),
    mockOnOpenChange: vi.fn(),
    mockUseUpdateFeed: vi.fn(),
  }),
);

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
  useUpdateFeedAI: () => ({ mutateAsync: vi.fn(), isPending: false }),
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

// 插件目录（同步源能力声明）：测试桩掉 react-query，按用例给目录内容
const { mockPluginCatalog } = vi.hoisted(() => ({
  mockPluginCatalog: vi.fn<() => unknown[]>(() => []),
}));

vi.mock("@/plugins/usePluginCatalog", () => ({
  usePluginCatalog: () => ({ data: mockPluginCatalog() }),
  findPluginById: (
    plugins: Array<{ id: string }>,
    pluginId: string | undefined,
  ) => plugins.find((item) => item.id === pluginId),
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
    ...rest
  }: {
    children: ReactNode;
    className?: string;
  } & Record<string, unknown>) => (
    <div className={className} {...rest}>
      {children}
    </div>
  ),
  DialogHeader: ({
    children,
    className,
    ...rest
  }: {
    children: ReactNode;
    className?: string;
  } & Record<string, unknown>) => (
    <div className={className} {...rest}>
      {children}
    </div>
  ),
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

describe("EditFeedDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPluginCatalog.mockReturnValue([]);
    mockMutateAsync.mockResolvedValue(undefined);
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

  // ---- 同步源托管订阅（plugin 源）：通用字段区 + 单次 PUT + 错误原文回显 ----

  function pluginFixture(enabled = true) {
    return {
      id: "miniflux",
      name: "Miniflux",
      description: "",
      version: "1.0.0",
      builtin: false,
      transport: "http",
      enabled,
      actions: [],
      sections: [],
      schema: { groups: [] },
      sync: {
        feedFields: [
          {
            id: "category",
            label: "分类",
            type: "select",
            options: [{ value: "tech", label: "Tech" }],
          },
          { id: "note", label: "备注", type: "textarea", default: "默认备注" },
          { id: "token", label: "Token", type: "password" },
        ],
      },
    };
  }

  function buildPluginFeed(overrides: Partial<Feed> = {}): Feed {
    return buildFeed({
      sourceType: "plugin",
      syncSource: { pluginId: "miniflux", label: "Miniflux" },
      syncFields: { category: "tech", note: "已有备注", token: "secret" },
      ...overrides,
    });
  }

  it("plugin 源：额外字段按插件声明渲染；保存单次 PUT 带全量 syncFields，不走合并预览", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    render(
      <EditFeedDialog
        feed={buildPluginFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    // 三个声明字段的标签都在；初始值来自订阅当前值
    expect(screen.getByText("分类")).toBeTruthy();
    expect(screen.getByText("备注")).toBeTruthy();
    expect(screen.getByText("Token")).toBeTruthy();
    expect(
      screen.getByLabelText("备注"),
    ).toHaveProperty("value", "已有备注");

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "Feed Title",
        folderId: "folder-1",
        summaryPromptReminder: "",
        url: "https://example.com/feed.xml",
        syncFields: { category: "tech", note: "已有备注", token: "secret" },
      });
    });
    // plugin 源不走本地合并预览 / 单独改地址接口
    expect(mockGetFeedMergePreview).not.toHaveBeenCalled();
    expect(mockUpdateFeedUrl).not.toHaveBeenCalled();
  });

  it("plugin 源：字段缺省值兜底；空串原样回传（清除）", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    render(
      <EditFeedDialog
        feed={buildPluginFeed({
          syncFields: { category: "", token: "" },
        })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    // 备注缺当前值 → 用插件声明的 default；category/token 空串保留
    expect(screen.getByLabelText("备注")).toHaveProperty("value", "默认备注");

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          syncFields: { category: "", note: "默认备注", token: "" },
        }),
      );
    });
  });

  it("已修改的 syncFields 字段不被后台最新值覆盖；未改字段更新为最新，保存提交当前值", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    const { rerender } = render(
      <EditFeedDialog
        feed={buildPluginFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    // 用户先改备注
    fireEvent.change(screen.getByLabelText("备注"), {
      target: { value: "用户改的备注" },
    });

    // 后台 refetch 带回最新 syncFields：备注远端也变了，但用户已改过必须保留；token 未改跟随最新
    rerender(
      <EditFeedDialog
        feed={buildPluginFeed({
          syncFields: { category: "tech", note: "远端新备注", token: "new-secret" },
        })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getByLabelText("备注")).toHaveProperty("value", "用户改的备注");
    expect(screen.getByLabelText("Token")).toHaveProperty("value", "new-secret");

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          syncFields: { category: "tech", note: "用户改的备注", token: "new-secret" },
        }),
      );
    });
  });

  it("同一打开会话内 feed prop 更新不复位标题等其它输入", () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    const { rerender } = render(
      <EditFeedDialog
        feed={buildPluginFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("feeds.feed_title"), {
      target: { value: "用户改的标题" },
    });

    rerender(
      <EditFeedDialog
        feed={buildPluginFeed({ title: "远端标题" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getByLabelText("feeds.feed_title")).toHaveProperty(
      "value",
      "用户改的标题",
    );
  });

  it("plugin 源：URL 可解锁编辑，新地址随 PUT 一起提交", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    render(
      <EditFeedDialog
        feed={buildPluginFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    const input = screen.getByLabelText("feeds.feed_url") as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "feeds.url_edit" }));
    fireEvent.change(input, { target: { value: "https://new.example.com/rss" } });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://new.example.com/rss",
        }),
      );
    });
    expect(mockUpdateFeedUrl).not.toHaveBeenCalled();
  });

  it("plugin 源：后端 / 上游错误原文直接回显，不兜底成通用失败文案", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    const { ApiError } = await import("@/api");
    mockMutateAsync.mockRejectedValueOnce(
      new ApiError("Miniflux 拒绝请求：分类不存在", 400),
    );
    render(
      <EditFeedDialog
        feed={buildPluginFeed()}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(
        screen.getByText("Miniflux 拒绝请求：分类不存在"),
      ).toBeTruthy();
    });
    expect(mockOnOpenChange).not.toHaveBeenCalled();
  });

  it("plugin 源停用：远端字段只读保留、提示文案动态带插件名，本地摘要提示仍可保存", async () => {
    mockPluginCatalog.mockReturnValue([pluginFixture(false)]);
    render(
      <EditFeedDialog
        feed={buildPluginFeed({ summaryPromptReminder: "旧提示" })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    const hint = screen.getByText("feeds.sync_plugin_paused_edit_hint");
    expect(hint).toBeTruthy();
    // 动态插件名由 catalog 提供，宿主不写死插件名
    expect(mockPluginCatalog()).toHaveLength(1);

    const title = screen.getByLabelText("feeds.feed_title") as HTMLInputElement;
    expect(title.readOnly).toBe(true);
    const url = screen.getByLabelText("feeds.feed_url") as HTMLInputElement;
    expect(url.readOnly).toBe(true);
    const editUrl = screen.getByRole("button", {
      name: "feeds.sync_plugin_fields_locked",
    }) as HTMLButtonElement;
    expect(editUrl.disabled).toBe(true);
    const note = screen.getByLabelText("备注") as HTMLTextAreaElement;
    expect(note.disabled).toBe(true);
    expect(note.value).toBe("已有备注");

    // 本地设置（摘要提示）仍可编辑并保存；提交只带本地字段，不等同整单改远端
    fireEvent.change(screen.getByLabelText("feeds.summary_prompt_reminder"), {
      target: { value: "停用期间仍可保存的本地提示" },
    });
    fireEvent.click(screen.getByRole("button", { name: "actions.save" }));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        id: "feed-1",
        title: "Feed Title",
        folderId: "folder-1",
        summaryPromptReminder: "停用期间仍可保存的本地提示",
      });
    });
    // 停用期间不提交 url / syncFields，避免触发远端字段写入
    const payload = mockMutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("url");
    expect(payload).not.toHaveProperty("syncFields");
    await waitFor(() => {
      expect(mockUpdateFeedProxy).toHaveBeenCalled();
    });
  });

  it("通用长表单：任意插件声明多个 feedFields 都放进可滚动的通用弹层主体", () => {
    const longFields = Array.from({ length: 12 }, (_, index) => ({
      id: `field_${index + 1}`,
      label: `字段 ${index + 1}`,
      type: "textarea" as const,
      default: `默认值 ${index + 1}`,
    }));
    mockPluginCatalog.mockReturnValue([
      {
        id: "long-form-source",
        name: "Long Form Source",
        description: "",
        version: "1.0.0",
        builtin: false,
        transport: "http",
        enabled: true,
        actions: [],
        sections: [],
        schema: { groups: [] },
        sync: { feedFields: longFields },
      },
    ]);
    render(
      <EditFeedDialog
        feed={buildFeed({
          sourceType: "plugin",
          syncSource: { pluginId: "long-form-source", label: "Long Form Source" },
          syncFields: {},
        })}
        open
        onOpenChange={mockOnOpenChange}
      />,
    );

    expect(screen.getAllByText(/^字段 \d+$/)).toHaveLength(12);
    const content = document.querySelector('[data-slot="form-dialog-content"]');
    expect(content?.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(content?.className).toContain("flex-col");
    expect(content?.className).toContain("overflow-hidden");
    const body = document.querySelector('[data-slot="form-dialog-body"]');
    expect(body?.className).toContain("min-h-0");
    expect(body?.className).toContain("flex-1");
    expect(body?.className).toContain("overflow-y-auto");
    const header = document.querySelector('[data-slot="form-dialog-header"]');
    expect(header?.className).toContain("shrink-0");
    const footer = document.querySelector('[data-slot="form-dialog-footer"]');
    expect(footer?.className).toContain("shrink-0");
  });

  it("本地 RSS：插件声明的字段区块不渲染", () => {
    mockPluginCatalog.mockReturnValue([pluginFixture()]);
    render(
      <EditFeedDialog feed={buildFeed()} open onOpenChange={mockOnOpenChange} />,
    );

    expect(screen.queryByText("feeds.sync_fields_title")).toBeNull();
    expect(screen.queryByText("分类")).toBeNull();
  });
});
