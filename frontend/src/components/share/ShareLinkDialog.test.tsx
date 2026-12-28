import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShareLinkDialog } from "./ShareLinkDialog";
import { useShareLinkDialogStore } from "@/stores/share-link-dialog-store";
import type { ShareDialogPreset } from "@/lib/share-links";
import type { ShareLink } from "@/types/share";

const mocks = vi.hoisted(() => ({
  createShareLink: vi.fn(),
  deleteShareLink: vi.fn(),
  copyToClipboard: vi.fn(),
}));

vi.mock("@/stores/toast-store", () => ({
  copyToClipboard: mocks.copyToClipboard,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count !== undefined ? `${key}:${options.count}` : key,
  }),
}));

vi.mock("@/api", () => ({
  createShareLink: mocks.createShareLink,
  deleteShareLink: mocks.deleteShareLink,
}));

function link(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: "2001",
    token: "dialog-token",
    targetType: "feeds",
    targetId: "0",
    targetKey: "",
    feedIds: ["feed-1"],
    targetName: "源甲",
    targetMissing: false,
    webEnabled: true,
    expired: false,
    createdAt: "2026-12-28T10:00:00Z",
    ...overrides,
  };
}

const preset: ShareDialogPreset = {
  targetType: "feeds",
  feedIds: ["feed-1"],
  targetName: "源甲",
};

function openDialog(next: ShareDialogPreset = preset) {
  useShareLinkDialogStore.getState().openShareLinkDialog(next);
}

afterEach(() => {
  cleanup();
  useShareLinkDialogStore.getState().closeShareLinkDialog();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("全局分享链接对话框", () => {
  it("顶部展示预设目标名与类型小标签", async () => {
    openDialog();
    render(<ShareLinkDialog />);

    expect(await screen.findByText("源甲")).toBeTruthy();
    expect(
      screen.getByText("data_control.share_links_target_feeds:1"),
    ).toBeTruthy();
  });

  it("生成成功：展示 Web / JSON / Atom 三条链接并可复制", async () => {
    mocks.createShareLink.mockResolvedValue(link());
    openDialog();
    render(<ShareLinkDialog />);

    await screen.findByText("源甲");
    fireEvent.click(screen.getByText("data_control.share_links_create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: "feeds",
          feedIds: ["feed-1"],
          webEnabled: true,
          expiresAt: expect.any(String),
        }),
      ),
    );

    expect(
      await screen.findByText(`${window.location.origin}/share/dialog-token`),
    ).toBeTruthy();
    expect(
      screen.getByText(`${window.location.origin}/share/dialog-token/json`),
    ).toBeTruthy();
    expect(
      screen.getByText(`${window.location.origin}/share/dialog-token/feed.xml`),
    ).toBeTruthy();

    fireEvent.click(screen.getByLabelText("data_control.share_links_copy_web"));
    fireEvent.click(screen.getByLabelText("data_control.share_links_copy_json"));
    fireEvent.click(screen.getByLabelText("data_control.share_links_copy_atom"));

    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/dialog-token`,
      "data_control.share_links_copied",
      "data_control.share_links_copy_failed",
    );
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/dialog-token/json`,
      "data_control.share_links_copied",
      "data_control.share_links_copy_failed",
    );
  });

  it("网页开关关闭时：生成成功仅展示 JSON / Atom 两条", async () => {
    mocks.createShareLink.mockResolvedValue(
      link({ webEnabled: false }),
    );
    openDialog();
    render(<ShareLinkDialog />);

    await screen.findByText("源甲");
    // 关掉网页开关
    fireEvent.click(screen.getByLabelText("data_control.share_links_web_enabled"));
    fireEvent.click(screen.getByText("data_control.share_links_create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({ webEnabled: false }),
      ),
    );

    await screen.findByText(`${window.location.origin}/share/dialog-token/json`);
    expect(
      screen.queryByText(`${window.location.origin}/share/dialog-token`),
    ).toBeNull();
  });

  it("创建失败：行内提示错误，可重试", async () => {
    mocks.createShareLink.mockRejectedValue(new Error("boom-dialog"));
    openDialog();
    render(<ShareLinkDialog />);

    await screen.findByText("源甲");
    fireEvent.click(screen.getByText("data_control.share_links_create"));

    expect(await screen.findByText("boom-dialog")).toBeTruthy();

    // 重试：修复后成功
    mocks.createShareLink.mockResolvedValue(link());
    fireEvent.click(screen.getByText("data_control.share_links_create"));
    await waitFor(() => expect(mocks.createShareLink).toHaveBeenCalledTimes(2));
  });

  it("撤销：确认后调用删除接口并关闭对话框", async () => {
    mocks.createShareLink.mockResolvedValue(link());
    mocks.deleteShareLink.mockResolvedValue(undefined);
    openDialog();
    render(<ShareLinkDialog />);

    await screen.findByText("源甲");
    fireEvent.click(screen.getByText("data_control.share_links_create"));
    await screen.findByText(`${window.location.origin}/share/dialog-token/json`);

    fireEvent.click(screen.getByLabelText("data_control.share_links_revoke"));
    expect(
      await screen.findByText("data_control.share_links_revoke_confirm_title"),
    ).toBeTruthy();

    const confirmButtons = screen.getAllByText("data_control.share_links_revoke");
    expect(confirmButtons.length).toBeGreaterThan(0);
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!);

    await waitFor(() =>
      expect(mocks.deleteShareLink).toHaveBeenCalledWith("2001"),
    );
    await waitFor(() =>
      expect(useShareLinkDialogStore.getState().open).toBe(false),
    );
  });

  it("关闭后再次打开：不残留上一次的链接结果", async () => {
    mocks.createShareLink.mockResolvedValue(link());
    openDialog();
    const { unmount } = render(<ShareLinkDialog />);

    await screen.findByText("源甲");
    fireEvent.click(screen.getByText("data_control.share_links_create"));
    await screen.findByText(`${window.location.origin}/share/dialog-token/json`);

    fireEvent.click(screen.getByText("actions.close"));
    await waitFor(() =>
      expect(useShareLinkDialogStore.getState().open).toBe(false),
    );
    unmount();

    openDialog({ targetType: "folder", targetId: "2001", targetName: "Folder A" });
    render(<ShareLinkDialog />);

    await screen.findByText("Folder A");
    expect(
      screen.queryByText(`${window.location.origin}/share/dialog-token/json`),
    ).toBeNull();
  });
});
