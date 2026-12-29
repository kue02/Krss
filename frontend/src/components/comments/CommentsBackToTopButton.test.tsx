import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommentsBackToTopButton } from "./CommentsBackToTopButton";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];

class FakeIntersectionObserver {
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    ioCallbacks.push(cb);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  ioCallbacks.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

function renderButton(scroller: HTMLDivElement, onVisibleChange?: (visible: boolean) => void) {
  const rootRef = { current: document.createElement("div") };
  // jsdom 的元素没有 scrollTo 实现，手动挂一个 spy
  const scrollTo = vi.fn();
  Object.defineProperty(scroller, "scrollTo", {
    value: scrollTo,
    configurable: true,
    writable: true,
  });
  render(
    <CommentsBackToTopButton
      commentRootRef={rootRef}
      scrollNode={scroller}
      onVisibleChange={onVisibleChange}
    />,
  );
  return { scrollTo };
}

describe("CommentsBackToTopButton 两段式状态机", () => {
  it("评论区在视口内时按钮隐藏", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 200;
    renderButton(scroller);
    const button = screen.getByTestId("comments-back-to-top");
    expect(button.className.includes("pointer-events-none")).toBe(true);
  });

  it("显隐状态经 onVisibleChange 上报：初始隐藏，滚出视口后上报可见，回顶后上报隐藏", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 200;
    const onVisibleChange = vi.fn();
    renderButton(scroller, onVisibleChange);
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);

    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: false }])));
    expect(onVisibleChange).toHaveBeenLastCalledWith(true);

    scroller.scrollTop = 10;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);
  });

  it("评论区滚出视口进入 stage1，点击滚到评论区并切 stage2", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 200;
    const { scrollTo } = renderButton(scroller);

    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: false }])));
    const button = screen.getByTestId("comments-back-to-top");
    expect(button.getAttribute("data-stage")).toBe("stage1");
    expect(button.getAttribute("aria-label")).toBe("comments.back_to_comments");

    act(() => button.click());
    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: expect.any(Number) }),
    );
    expect(button.getAttribute("data-stage")).toBe("stage2");
    expect(button.getAttribute("aria-label")).toBe("comments.back_to_top_page");
  });

  it("stage2 点击滚到页面顶部并复位隐藏", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 200;
    const { scrollTo } = renderButton(scroller);

    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: false }])));
    const button = screen.getByTestId("comments-back-to-top");
    act(() => button.click()); // stage1 → stage2
    act(() => button.click()); // stage2 → 顶部
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: expect.any(String) });
    expect(button.getAttribute("data-stage")).toBe("hidden");
  });

  it("手动滚动回到页面顶部后复位隐藏", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 200;
    renderButton(scroller);

    act(() => ioCallbacks.forEach((cb) => cb([{ isIntersecting: false }])));
    const button = screen.getByTestId("comments-back-to-top");
    expect(button.getAttribute("data-stage")).toBe("stage1");

    scroller.scrollTop = 10;
    act(() => scroller.dispatchEvent(new Event("scroll")));
    expect(button.getAttribute("data-stage")).toBe("hidden");
  });
});
