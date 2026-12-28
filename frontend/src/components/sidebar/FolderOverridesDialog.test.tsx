import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  render,
  screen,
  cleanup,
  fireEvent,
  within,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { Feed } from "@/types/api";
import { FolderOverridesDialog } from "./FolderOverridesDialog";

// i18n 只做 key 透传，同时记录带参数的调用（用于断言摘要数量）
const { mockMutateAsync, mockT, dialogContentProps } = vi.hoisted(() => ({
  mockMutateAsync: vi.fn(),
  mockT: vi.fn((key: string, _params?: Record<string, unknown>) => key),
  dialogContentProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockT }),
}));

// 批量覆盖 hook：只关心收到的 payload
vi.mock("@/hooks/useFeeds", () => ({
  useUpdateFeedsOverrides: () => ({ mutateAsync: mockMutateAsync, isPending: false }),
}));

// FeedAvatar 只验证 iconPath 是否传下来
vi.mock("@/components/ui/feed-avatar", () => ({
  FeedAvatar: ({ iconPath }: { iconPath?: string }) => (
    <span data-testid={`avatar-${iconPath ?? "none"}`} />
  ),
}));

// Radix Dialog 在 jsdom 里 portal/焦点行为复杂：按 open 渲染并暴露 props 供断言守卫
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open = true, children }: { open?: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: (props: Record<string, unknown> & { children?: ReactNode }) => {
    dialogContentProps.push(props);
    return <div>{props.children}</div>;
  },
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function feed(overrides: Partial<Feed> = {}): Feed {
  return {
    id: "f1",
    folderId: "folder-1",
    title: "订阅一",
    url: "https://example.com/rss",
    type: "article",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    iconPath: "icon-one.png",
    ...overrides,
  };
}

const defaultFeeds = [
  feed({ id: "f1", title: "订阅一", iconPath: "icon-one.png" }),
  feed({ id: "f2", title: "订阅二", iconPath: "icon-two.png" }),
];

function renderDialog(feeds: Feed[] = defaultFeeds, onOpenChange = vi.fn()) {
  return render(
    <FolderOverridesDialog
      open
      onOpenChange={onOpenChange}
      folderName="技术"
      feeds={feeds}
    />,
  );
}

function goToSection(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

function rowOf(rowLabel: string) {
  const row = screen.getByText(rowLabel).closest("[data-override-row]") as
    | HTMLElement
    | null;
  if (!row) throw new Error(`row not found: ${rowLabel}`);
  return row;
}

function clickOptionInRow(rowLabel: string, optionLabel: string) {
  fireEvent.click(
    within(rowOf(rowLabel)).getByRole("button", { name: optionLabel }),
  );
}

async function openConfirm() {
  fireEvent.click(screen.getByRole("button", { name: "actions.save" }));
  return screen.findByText("feeds.folder_overrides_confirm_title");
}

beforeEach(() => {
  mockMutateAsync.mockReset();
  mockMutateAsync.mockResolvedValue({ total: 1, succeeded: 1, failed: 0 });
  mockT.mockClear();
  dialogContentProps.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("FolderOverridesDialog", () => {
  it("桌面双栏分区：AI 设置默认三行，切到阅读与网络显示正文/R18/代理", () => {
    renderDialog();
    expect(screen.getByText("feeds.folder_overrides_menu")).toBeTruthy();
    expect(screen.getByText("feeds.auto_translate")).toBeTruthy();
    expect(screen.getByText("feeds.auto_summary")).toBeTruthy();
    expect(screen.getByText("feeds.quality_auto_score")).toBeTruthy();
    expect(screen.queryByText("feeds.r18_content")).toBeNull();
    expect(mockT).toHaveBeenCalledWith("feeds.folder_overrides_feed_count", {
      count: 2,
    });

    goToSection("feeds.folder_overrides_section_reading_network");
    expect(screen.getByText("feeds.reader_mode")).toBeTruthy();
    expect(screen.getByText("feeds.r18_content")).toBeTruthy();
    expect(screen.getByText("feeds.r18_content_description")).toBeTruthy();
    expect(screen.getByText("proxy.override_label")).toBeTruthy();
    expect(screen.queryByText("feeds.auto_translate")).toBeNull();
  });

  it("默认全部「不修改」时保存按钮禁用，不能空提交也不弹确认", () => {
    renderDialog();
    const save = screen.getByRole("button", {
      name: "actions.save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("先选开再点「不修改」回到未选择，保存按钮重新禁用", () => {
    renderDialog();
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    const save = screen.getByRole("button", {
      name: "actions.save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    clickOptionInRow("feeds.auto_translate", "feeds.bulk_keep_unchanged");
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.bulk_keep_unchanged" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(save.disabled).toBe(true);
  });

  it("点保存先弹确认层且未提交；摘要/分组/名称/avatar/diff 正确；确认后才按变化项提交并关闭两层", async () => {
    const onOpenChange = vi.fn();
    const feeds = [
      feed({ id: "f1", title: "订阅一", iconPath: "icon-one.png" }),
      feed({
        id: "f2",
        title: "有自定义的订阅",
        iconPath: "icon-two.png",
        autoTranslate: false,
        proxyMode: "proxy",
      }),
      // 已与目标一致，不应出现在确认列表和 feedIds 中
      feed({
        id: "f3",
        title: "已是目标",
        autoTranslate: true,
        proxyMode: "proxy",
      }),
    ];
    renderDialog(feeds, onOpenChange);

    clickOptionInRow("feeds.auto_translate", "feeds.on");
    goToSection("feeds.folder_overrides_section_reading_network");
    clickOptionInRow("proxy.override_label", "proxy.use_proxy");
    await openConfirm();

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockT).toHaveBeenCalledWith("feeds.folder_overrides_confirm_summary", {
      changed: 2,
      total: 3,
    });

    expect(screen.queryByText("已是目标")).toBeNull();
    const row1 = document.querySelector(
      '[data-confirm-feed="f1"]',
    ) as HTMLElement;
    const row2 = document.querySelector(
      '[data-confirm-feed="f2"]',
    ) as HTMLElement;
    expect(row2).not.toBeNull();
    expect(row1.textContent).toContain("订阅一");
    expect(row1.querySelector('[data-testid="avatar-icon-one.png"]')).not.toBeNull();
    expect(row2.querySelector('[data-testid="avatar-icon-two.png"]')).not.toBeNull();
    expect(row2.textContent).toContain("feeds.folder_overrides_has_custom");
    const diffRow = row1.querySelector(
      '[data-diff-field="autoTranslate"]',
    ) as HTMLElement;
    expect(diffRow.textContent).toContain("feeds.auto_translate");
    expect(diffRow.textContent).toContain("feeds.follow_global");
    expect(diffRow.textContent).toContain("feeds.on");
    expect(diffRow.querySelector("svg")).not.toBeNull();
    const proxyDiff = row1.querySelector(
      '[data-diff-field="proxyMode"]',
    ) as HTMLElement;
    expect(proxyDiff.textContent).toContain("proxy.follow_parent");
    expect(proxyDiff.textContent).toContain("proxy.use_proxy");

    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );
    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        feedIds: ["f1", "f2"],
        autoTranslate: true,
        autoSummary: undefined,
        qualityAutoScore: undefined,
        readerMode: undefined,
        isR18: undefined,
        proxyMode: "proxy",
      });
    });
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
  });

  it("确认列表按「已有自定义 / 其他」分组：已有自定义徽标只给前者", async () => {
    const feeds = [
      // 当前 autoTranslate=false（显式关，已有自定义）→ 目标是开
      feed({ id: "custom", title: "自定义订阅", autoTranslate: false }),
      // 当前 undefined（默认跟随全局）→ 目标是开，不算已有自定义
      feed({ id: "plain", title: "普通订阅" }),
    ];
    renderDialog(feeds);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();

    const customHeading = screen.getByText("feeds.folder_overrides_changed_custom");
    const otherHeading = screen.getByText("feeds.folder_overrides_changed_other");
    expect(customHeading).toBeTruthy();
    expect(otherHeading).toBeTruthy();
    const customSection = customHeading.parentElement!;
    const otherSection = otherHeading.parentElement!;
    expect(within(customSection).getByText("自定义订阅")).toBeTruthy();
    expect(within(customSection).getByText("feeds.folder_overrides_has_custom")).toBeTruthy();
    expect(within(customSection).queryByText("普通订阅")).toBeNull();
    expect(within(otherSection).getByText("普通订阅")).toBeTruthy();
    expect(within(otherSection).queryByText("feeds.folder_overrides_has_custom")).toBeNull();

    const customDiff = customSection.querySelector(
      '[data-diff-field="autoTranslate"]',
    ) as HTMLElement;
    expect(customDiff.textContent).toContain("feeds.off");
  });

  it("六项组合 payload：确认后才提交，feedIds 只带实际变化的订阅（跳过已相同项）", async () => {
    const onOpenChange = vi.fn();
    const feeds = [
      feed({ id: "f1", title: "默认订阅" }),
      // 只 autoSummary 不同（on → 跟随全局）
      feed({
        id: "f2",
        title: "部分不同",
        autoTranslate: true,
        autoSummary: true,
        qualityAutoScore: true,
        readerMode: false,
        isR18: true,
        proxyMode: "proxy",
      }),
      // 所有被选字段都与目标一致
      feed({
        id: "f3",
        title: "无需改变",
        autoTranslate: true,
        autoSummary: null,
        qualityAutoScore: true,
        readerMode: false,
        isR18: true,
        proxyMode: "proxy",
      }),
    ];
    renderDialog(feeds, onOpenChange);

    clickOptionInRow("feeds.auto_translate", "feeds.on");
    clickOptionInRow("feeds.auto_summary", "feeds.follow_global");
    clickOptionInRow("feeds.quality_auto_score", "feeds.on");
    goToSection("feeds.folder_overrides_section_reading_network");
    clickOptionInRow("feeds.reader_mode", "feeds.reader_mode_off");
    clickOptionInRow("feeds.r18_content", "feeds.on");
    clickOptionInRow("proxy.override_label", "proxy.use_proxy");
    await openConfirm();

    expect(screen.queryByText("无需改变")).toBeNull();
    expect(mockT).toHaveBeenCalledWith("feeds.folder_overrides_confirm_summary", {
      changed: 2,
      total: 3,
    });
    // f2 的 autoSummary 是 on → 跟随全局
    const row2 = document.querySelector('[data-confirm-feed="f2"]') as HTMLElement;
    const f2Diff = row2.querySelector(
      '[data-diff-field="autoSummary"]',
    ) as HTMLElement;
    expect(f2Diff.textContent).toContain("feeds.on");
    expect(f2Diff.textContent).toContain("feeds.follow_global");

    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );
    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        feedIds: ["f1", "f2"],
        autoTranslate: true,
        autoSummary: null,
        qualityAutoScore: true,
        readerMode: false,
        isR18: true,
        proxyMode: "proxy",
      });
    });
  });

  it("切 tab 不丢已选档位，保存后仍提交两个 tab 的全部字段", async () => {
    renderDialog([feed({ id: "f1", title: "订阅一" })]);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    goToSection("feeds.folder_overrides_section_reading_network");
    clickOptionInRow("feeds.reader_mode", "feeds.reader_mode_on");
    clickOptionInRow("feeds.r18_content", "feeds.on");
    clickOptionInRow("proxy.override_label", "proxy.direct");

    goToSection("feeds.edit_section_ai");
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.on" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(rowOf("feeds.auto_summary"))
        .getByRole("button", { name: "feeds.bulk_keep_unchanged" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    await openConfirm();
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );
    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        feedIds: ["f1"],
        autoTranslate: true,
        autoSummary: undefined,
        qualityAutoScore: undefined,
        readerMode: true,
        isR18: true,
        proxyMode: "direct",
      });
    });
  });

  it("取消确认回到主弹窗并保留已选档位，不提交", async () => {
    renderDialog();
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_back" }),
    );
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.on" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      (screen.getByRole("button", { name: "actions.save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("选了字段但实际 0 变化：确认弹窗显示无变化、确认按钮禁用、可返回", async () => {
    renderDialog([feed({ id: "f1", autoTranslate: true })]);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();

    expect(screen.getByText("feeds.folder_overrides_no_changes")).toBeTruthy();
    expect(mockT).toHaveBeenCalledWith("feeds.folder_overrides_confirm_summary", {
      changed: 0,
      total: 1,
    });
    const confirmButton = screen.getByRole("button", {
      name: "feeds.folder_overrides_confirm_action",
    }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);
    fireEvent.click(confirmButton);
    expect(mockMutateAsync).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_back" }),
    );
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.on" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("打开时重置分区与全部档位（关闭再打开回到默认 AI / 全不修改）", () => {
    const onOpenChange = vi.fn();
    const { rerender } = renderDialog(defaultFeeds, onOpenChange);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    goToSection("feeds.folder_overrides_section_reading_network");
    clickOptionInRow("feeds.r18_content", "feeds.on");

    rerender(
      <FolderOverridesDialog
        open={false}
        onOpenChange={onOpenChange}
        folderName="技术"
        feeds={defaultFeeds}
      />,
    );
    rerender(
      <FolderOverridesDialog
        open
        onOpenChange={onOpenChange}
        folderName="技术"
        feeds={defaultFeeds}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "feeds.edit_section_ai" })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.bulk_keep_unchanged" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      (screen.getByRole("button", { name: "actions.save" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("feeds 为空时禁用保存且不提交", () => {
    renderDialog([]);
    const save = screen.getByRole("button", {
      name: "actions.save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(mockT).toHaveBeenCalledWith("feeds.folder_overrides_feed_count", {
      count: 0,
    });
  });

  it("部分失败：关闭确认层、主弹窗保留并显示错误、档位不丢，可再保存重试", async () => {
    const onOpenChange = vi.fn();
    mockMutateAsync.mockResolvedValueOnce({ total: 2, succeeded: 1, failed: 1 });
    renderDialog(defaultFeeds, onOpenChange);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("feeds.bulk_update_partial");
    expect(alert.querySelector("svg")).not.toBeNull();
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.on" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    // 重试：再次弹确认层，确认后再次请求
    await openConfirm();
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("请求抛错：关闭确认层、主弹窗显示失败错误且保留档位", async () => {
    const onOpenChange = vi.fn();
    mockMutateAsync.mockRejectedValueOnce(new Error("boom"));
    renderDialog(defaultFeeds, onOpenChange);
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_action" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("feeds.bulk_update_failed");
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(
      within(rowOf("feeds.auto_translate"))
        .getByRole("button", { name: "feeds.on" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("确认层打开时主弹窗的 Esc 与遮罩关闭被阻止（只关确认层）", async () => {
    renderDialog();
    clickOptionInRow("feeds.auto_translate", "feeds.on");
    await openConfirm();
    const mainProps = [...dialogContentProps]
      .reverse()
      .find((props) => typeof props.onEscapeKeyDown === "function");
    expect(mainProps).toBeTruthy();
    const escapeEvent = { preventDefault: vi.fn() };
    (mainProps!.onEscapeKeyDown as (e: { preventDefault: () => void }) => void)(
      escapeEvent,
    );
    expect(escapeEvent.preventDefault).toHaveBeenCalled();
    const outsideEvent = { preventDefault: vi.fn() };
    (
      mainProps!.onInteractOutside as (e: {
        preventDefault: () => void;
      }) => void
    )(outsideEvent);
    expect(outsideEvent.preventDefault).toHaveBeenCalled();
    // 确认层自己的返回按钮只收确认层，主弹窗仍在
    fireEvent.click(
      screen.getByRole("button", { name: "feeds.folder_overrides_confirm_back" }),
    );
    expect(screen.queryByText("feeds.folder_overrides_confirm_title")).toBeNull();
    expect(screen.getByText("feeds.auto_translate")).toBeTruthy();
  });

  it("取消与关闭按钮均关闭主弹窗，不提交", () => {
    const onOpenChange = vi.fn();
    renderDialog(defaultFeeds, onOpenChange);
    fireEvent.click(screen.getByRole("button", { name: "actions.cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "entry.close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it("移动端全屏壳：两个等宽 tab、内容切区、确认层可用且带 safe-area 容器", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 390,
    });
    try {
      renderDialog([feed({ id: "f1", title: "订阅一" })]);
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(2);
      expect(tabs.map((tab) => tab.textContent)).toEqual([
        "feeds.edit_section_ai",
        "feeds.folder_overrides_section_reading_network",
      ]);
      expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
      expect(document.querySelector(".safe-area-inset")).not.toBeNull();

      // 切 tab 选择阅读模式并保存 → 弹确认层
      fireEvent.click(tabs[1]!);
      expect(
        screen.getByRole("tab", {
          name: "feeds.folder_overrides_section_reading_network",
        }).getAttribute("aria-selected"),
      ).toBe("true");
      clickOptionInRow("feeds.reader_mode", "feeds.reader_mode_on");
      await openConfirm();
      const confirmAction = screen.getByRole("button", {
        name: "feeds.folder_overrides_confirm_action",
      });
      expect(confirmAction).toBeTruthy();
      expect(document.querySelectorAll(".safe-area-inset").length).toBeGreaterThanOrEqual(1);
      fireEvent.click(confirmAction);
      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({ feedIds: ["f1"], readerMode: true }),
        );
      });
    } finally {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: originalWidth,
      });
    }
  });
});
