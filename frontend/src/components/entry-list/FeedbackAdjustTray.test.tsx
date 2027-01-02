import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FeedbackAdjustTray } from "./FeedbackAdjustTray";
import { useFeedbackAdjustStore } from "@/stores/feedback-adjust-store";
import type { Entry, RecommendConstraint } from "@/types/api";

const hoisted = vi.hoisted(() => {
  const tFn = (key: string) => key;
  return {
    tFn,
    getRecommendFeedbackOptions: vi.fn(),
    listRecommendConstraints: vi.fn(),
    createRecommendConstraint: vi.fn(),
    deleteRecommendConstraint: vi.fn(),
    showToast: vi.fn(),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: hoisted.tFn }),
}));

vi.mock("@/api", () => ({
  getRecommendFeedbackOptions: hoisted.getRecommendFeedbackOptions,
  listRecommendConstraints: hoisted.listRecommendConstraints,
  createRecommendConstraint: hoisted.createRecommendConstraint,
  deleteRecommendConstraint: hoisted.deleteRecommendConstraint,
}));

vi.mock("@/stores/toast-store", () => ({
  showToast: hoisted.showToast,
}));

const entry: Entry = {
  id: "e1",
  feedId: "f1",
  title: "条目",
  content: "",
  read: false,
  starred: false,
  muted: false,
  publishedAt: "2026-12-31T00:00:00Z",
  createdAt: "2026-12-31T00:00:00Z",
  updatedAt: "2026-12-31T00:00:00Z",
};

const options = {
  entryId: "e1",
  feed: { id: "f1", title: "订阅 A" },
  author: { key: "author-key", label: "某作者" },
  tags: [
    { id: "t1", name: "营销推广", slug: "marketing" },
    { id: "t2", name: "独立游戏", slug: "indie" },
  ],
  notInterested: true,
  moreLike: false,
};

const createdTagConstraint: RecommendConstraint = {
  id: "c9",
  dimension: "tag",
  value: "t1",
  label: "营销推广",
};

function activate(active = true) {
  useFeedbackAdjustStore.setState({ activeEntryId: active ? "e1" : null });
  return render(<FeedbackAdjustTray entry={entry} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  useFeedbackAdjustStore.setState({ activeEntryId: null });
  hoisted.getRecommendFeedbackOptions.mockResolvedValue(options);
  hoisted.listRecommendConstraints.mockResolvedValue({ items: [] });
  hoisted.createRecommendConstraint.mockResolvedValue(createdTagConstraint);
  hoisted.deleteRecommendConstraint.mockResolvedValue({ revoked: true });
});

afterEach(() => {
  cleanup();
  useFeedbackAdjustStore.setState({ activeEntryId: null });
});

describe("FeedbackAdjustTray 行内调整少看范围", () => {
  it("未展开时不渲染任何内容；展开后是行内 region（无 dialog）并列出默认仅这篇 + 作者 / 订阅 / 标签 chips", async () => {
    const { rerender } = render(<FeedbackAdjustTray entry={entry} />);
    expect(screen.queryByTestId("feedback-adjust-tray")).toBeNull();
    expect(hoisted.getRecommendFeedbackOptions).not.toHaveBeenCalled();

    act(() => {
      useFeedbackAdjustStore.setState({ activeEntryId: "e1" });
    });
    rerender(<FeedbackAdjustTray entry={entry} />);

    const tray = await screen.findByTestId("feedback-adjust-tray");
    expect(tray.getAttribute("role")).toBe("region");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hoisted.getRecommendFeedbackOptions).toHaveBeenCalledWith("e1");
    expect(hoisted.listRecommendConstraints).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(screen.getByTestId("feedback-adjust-option-author-author-key")).toBeTruthy());
    expect(screen.getByTestId("feedback-adjust-option-feed-f1")).toBeTruthy();
    expect(screen.getByTestId("feedback-adjust-option-tag-t1")).toBeTruthy();
    expect(screen.getByTestId("feedback-adjust-option-tag-t2")).toBeTruthy();
    expect(screen.getByText("feedback.adjust_tray_default")).toBeTruthy();
    expect(screen.getByText("feedback.adjust_tray_more")).toBeTruthy();
  });

  it("默认「仅这篇」不写任何约束；展开加载完不调用 createRecommendConstraint", async () => {
    activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(hoisted.createRecommendConstraint).not.toHaveBeenCalled();
  });

  it("点标签 chip 立即创建少看约束并标记已选，再点一次撤销该约束", async () => {
    activate();
    const tagChip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(tagChip.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(tagChip);
    await waitFor(() =>
      expect(hoisted.createRecommendConstraint).toHaveBeenCalledWith({
        dimension: "tag",
        value: "t1",
        label: "营销推广",
      }),
    );
    await waitFor(() => expect(tagChip.getAttribute("aria-pressed")).toBe("true"));

    fireEvent.click(tagChip);
    await waitFor(() =>
      expect(hoisted.deleteRecommendConstraint).toHaveBeenCalledWith("c9"),
    );
    await waitFor(() => expect(tagChip.getAttribute("aria-pressed")).toBe("false"));
  });

  it("打开时回显已有的少看约束；点它直接撤销", async () => {
    hoisted.listRecommendConstraints.mockResolvedValue({
      items: [
        {
          id: 12,
          dimension: "author",
          value: "author-key",
          label: "某作者",
        },
      ],
    });
    activate();
    const authorChip = await screen.findByTestId("feedback-adjust-option-author-author-key");
    expect(authorChip.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(authorChip);
    await waitFor(() =>
      expect(hoisted.deleteRecommendConstraint).toHaveBeenCalledWith(12),
    );
    await waitFor(() => expect(authorChip.getAttribute("aria-pressed")).toBe("false"));
  });

  it("创建失败时 toast 提示且不把 chip 标成已选", async () => {
    hoisted.createRecommendConstraint.mockRejectedValueOnce(new Error("网络错误"));
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-feed-f1");
    fireEvent.click(chip);
    await waitFor(() => expect(hoisted.showToast).toHaveBeenCalledWith("网络错误"));
    expect(chip.getAttribute("aria-pressed")).toBe("false");
  });

  it("可选项加载失败显示错误与重试，重试成功后正常出 chips", async () => {
    hoisted.getRecommendFeedbackOptions.mockRejectedValueOnce(new Error("加载失败"));
    activate();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("加载失败");

    fireEvent.click(screen.getByTestId("feedback-adjust-retry"));
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(chip).toBeTruthy();
    expect(hoisted.getRecommendFeedbackOptions).toHaveBeenCalledTimes(2);
  });

  it("收起按钮与 Esc 都关闭行内面板", async () => {
    activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");

    fireEvent.click(screen.getByTestId("feedback-adjust-close"));
    expect(useFeedbackAdjustStore.getState().activeEntryId).toBeNull();

    act(() => {
      useFeedbackAdjustStore.setState({ activeEntryId: "e1" });
    });
    const tray = await screen.findByTestId("feedback-adjust-tray");
    fireEvent.keyDown(tray, { key: "Escape" });
    expect(useFeedbackAdjustStore.getState().activeEntryId).toBeNull();
  });

  it("条目卸载时关闭仍未收起的行内面板", async () => {
    const { unmount } = activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    unmount();
    expect(useFeedbackAdjustStore.getState().activeEntryId).toBeNull();
  });
});
