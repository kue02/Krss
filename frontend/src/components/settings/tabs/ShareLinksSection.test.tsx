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

/** 订阅列表由 useFeeds 钩子提供；测试里直接喂数组，避开 react-query Provider。 */
const { feedsData } = vi.hoisted(() => ({
  feedsData: [] as { id: string; title: string }[],
}));

vi.mock("@/stores/toast-store", () => ({
  copyToClipboard: mocks.copyToClipboard,
}));

/** t 必须稳定（与生产 react-i18next 一致），否则回调依赖 t 会触发 effect 循环重置错误态。 */
const { tFn } = vi.hoisted(() => ({
  tFn: (key: string, options?: { date?: string; count?: number }) =>
    options?.date
      ? `${key}:${options.date}`
      : options?.count !== undefined
        ? `${key}:${options.count}`
        : key,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: tFn }),
}));

vi.mock("@/api", () => ({
  listShareLinks: mocks.listShareLinks,
  createShareLink: mocks.createShareLink,
  deleteShareLink: mocks.deleteShareLink,
  listFilters: mocks.listFilters,
  listFolders: mocks.listFolders,
}));

vi.mock("@/hooks/useFeeds", () => ({
  useFeeds: () => ({ data: feedsData }),
}));

function link(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: "1001",
    token: "abc123token",
    targetType: "folder",
    targetId: "2001",
    targetKey: "",
    feedIds: [],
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
  feedsData.length = 0;
  mocks.listFilters.mockResolvedValue([]);
  mocks.listFolders.mockResolvedValue([]);
});

/** 打开某一行尾的「⋯」菜单（JSON / Atom / 撤销 收在这里）。 */
async function openRowMenu() {
  fireEvent.click(screen.getByLabelText("automation.more_actions"));
}

