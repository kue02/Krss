import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommentsBackToTopButton } from "./CommentsBackToTopButton";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ioCallbacks: Array<() => void> = [];
let rafQueue: FrameRequestCallback[] = [];

class FakeIntersectionObserver {
  constructor(cb: () => void) {
    ioCallbacks.push(cb);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  ioCallbacks.length = 0;
  rafQueue = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

function flushRaf() {
  const queue = rafQueue;
  rafQueue = [];
  act(() => queue.forEach((cb) => cb(0)));
}

/** 评论区绝对顶部位置（滚动坐标）。 */
const COMMENT_TOP = 600;

function renderButton(initialScrollTop: number, onVisibleChange?: (visible: boolean) => void) {
  const scroller = document.createElement("div");
  scroller.scrollTop = initialScrollTop;
  // jsdom 元素默认没有 scrollTo 实现，手动挂 spy
  const scrollTo = vi.fn();
  Object.defineProperty(scroller, "scrollTo", {
    value: scrollTo,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(scroller, "getBoundingClientRect", {
    value: () => ({ top: 0, bottom: 800 }),
    configurable: true,
  });
  const root = document.createElement("div");
  Object.defineProperty(root, "getBoundingClientRect", {
    value: () => ({
      top: COMMENT_TOP - scroller.scrollTop,
      bottom: COMMENT_TOP + 1000 - scroller.scrollTop,
    }),
    configurable: true,
  });
  const rootRef = { current: root };
  render(
    <CommentsBackToTopButton
      commentRootRef={rootRef}
      scrollNode={scroller}
      onVisibleChange={onVisibleChange}
    />,
  );
  flushRaf();

  const scrollToTop = (value: number) => {
    scroller.scrollTop = value;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    flushRaf();
  };

  return { scrollTo, scrollToTop, button: screen.getByTestId("comments-back-to-top") };
}

describe("CommentsBackToTopButton 两段式状态机", () => {
  it("评论区在视口内时按钮隐藏", () => {
    const { button } = renderButton(200);
    expect(button.getAttribute("data-stage")).toBe("hidden");
  });

  it("显隐状态经 onVisibleChange 上报：初始隐藏，评论标题滚出视口后可见，回顶后隐藏", () => {
    const onVisibleChange = vi.fn();
    const { scrollToTop } = renderButton(200, onVisibleChange);
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);

    scrollToTop(700);
    expect(onVisibleChange).toHaveBeenLastCalledWith(true);

    scrollToTop(10);
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);
  });

  it("评论区顶部滚出视口进入 stage1；点击后平滑滚动，滚动到达才切 stage2", () => {
    const { scrollTo, scrollToTop, button } = renderButton(700);
    expect(button.getAttribute("data-stage")).toBe("stage1");
    expect(button.getAttribute("aria-label")).toBe("comments.back_to_comments");

    act(() => button.click());
    expect(scrollTo).toHaveBeenCalledWith({
      top: COMMENT_TOP - 12,
      behavior: "smooth",
    });
    // 滚动途中保持 stage1（未到达不切阶段），且按钮保持可见
    expect(button.getAttribute("data-stage")).toBe("stage1");

    scrollToTop(COMMENT_TOP - 12);
    expect(button.getAttribute("data-stage")).toBe("stage2");
    expect(button.getAttribute("aria-label")).toBe("comments.back_to_top_page");
  });

  it("平滑滚动被用户滚轮 / 触摸打断时取消阶段切换，保持 stage1", () => {
    const { scrollToTop, button } = renderButton(700);
    act(() => button.click());
    act(() => window.dispatchEvent(new Event("wheel")));

    // 断后即使滚到目标位置也不切 stage2
    scrollToTop(COMMENT_TOP - 12);
    // 评论区已进入视口，stage1 隐藏（内部阶段仍为 stage1）
    expect(button.getAttribute("data-stage")).toBe("hidden");
    // 再滚到仍看不到评论区标题的位置，还是 stage1
    scrollToTop(650);
    expect(button.getAttribute("data-stage")).toBe("stage1");
  });

  it("stage2 点击滚到页面顶部，滚动到达后复位隐藏", () => {
    const { scrollTo, scrollToTop, button } = renderButton(700);
    act(() => button.click());
    scrollToTop(COMMENT_TOP - 12);
    expect(button.getAttribute("data-stage")).toBe("stage2");

    act(() => button.click());
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
    // 尚未到达顶部，仍保持 stage2
    expect(button.getAttribute("data-stage")).toBe("stage2");

    scrollToTop(0);
    expect(button.getAttribute("data-stage")).toBe("hidden");
  });

  it("stage2 手动滚离评论区范围（滚过评论区底部）复位 stage1", () => {
    const { scrollToTop, button } = renderButton(700);
    act(() => button.click());
    scrollToTop(COMMENT_TOP - 12);
    expect(button.getAttribute("data-stage")).toBe("stage2");

    // 滚到评论区整体位于视口上方（滚动坐标超过评论区底部 1600）
    scrollToTop(1700);
    expect(button.getAttribute("data-stage")).toBe("stage1");
  });

  it("手动滚动回到页面顶部后复位隐藏", () => {
    const { scrollToTop, button } = renderButton(700);
    expect(button.getAttribute("data-stage")).toBe("stage1");

    scrollToTop(10);
    expect(button.getAttribute("data-stage")).toBe("hidden");
  });
});
