import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FeedbackAdjustTray } from "./FeedbackAdjustTray";
import {
  feedbackAdjustTrayId,
  makeFeedbackAdjustKey,
  useFeedbackAdjustStore,
} from "@/stores/feedback-adjust-store";
import type { Entry, FeedbackOptions, RecommendConstraint } from "@/types/api";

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

const options: FeedbackOptions = {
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

function keyFor(scope = "default", entryId = entry.id) {
  return makeFeedbackAdjustKey(scope, entryId);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function activate(active = true, scope = "default") {
  useFeedbackAdjustStore.setState({ activeKey: active ? keyFor(scope) : null });
  return render(<FeedbackAdjustTray entry={entry} adjustScope={scope} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  useFeedbackAdjustStore.setState({ activeKey: null });
  hoisted.getRecommendFeedbackOptions.mockResolvedValue(options);
  hoisted.listRecommendConstraints.mockResolvedValue({ items: [] });
  hoisted.createRecommendConstraint.mockResolvedValue(createdTagConstraint);
  hoisted.deleteRecommendConstraint.mockResolvedValue({ revoked: true });
});

afterEach(() => {
  cleanup();
  useFeedbackAdjustStore.setState({ activeKey: null });
});

describe("FeedbackAdjustTray 行内调整少看范围", () => {
  it("未展开时不渲染任何内容；展开后是行内 region（无 dialog）并列出默认仅这篇 + 作者 / 订阅 / 标签 chips", async () => {
    const { rerender } = render(<FeedbackAdjustTray entry={entry} />);
    expect(screen.queryByTestId("feedback-adjust-tray")).toBeNull();
    expect(hoisted.getRecommendFeedbackOptions).not.toHaveBeenCalled();

    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: keyFor() });
    });
    rerender(<FeedbackAdjustTray entry={entry} />);

    const tray = await screen.findByTestId("feedback-adjust-tray");
    expect(tray.getAttribute("role")).toBe("region");
    expect(tray.id).toBe(feedbackAdjustTrayId(keyFor()));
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

  it("没有任何可追加少看项时给出空态说明", async () => {
    hoisted.getRecommendFeedbackOptions.mockResolvedValue({
      ...options,
      author: null,
      feed: null,
      tags: [],
    });
    activate();
    expect(await screen.findByText("feedback.adjust_tray_empty")).toBeTruthy();
    expect(screen.queryByText("feedback.adjust_tray_more")).toBeNull();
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

  it("提交中不原生禁用 chip（aria-disabled + aria-busy，焦点不丢）且重复点击不会重复创建", async () => {
    const pending = deferred<RecommendConstraint>();
    hoisted.createRecommendConstraint.mockReturnValue(pending.promise);
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    // 先让打开面板的 rAF 聚焦落到面板根，再模拟用户把焦点移到 chip
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    chip.focus();
    expect(document.activeElement).toBe(chip);
    fireEvent.click(chip);
    await waitFor(() => {
      expect(chip.parentElement?.getAttribute("aria-busy")).toBe("true");
      expect(chip.getAttribute("aria-label")).toContain("feedback.options_loading");
    });
    expect(chip.getAttribute("aria-disabled")).toBe("true");
    expect((chip as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(chip);

    fireEvent.click(chip);
    expect(hoisted.createRecommendConstraint).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(createdTagConstraint);
    });
    await waitFor(() => expect(chip.getAttribute("aria-pressed")).toBe("true"));
    expect(chip.parentElement?.getAttribute("aria-busy")).toBe("false");
    expect(chip.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(chip);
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

  it("应用追加少看项后，「仅这篇」的说明改为已附加少看规则", async () => {
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(
      screen.getByTestId("feedback-adjust-tray").querySelector(
        '[title="feedback.adjust_tray_default_hint"]',
      ),
    ).toBeTruthy();
    fireEvent.click(chip);
    await waitFor(() => expect(chip.getAttribute("aria-pressed")).toBe("true"));
    const tray = screen.getByTestId("feedback-adjust-tray");
    expect(tray.querySelector('[title="feedback.adjust_tray_default_hint"]')).toBeNull();
    expect(
      tray.querySelector('[title="feedback.adjust_tray_default_with_rules"]'),
    ).toBeTruthy();
  });

  it("全局存在与本篇无关的少看约束时，「仅这篇」仍显示默认说明", async () => {
    hoisted.listRecommendConstraints.mockResolvedValue({
      items: [{ id: 5, dimension: "tag", value: "other-tag", label: "别的标签" }],
    });
    activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    const tray = screen.getByTestId("feedback-adjust-tray");
    expect(tray.querySelector('[title="feedback.adjust_tray_default_hint"]')).toBeTruthy();
    expect(
      tray.querySelector('[title="feedback.adjust_tray_default_with_rules"]'),
    ).toBeNull();
  });

  it("创建失败时 toast 提示且不把 chip 标成已选", async () => {
    hoisted.createRecommendConstraint.mockRejectedValueOnce(new Error("网络错误"));
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-feed-f1");
    fireEvent.click(chip);
    await waitFor(() => expect(hoisted.showToast).toHaveBeenCalledWith("网络错误"));
    expect(chip.getAttribute("aria-pressed")).toBe("false");
  });

  it("可选项加载失败显示错误与重试（alert 只包错误文本），重试时焦点回到面板并正常出 chips", async () => {
    hoisted.getRecommendFeedbackOptions.mockRejectedValueOnce(new Error("加载失败"));
    activate();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("加载失败");
    expect(alert.querySelector("button")).toBeNull();
    const tray = screen.getByTestId("feedback-adjust-tray");
    const retry = screen.getByTestId("feedback-adjust-retry");
    retry.focus();
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    expect(document.activeElement).toBe(tray);
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(chip).toBeTruthy();
    expect(hoisted.getRecommendFeedbackOptions).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(tray);
  });

  it("已生效约束列表加载失败也进入错误态（不当作没有已应用约束，避免点 chip 误续期）", async () => {
    hoisted.listRecommendConstraints.mockRejectedValueOnce(new Error("约束列表不可用"));
    activate();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("约束列表不可用");
    expect(screen.queryByTestId("feedback-adjust-option-tag-t1")).toBeNull();
    expect(hoisted.createRecommendConstraint).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("feedback-adjust-retry"));
    expect(await screen.findByTestId("feedback-adjust-option-tag-t1")).toBeTruthy();
    expect(hoisted.listRecommendConstraints).toHaveBeenCalledTimes(2);
  });

  it("收起按钮关闭行内面板，并把焦点还给「调整」入口", async () => {
    const trigger = document.createElement("button");
    trigger.dataset.feedbackAdjustTrigger = keyFor();
    document.body.appendChild(trigger);
    try {
      activate();
      await screen.findByTestId("feedback-adjust-option-tag-t1");
      fireEvent.click(screen.getByTestId("feedback-adjust-close"));
      expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it("Esc 在焦点仍停留于「调整」按钮时也能关闭面板并归还焦点", async () => {
    const trigger = document.createElement("button");
    trigger.dataset.feedbackAdjustTrigger = keyFor();
    document.body.appendChild(trigger);
    try {
      activate();
      await screen.findByTestId("feedback-adjust-option-tag-t1");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it("Esc 遇到已处理的按键 / 输入法组词 / 焦点不在面板作用域时不抢着关闭", async () => {
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    const key = keyFor();

    chip.focus();
    const prevented = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    prevented.preventDefault();
    document.dispatchEvent(prevented);
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(key);

    const composing = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true });
    document.dispatchEvent(composing);
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(key);

    chip.blur();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(key);
  });

  it("面板内按键不再冒泡给外层 role=button 行与全局热键，Esc 由面板优先收起", async () => {
    const parentKeyDown = vi.fn();
    const windowKeyDown = vi.fn();
    window.addEventListener("keydown", windowKeyDown);
    const key = keyFor();
    useFeedbackAdjustStore.setState({ activeKey: key });
    render(
      <div role="button" tabIndex={0} onKeyDown={parentKeyDown}>
        <FeedbackAdjustTray entry={entry} />
      </div>,
    );
    try {
      const tray = await screen.findByTestId("feedback-adjust-tray");
      const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
      fireEvent.keyDown(tray, { key: "Enter" });
      fireEvent.keyDown(tray, { key: " " });
      fireEvent.keyDown(chip, { key: "j" });
      fireEvent.keyDown(chip, { key: "r" });
      expect(parentKeyDown).not.toHaveBeenCalled();
      expect(windowKeyDown).not.toHaveBeenCalled();
      fireEvent.keyDown(tray, { key: "Escape" });
      expect(parentKeyDown).not.toHaveBeenCalled();
      expect(windowKeyDown).not.toHaveBeenCalled();
      expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
    } finally {
      window.removeEventListener("keydown", windowKeyDown);
    }
  });

  it("SearchModal 宿主内 Esc 先在 window capture 收面板，不落到 Radix 的 document capture 关整个弹窗", async () => {
    activate();
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    const radixDocumentCapture = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
    });
    document.addEventListener("keydown", radixDocumentCapture, true);
    try {
      chip.focus();
      fireEvent.keyDown(chip, { key: "Escape" });
      expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
      expect(radixDocumentCapture).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", radixDocumentCapture, true);
    }
  });

  it("焦点不在本面板作用域时，不抢 document capture 上弹窗的 Esc", async () => {
    activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    const key = keyFor();
    const documentCapture = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
    });
    document.addEventListener("keydown", documentCapture, true);
    try {
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(documentCapture).toHaveBeenCalledTimes(1);
      expect(useFeedbackAdjustStore.getState().activeKey).toBe(key);
    } finally {
      document.removeEventListener("keydown", documentCapture, true);
    }
  });

  it("收起后立即重开时旧写请求完成会触发当前面板重新对齐服务端", async () => {
    const pending = deferred<RecommendConstraint>();
    hoisted.createRecommendConstraint.mockReturnValueOnce(pending.promise);
    const { rerender } = activate();
    const chip = await screen.findByTestId("feedback-adjust-option-tag-t1");
    fireEvent.click(chip);
    await waitFor(() => expect(hoisted.createRecommendConstraint).toHaveBeenCalledTimes(1));

    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: null });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);
    await flushMicrotasks();

    const listCallsBeforeReopen = hoisted.listRecommendConstraints.mock.calls.length;
    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: keyFor() });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    const callsAfterReopen = hoisted.listRecommendConstraints.mock.calls.length;
    expect(callsAfterReopen).toBeGreaterThan(listCallsBeforeReopen);

    await act(async () => {
      pending.resolve(createdTagConstraint);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(hoisted.listRecommendConstraints.mock.calls.length).toBeGreaterThan(callsAfterReopen),
    );
  });

  it("条目卸载时延后关闭仍未收起的行内面板", async () => {
    const { unmount } = activate();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    unmount();
    await waitFor(() => expect(useFeedbackAdjustStore.getState().activeKey).toBeNull());
  });

  it("StrictMode 下条件挂载不自杀：挂载→清理→重挂载后仍保持展开", async () => {
    const key = keyFor("hover");
    useFeedbackAdjustStore.setState({ activeKey: key });
    render(
      <StrictMode>
        <FeedbackAdjustTray entry={entry} adjustScope="hover" />
      </StrictMode>,
    );
    const tray = await screen.findByTestId("feedback-adjust-tray");
    await flushMicrotasks();
    await screen.findByTestId("feedback-adjust-option-tag-t1");
    expect(tray.isConnected).toBe(true);
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(key);
  });

  it("实例作用域隔离：另一个实例卸载不会关掉当前展开实例", async () => {
    const first = render(<FeedbackAdjustTray entry={entry} adjustScope="a" />);
    const second = render(<FeedbackAdjustTray entry={entry} adjustScope="b" />);
    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: keyFor("a") });
    });
    await screen.findByTestId("feedback-adjust-tray");
    await flushMicrotasks();

    second.unmount();
    await flushMicrotasks();
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(keyFor("a"));
    expect(screen.getByTestId("feedback-adjust-tray").id).toBe(
      feedbackAdjustTrayId(keyFor("a")),
    );

    first.unmount();
    await waitFor(() =>
      expect(useFeedbackAdjustStore.getState().activeKey).toBeNull(),
    );
  });

  it("重试后的旧 load 响应不会覆盖新一次打开的数据", async () => {
    hoisted.getRecommendFeedbackOptions.mockRejectedValueOnce(new Error("首次失败"));
    const { rerender } = activate();
    await screen.findByRole("alert");

    const stale = deferred<FeedbackOptions>();
    hoisted.getRecommendFeedbackOptions.mockReturnValueOnce(stale.promise);
    fireEvent.click(screen.getByTestId("feedback-adjust-retry"));
    await flushMicrotasks();

    // 收起再重开：旧重试请求（stale）仍未返回
    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: null });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);
    await flushMicrotasks();

    const freshOptions: FeedbackOptions = {
      ...options,
      tags: [{ id: "t9", name: "新技术", slug: "fresh" }],
    };
    hoisted.getRecommendFeedbackOptions.mockResolvedValueOnce(freshOptions);
    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: keyFor() });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);
    expect(await screen.findByTestId("feedback-adjust-option-tag-t9")).toBeTruthy();

    await act(async () => {
      stale.resolve(options);
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(screen.getByTestId("feedback-adjust-option-tag-t9")).toBeTruthy();
    expect(screen.queryByTestId("feedback-adjust-option-tag-t1")).toBeNull();
  });

  it("重新展开时先显示 loading（不闪上次的旧 chips）", async () => {
    const { rerender } = activate();
    expect(await screen.findByTestId("feedback-adjust-option-tag-t1")).toBeTruthy();

    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: null });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);
    await flushMicrotasks();

    const pending = deferred<FeedbackOptions>();
    hoisted.getRecommendFeedbackOptions.mockReturnValueOnce(pending.promise);
    act(() => {
      useFeedbackAdjustStore.setState({ activeKey: keyFor() });
    });
    rerender(<FeedbackAdjustTray entry={entry} adjustScope="default" />);

    expect(screen.getByText("feedback.options_loading")).toBeTruthy();
    expect(screen.queryByTestId("feedback-adjust-option-tag-t1")).toBeNull();

    await act(async () => {
      pending.resolve(options);
    });
    expect(await screen.findByTestId("feedback-adjust-option-tag-t1")).toBeTruthy();
  });
});