describe("只读分享链接（设置 → 插件 · 内置能力卡片）", () => {
  it("空状态：卡片标题 / 内置徽章 / 说明在，没有链接时显示空文案", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    render(<ShareLinksSection />);

    const card = await screen.findByTestId("share-links-builtin");
    expect(screen.getByText("share_links.title")).toBeTruthy();
    expect(screen.getByText("plugins.builtin")).toBeTruthy();
    expect(screen.getByText("share_links.hint")).toBeTruthy();
    expect(await screen.findByText("share_links.empty")).toBeTruthy();
    expect(card).toBeTruthy();
  });

  it("加载失败：显示错误文案，点重试重新拉取", async () => {
    mocks.listShareLinks.mockRejectedValue(new Error("boom-share"));
    render(<ShareLinksSection />);

    expect(await screen.findByText("boom-share")).toBeTruthy();
    expect(mocks.listShareLinks).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("share_links.retry"));
    await waitFor(() =>
      expect(mocks.listShareLinks).toHaveBeenCalledTimes(2),
    );
  });

  it("已有链接：展示目标名、链接地址；网页复制 / 打开在外面，JSON/Atom/撤销在菜单里", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("Folder A")).toBeTruthy();
    expect(document.body.textContent).toContain("/share/abc123token");
    // 外露的两个动作：复制网页、打开网页
    expect(screen.getByLabelText("share_links.copy_web")).toBeTruthy();
    expect(screen.getByLabelText("share_links.open")).toBeTruthy();

    await openRowMenu();
    expect(
      await screen.findByRole("menuitem", { name: "share_links.copy_json" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("menuitem", { name: "share_links.copy_atom" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("menuitem", { name: "share_links.revoke" }),
    ).toBeTruthy();
  });

  it("网页关闭的链接不显示打开网页按钮", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "3", token: "t-weboff", webEnabled: false }),
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");
    expect(screen.queryByLabelText("share_links.open")).toBeNull();
  });

  it("分组下拉：视图组 7 项，文件夹组含智能文件夹与订阅文件夹", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFilters.mockResolvedValue([
      { id: "view-1", name: "智能文件夹甲", kind: "view" },
    ]);
    mocks.listFolders.mockResolvedValue([
      { id: "folder-1", name: "订阅文件夹甲", type: "article" },
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");

    fireEvent.click(screen.getByLabelText("share_links.target"));

    // 视图组：文章 / 图片 / 通知 / 社交 / 视频 / 播客 / 推荐
    for (const label of [
      "content_type.article",
      "content_type.picture",
      "content_type.notification",
      "content_type.social",
      "content_type.video",
      "content_type.podcast",
      "content_type.recommended",
    ]) {
      expect(await screen.findByRole("option", { name: label })).toBeTruthy();
    }
    // 文件夹组：智能文件夹 + 订阅文件夹（选项文案带类型备注，按前缀匹配）
    expect(screen.getByRole("option", { name: /智能文件夹甲/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /订阅文件夹甲/ })).toBeTruthy();
  });

  it("创建：选订阅文件夹后提交，payload 带 targetId 与有效期", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFolders.mockResolvedValue([
      { id: "2001", name: "Folder A", type: "article" },
    ]);
    mocks.createShareLink.mockResolvedValue(link());
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");
    fireEvent.click(screen.getByLabelText("share_links.target"));
    fireEvent.click(await screen.findByRole("option", { name: /Folder A/ }));
    fireEvent.click(screen.getByText("share_links.create"));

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

  it("创建：选智能文件夹后提交，payload 带 smart_folder 与 targetId", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFilters.mockResolvedValue([
      { id: "4001", name: "精选视图", kind: "view" },
    ]);
    mocks.createShareLink.mockResolvedValue(
      link({ targetType: "smart_folder", targetId: "4001", targetName: "精选视图" }),
    );
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");
    fireEvent.click(screen.getByLabelText("share_links.target"));
    fireEvent.click(await screen.findByRole("option", { name: /精选视图/ }));
    fireEvent.click(screen.getByText("share_links.create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: "smart_folder",
          targetId: "4001",
          webEnabled: true,
        }),
      ),
    );
  });

  it("创建：选视图后提交，payload 带 targetKey", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.createShareLink.mockResolvedValue(
      link({ targetType: "view", targetKey: "article" }),
    );
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");
    fireEvent.click(screen.getByLabelText("share_links.target"));
    fireEvent.click(
      await screen.findByRole("option", { name: "content_type.article" }),
    );
    fireEvent.click(screen.getByText("share_links.create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: "view",
          targetKey: "article",
          webEnabled: true,
        }),
      ),
    );
  });

  it("批量选订阅：勾选后提交，payload 带 feedIds；选订阅与选目标互斥", async () => {
    feedsData.push(
      { id: "feed-1", title: "源甲" },
      { id: "feed-2", title: "源乙" },
    );
    mocks.listShareLinks.mockResolvedValue([]);
    mocks.listFolders.mockResolvedValue([
      { id: "2001", name: "Folder A", type: "article" },
    ]);
    mocks.createShareLink.mockResolvedValue(
      link({ targetType: "feeds", feedIds: ["feed-1", "feed-2"] }),
    );
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");

    // 先选一个文件夹目标，再打开订阅选择器勾选两个订阅 —— 目标被清空
    fireEvent.click(screen.getByLabelText("share_links.target"));
    fireEvent.click(await screen.findByRole("option", { name: /Folder A/ }));

    fireEvent.click(screen.getByLabelText("share_links.pick_feeds"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "源甲" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "源乙" }));

    // 已选 chips 展示两个订阅（弹层复选行与 chip 同名，两者都在）
    expect(screen.getAllByText("源甲").length).toBeGreaterThan(0);
    expect(screen.getAllByText("源乙").length).toBeGreaterThan(0);
    expect(screen.getByText("share_links.selected_feeds:2")).toBeTruthy();

    fireEvent.click(screen.getByText("share_links.create"));

    await waitFor(() =>
      expect(mocks.createShareLink).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: "feeds",
          feedIds: ["feed-1", "feed-2"],
          webEnabled: true,
        }),
      ),
    );
  });

  it("chips 可移除：点 × 取消勾选，未选目标时创建按钮禁用", async () => {
    feedsData.push({ id: "feed-1", title: "源甲" });
    mocks.listShareLinks.mockResolvedValue([]);
    render(<ShareLinksSection />);

    await screen.findByText("share_links.empty");
    fireEvent.click(screen.getByLabelText("share_links.pick_feeds"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "源甲" }));
    await waitFor(() =>
      expect(
        screen.getByText("share_links.selected_feeds:1"),
      ).toBeTruthy(),
    );

    // 移除 chip：摘要回到「选择订阅」，复选行仍留在弹层里
    fireEvent.click(screen.getByLabelText("share_links.chip_remove"));
    await waitFor(() =>
      expect(
        screen.queryByText("share_links.selected_feeds:1"),
      ).toBeNull(),
    );

    const createButton = screen
      .getByText("share_links.create")
      .closest("button");
    expect(createButton?.disabled).toBe(true);
  });

  it("状态徽标：过期 / 目标已删除 / 网页关闭分别标出，过期不显示打开网页", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "1", token: "t-expired", targetName: "Folder Expired", expired: true }),
      link({ id: "2", token: "t-missing", targetName: "Folder Missing", targetMissing: true }),
      link({ id: "3", token: "t-weboff", targetName: "Folder WebOff", webEnabled: false }),
    ]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("share_links.status_expired")).toBeTruthy();
    expect(screen.getByText("share_links.status_target_missing")).toBeTruthy();
    expect(screen.getByText("share_links.status_web_off")).toBeTruthy();
    expect(screen.queryByLabelText("share_links.open")).toBeNull();
  });

  it("类型标签：视图用本地化名称，订阅按数量显示", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({
        id: "1",
        token: "t-view",
        targetType: "view",
        targetKey: "article",
        targetName: "文章",
      }),
      link({
        id: "2",
        token: "t-feeds",
        targetType: "feeds",
        feedIds: ["a", "b"],
        targetName: "源甲",
      }),
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("content_type.article");
    expect(screen.getByText("share_links.target_feeds:2")).toBeTruthy();
  });

  it("有效期与类型：显示永不过期或有效期至，视图类型标出", async () => {
    mocks.listShareLinks.mockResolvedValue([
      link({ id: "1", token: "t-never", targetName: "Folder Never" }),
      link({
        id: "2",
        token: "t-expiring",
        targetName: "View Expiring",
        targetType: "view",
        targetKey: "video",
        expiresAt: "2027-01-27T10:00:00Z",
      }),
    ]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder Never");
    expect(screen.getByText("share_links.expires_never")).toBeTruthy();
    expect(screen.getAllByText("share_links.target_view").length).toBeGreaterThanOrEqual(1);
    expect(document.body.textContent).toContain("2027/01/27");
  });

  it("复制 JSON / Atom 时复制对应完整 URL（菜单内触发）", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    mocks.copyToClipboard.mockResolvedValue(true);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");

    await openRowMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "share_links.copy_json" }),
    );

    // 菜单选完即收起，重新打开再点 Atom
    await openRowMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "share_links.copy_atom" }),
    );

    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/abc123token/json`,
      "share_links.copied",
      "share_links.copy_failed",
    );
    expect(mocks.copyToClipboard).toHaveBeenCalledWith(
      `${window.location.origin}/share/abc123token/feed.xml`,
      "share_links.copied",
      "share_links.copy_failed",
    );
  });

  it("没有可分享的视图、文件夹或订阅时给出提示", async () => {
    mocks.listShareLinks.mockResolvedValue([]);
    render(<ShareLinksSection />);

    expect(await screen.findByText("share_links.no_targets")).toBeTruthy();
  });

  it("撤销：菜单内触发，弹层确认后调用删除接口", async () => {
    mocks.listShareLinks.mockResolvedValue([link()]);
    render(<ShareLinksSection />);

    await screen.findByText("Folder A");
    await openRowMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "share_links.revoke" }),
    );

    expect(
      await screen.findByText("share_links.revoke_confirm_title"),
    ).toBeTruthy();

    const confirmButtons = screen.getAllByText("share_links.revoke");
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

    await screen.findByText("share_links.empty");
    const createButton = screen
      .getByText("share_links.create")
      .closest("button");
    expect(createButton).toBeTruthy();
    expect(createButton?.disabled).toBe(true);
  });
});
