import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShareLinksSection } from "./ShareLinksSection";
import type { ShareLink } from "@/types/share";

const mocks = vi.hoisted(() => ({
  listShareLinks: vi.fn(),
  createShareLink: vi.fn(),
  deleteShareLink: vi.fn(),
  listFilters: vi.fn(),
  listFolders: vi.fn(),
  copyToClipboard: vi.fn(),
}));

vi.mock("@/stores/toast-store", () => ({
  copyToClipboard: mocks.copyToClipboard,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { date?: string }) =>
      options?.date ? `${key}:${options.date}` : key,
  }),
}));

vi.mock("@/api", () => ({
  listShareLinks: mocks.listShareLinks,
  createShareLink: mocks.createShareLink,
  deleteShareLink: mocks.deleteShareLink,
  listFilters: mocks.listFilters,
  listFolders: mocks.listFolders,
}));

function link(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: "1001",
    token: "abc123token",
    targetType: "folder",
    targetId: "2001",
    targetName: "Folder A",
    targetMissing: false,
    webEnabled: true,
    expired: false,
    createdAt: "2026-12-28T10:00:00Z",
    ...overrides,
  };
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listFilters.mockResolvedValue([]);
  mocks.listFolders.mockResolvedValue([]);
});

describe("只读分享链接（设置 → 数据控制）", () => {
  it("空状态：没有链接时显示空文案", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("data_control.share_links_empty")).toBeTruthy();
  });

  it("加载失败：显示错误文案", async () => {
    mocks.listShareLinks.mockRejectedValue(new Error("boom-share"));
    render(<ShareLinksSection />);

    expect(await screen.findByText("boom-share")).toBeTruthy();
  });

  it("已有链接：展示目标名、链接地址与 JSON/Atom/打开/撤销操作", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("Folder A")).toBeTruthy();
    expect(document.body.textContent).toContain("/share/abc123token");
    expect(screen.getByLabelText("data_control.share_links_copy_json")).toBeTruthy();
    expect(screen.getByLabelText("data_control.share_links_copy_atom")).toBeTruthy();
    expect(screen.getByLabelText("data_control.share_links_open")).toBeTruthy();
    expect(screen.getByLabelText("data_control.share_links_revoke")).toBeTruthy();
  });

  it("网页关闭的链接不显示打开网页按钮", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "3", token: "t-weboff", webEnabled: false }),
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");
    expect(
      screen.queryByLabelText("data_control.share_links_open"),
    ).toBeNull();
  });

  it("创建：选择目标后提交，带有效期与网页开关", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFolders.mockResolvedValue([
      { id: "2001", name: "Folder A", type: "article" },
    ]);
    mocks.createShareLink.mockResolvedValue(link());
    render(<ShareLinksSection />);

    await screen.findByText("data_control.share_links_empty");
    // 展开目标下拉并选中文件夹
    fireEvent.click(
      screen.getByLabelText("data_control.share_links_target"),
    );
    const option = await screen.findByRole("option", { name: "Folder A" });
    fireEvent.click(option);
    fireEvent.click(screen.getByText("data_control.share_links_create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: "folder",
          targetId: "2001",
          webEnabled: true,
          expiresAt: expect.any(String),
        }),
      ),
    );
  });

  it("状态徽标：过期 / 目标已删除 / 网页关闭分别标出，过期不显示打开网页", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "1", token: "t-expired", targetName: "Folder Expired", expired: true }),
      link({ id: "2", token: "t-missing", targetName: "Folder Missing", targetMissing: true }),
      link({ id: "3", token: "t-weboff", targetName: "Folder WebOff", webEnabled: false }),
    ]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("data_control.share_links_status_expired")).toBeTruthy();
    expect(screen.getByText("data_control.share_links_status_target_missing")).toBeTruthy();
    expect(screen.getByText("data_control.share_links_status_web_off")).toBeTruthy();
    expect(screen.queryByLabelText("data_control.share_links_open")).toBeNull();
    expect(screen.getAllByText("data_control.share_links_target_folder").length).toBeGreaterThanOrEqual(3);
  });

  it("有效期与类型：显示永不过期或有效期至，视图类型标出", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "1", token: "t-never", targetName: "Folder Never" }),
      link({
        id: "2",
        token: "t-expiring",
        targetName: "View Expiring",
        targetType: "view",
        expiresAt: "2027-01-27T10:00:00Z",
      }),
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder Never");
    expect(screen.getByText("data_control.share_links_expires_never")).toBeTruthy();
    expect(screen.getAllByText("data_control.share_links_target_view").length).toBeGreaterThanOrEqual(1);
    expect(document.body.textContent).toContain("2027/01/27");
  });

  it("复制 JSON / Atom 时复制对应完整 URL", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    mocks.copyToClipboard.mockResolvedValue(true);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");
    fireEvent.click(screen.getByLabelText("data_control.share_links_copy_json"));
    fireEvent.click(screen.getByLabelText("data_control.share_links_copy_atom"));

    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/abc123token/json`,
      "data_control.share_links_copied",
      "data_control.share_links_copy_failed",
    );
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/abc123token/feed.xml`,
      "data_control.share_links_copied",
      "data_control.share_links_copy_failed",
    );
  });

  it("没有可分享的视图或文件夹时给出提示", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("data_control.share_links_no_targets")).toBeTruthy();
  });

  it("撤销：弹层确认后调用删除接口", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");
    fireEvent.click(screen.getByLabelText("data_control.share_links_revoke"));

    // 确认弹层出现标题
    expect(
      await screen.findByText("data_control.share_links_revoke_confirm_title"),
    ).toBeTruthy();

    // 页脚确认按钮（与行内撤销按钮同文案，取弹层内的那一个）
    const confirmButtons = screen.getAllByText("data_control.share_links_revoke");
    const confirmButton = confirmButtons[confirmButtons.length - 1];
    expect(confirmButton).toBeTruthy();
    fireEvent.click(confirmButton as Element);

    await waitFor(() =>
      expect(mocks.deleteShareLink).toHaveBeenCalledWith("1001"),
    );
  });

  it("未选目标时创建按钮禁用", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFolders.mockResolvedValue([
      { id: "2001", name: "Folder A", type: "article" },
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("data_control.share_links_empty");
    const createButton = screen
      .getByText("data_control.share_links_create")
      .closest("button");
    expect(createButton).toBeTruthy();
    expect(createButton?.disabled).toBe(true);
  });
});
