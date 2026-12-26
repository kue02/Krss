import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/types/api";
import type { MobileEntryPagerController } from "./mobile-entry-pager-context";

const mocks = vi.hoisted(() => ({
  selectEntry: vi.fn(),
  getEntry: vi.fn(),
  noMotion: false,
  controller: null as MobileEntryPagerController | null,
}));

vi.mock("@/api", () => ({
  getEntry: mocks.getEntry,
}));

vi.mock("@/hooks/useSelection", () => ({
  useSelection: () => ({ selectEntry: mocks.selectEntry }),
}));

vi.mock("@/hooks/useUISettings", () => ({
  useUISettingKey: (key: string) => {
    if (key === "reduceMotion") return mocks.noMotion;
    if (key === "articlePushDirection") return mocks.noMotion ? "none" : "right";
    return undefined;
  },
}));

import { MobileEntryPager } from "./MobileEntryPager";
import { useMobileEntryPager } from "./mobile-entry-pager-context";
import type { MobileEntryPagerPageState } from "./MobileEntryPager";

const VIEWPORT_WIDTH = 390;
const LIST_KEY = ["entries", { contentType: "article", unreadOnly: false }] as const;

let now = 1000;
let setHarnessEntryId: ((id: string) => void) | null = null;

function makeEntry(id: string): Entry {
  return {
    id,
    feedId: "feed-1",
    title: `Title ${id}`,
    read: false,
    starred: false,
    muted: false,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

function makeClient(ids: string[]): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(LIST_KEY, {
    pages: [{ entries: ids.map(makeEntry) }],
  });
  return client;
}

function ControllerProbe() {
  const controller = useMobileEntryPager();
  useEffect(() => {
    mocks.controller = controller;
    return () => {
      mocks.controller = null;
    };
  }, [controller]);
  return null;
}

function PagerHarness({
  client,
  initialId,
  pageExtra,
}: {
  client: QueryClient;
  initialId: string;
  pageExtra?: (id: string) => ReactNode;
}) {
  const [entryId, setEntryId] = useState(initialId);
  useEffect(() => {
    setHarnessEntryId = setEntryId;
    return () => {
      setHarnessEntryId = null;
    };
  }, []);
  return (
    <QueryClientProvider client={client}>
      <MobileEntryPager
        entryId={entryId}
        renderEntry={(id, state: MobileEntryPagerPageState) => (
          <div
            data-testid={`page-${id}`}
            data-page-active={state.pageActive ? "true" : "false"}
            data-arrived={state.arrivedBySwitch ? "true" : "false"}
          >
            <ControllerProbe />
            <span>{`content ${id}`}</span>
            {pageExtra?.(id)}
          </div>
        )}
      />
    </QueryClientProvider>
  );
}

function touchEvent(
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  x: number,
  y: number,
  touchCount = 1,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const active = type === "touchstart" || type === "touchmove";
  const touches = active
    ? Array.from({ length: touchCount }, (_, index) => ({
        clientX: x,
        clientY: y,
        identifier: index + 1,
      }))
    : [];
  Object.defineProperty(event, "touches", { value: touches });
  Object.defineProperty(event, "changedTouches", {
    value: [{ clientX: x, clientY: y, identifier: 1 }],
  });
  return event;
}

function fireTouch(
  target: Element,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  x: number,
  y: number,
  advanceMs = 0,
  touchCount = 1,
) {
  now += advanceMs;
  const event = touchEvent(type, x, y, touchCount);
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function fireTransitionEnd(target: Element) {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: "transform" });
  act(() => {
    target.dispatchEvent(event);
  });
}

function getTrack(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("[data-mobile-pager-track]")!;
}

function getRoot(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("[data-mobile-entry-pager]")!;
}

function pageIds(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[data-mobile-pager-page]"),
  ).map((el) => el.dataset.mobilePagerPage ?? "");
}

function pageEl(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(
    `[data-mobile-pager-page="${id}"]`,
  )!;
}

function translateX(transform: string): number {
  const match = /translate3d\((-?[\d.]+)px/.exec(transform);
  return match ? Number(match[1]) : Number.NaN;
}

function renderPager(ids: string[], initialId: string, extra?: (id: string) => ReactNode) {
  const client = makeClient(ids);
  const utils = render(
    <PagerHarness client={client} initialId={initialId} pageExtra={extra} />,
  );
  return { ...utils, client };
}

beforeEach(() => {
  now = 1000;
  mocks.noMotion = false;
  mocks.controller = null;
  mocks.selectEntry.mockReset();
  mocks.selectEntry.mockImplementation((id: string | null) => {
    if (id && setHarnessEntryId) setHarnessEntryId(id);
  });
  mocks.getEntry.mockReset();
  mocks.getEntry.mockImplementation(async (id: string) => makeEntry(id));
  setHarnessEntryId = null;
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: VIEWPORT_WIDTH,
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  setHarnessEntryId = null;
  vi.restoreAllMocks();
});

describe("MobileEntryPager · 挂载与邻篇", () => {
  it("并排挂载最长列表里的上一篇 / 当前篇 / 下一篇，邻页 inert 且 pageActive=false", async () => {
    const { container, client } = renderPager(["a", "b", "c", "d"], "b");
    expect(pageIds(container)).toEqual(["a", "b", "c"]);

    const current = pageEl(container, "b");
    expect(current.dataset.active).toBe("true");
    expect(current.hasAttribute("inert")).toBe(false);
    expect(current.getAttribute("aria-hidden")).toBeNull();

    for (const id of ["a", "c"]) {
      const page = pageEl(container, id);
      expect(page.dataset.active).toBe("false");
      expect(page.hasAttribute("inert")).toBe(true);
      expect(page.getAttribute("aria-hidden")).toBe("true");
      expect(page.className).toContain("pointer-events-none");
      expect(screen.getByTestId(`page-${id}`).dataset.pageActive).toBe("false");
      expect(screen.getByTestId(`page-${id}`).dataset.arrived).toBe("false");
    }
    expect(screen.getByTestId("page-b").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-b").dataset.arrived).toBe("false");

    // 预热邻篇详情，并提前挂载邻页真实内容
    await waitFor(() => {
      expect(mocks.getEntry).toHaveBeenCalledWith("a", expect.anything());
      expect(mocks.getEntry).toHaveBeenCalledWith("c", expect.anything());
    });

    // 最长列表口径：另一份更短 / 更长的列表都以最长且包含当前条目的为准
    act(() => {
      client.setQueryData(["entries", { contentType: "article", unreadOnly: true }], {
        pages: [{ entries: [makeEntry("a"), makeEntry("b")] }],
      });
    });
    expect(pageIds(container)).toEqual(["a", "b", "c"]);
  });

  it("首篇只挂两页、末篇只挂两页、单篇只挂一页", () => {
    const first = renderPager(["a", "b", "c"], "a");
    expect(pageIds(first.container)).toEqual(["a", "b"]);
    cleanup();

    const last = renderPager(["a", "b", "c"], "c");
    expect(pageIds(last.container)).toEqual(["b", "c"]);
    cleanup();

    const only = renderPager(["a"], "a");
    expect(pageIds(only.container)).toEqual(["a"]);
  });

  it("缓存列表追加下一页后自动出现新的邻页", async () => {
    const { container, client } = renderPager(["a", "b"], "b");
    expect(pageIds(container)).toEqual(["a", "b"]);

    act(() => {
      client.setQueryData(LIST_KEY, {
        pages: [{ entries: ["a", "b", "c"].map(makeEntry) }],
      });
    });
    await waitFor(() => expect(pageIds(container)).toEqual(["a", "b", "c"]));
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("false");
  });
});

describe("MobileEntryPager · 无级跟手与松手切换", () => {
  it("向左拖 100px 轨道 1:1 跟手；过阈值松手过渡结束后 selectEntry(next) 恰一次并标 arrival", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const nextPageBefore = pageEl(container, "c");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 200, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH - 100);
    expect(track.style.transition).toBe("none");
    // 拖动中下一篇文章真实内容已在轨道右侧可见
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("false");
    expect(screen.getByText("content c")).toBeTruthy();

    fireTouch(root, "touchmove", 150, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH - 150);

    // 未松手不切
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    fireTouch(root, "touchend", 150, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(track.style.transition).toContain("260ms");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH * 2);

    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");

    // 松手切换后新当前页 arrivedBySwitch=true，轨道无过渡归位
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    // 目标页 DOM 复用，不重新挂载、不闪白
    expect(pageEl(container, "c")).toBe(nextPageBefore);
    expect(screen.getByTestId("page-b").dataset.pageActive).toBe("false");
    expect(screen.getByTestId("page-b").dataset.arrived).toBe("false");
    // 新 pages = [b, c]（c 是末篇），中心在第二格
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    expect(track.style.transition).toBe("none");
  });

  it("向右拖过阈值松手切到上一篇", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 210, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH + 150);
    fireTouch(root, "touchend", 210, 300, 20);
    expect(translateX(track.style.transform)).toBe(0);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("a");
    expect(screen.getByTestId("page-a").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-a").dataset.arrived).toBe("true");
    expect(pageIds(container)).toEqual(["a", "b"]);
  });

  it("滑到下一篇后再向右滑回：上一篇重新标记 arrival", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenLastCalledWith("c");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    // 当前 pages = [b, c]（c 末篇），向右拖回 b
    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 210, 300, 100);
    fireTouch(root, "touchend", 210, 300, 20);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenLastCalledWith("b");
    expect(screen.getByTestId("page-b").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-b").dataset.arrived).toBe("true");
  });

  it("快速轻扫（位移 < 26% 但速度够）提交；慢速微小位移回弹不切", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    // 快速轻扫：24px / 20ms = 1.2px/ms
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 276, 300, 20);
    fireTouch(root, "touchend", 276, 300, 10);
    expect(track.style.transition).toContain("260ms");
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");

    cleanup();
    mocks.selectEntry.mockClear();

    // 慢速小位移：15px / 100ms，未过阈值，回弹
    const slow = renderPager(["a", "b", "c"], "b");
    const slowRoot = getRoot(slow.container);
    const slowTrack = getTrack(slow.container);
    fireTouch(slowRoot, "touchstart", 300, 300);
    fireTouch(slowRoot, "touchmove", 285, 300, 100);
    fireTouch(slowRoot, "touchend", 285, 300, 40);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(slowTrack.style.transition).toContain("240ms");
    expect(translateX(slowTrack.style.transform)).toBe(-VIEWPORT_WIDTH);
  });

  it("首篇向右 / 末篇向左继续拖：阻尼位移明显小于 raw dx 且有上限，松手回弹不切", () => {
    // 首篇：没有上一篇，向右拖 200px
    const first = renderPager(["a", "b"], "a");
    const firstRoot = getRoot(first.container);
    const firstTrack = getTrack(first.container);
    fireTouch(firstRoot, "touchstart", 50, 300);
    fireTouch(firstRoot, "touchmove", 250, 300, 100);
    const firstOffset = translateX(firstTrack.style.transform);
    expect(firstOffset).toBeCloseTo(200 * 0.45, 5);
    expect(firstOffset).toBeLessThan(200);
    expect(firstOffset).toBeLessThanOrEqual(VIEWPORT_WIDTH * 0.26 + 0.001);
    fireTouch(firstRoot, "touchend", 250, 300, 20);
    expect(translateX(firstTrack.style.transform)).toBe(0);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    cleanup();

    // 末篇：没有下一篇，向左拖 200px
    const last = renderPager(["a", "b"], "b");
    const lastRoot = getRoot(last.container);
    const lastTrack = getTrack(last.container);
    const base = -VIEWPORT_WIDTH;
    fireTouch(lastRoot, "touchstart", 350, 300);
    fireTouch(lastRoot, "touchmove", 150, 300, 100);
    const lastOffset = translateX(lastTrack.style.transform) - base;
    expect(lastOffset).toBeCloseTo(-200 * 0.45, 5);
    expect(Math.abs(lastOffset)).toBeLessThan(200);
    expect(Math.abs(lastOffset)).toBeLessThanOrEqual(VIEWPORT_WIDTH * 0.26 + 0.001);
    fireTouch(lastRoot, "touchend", 150, 300, 20);
    expect(translateX(lastTrack.style.transform)).toBe(base);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    cleanup();

    // 单篇：两个方向都只阻尼、不切
    const only = renderPager(["a"], "a");
    const onlyRoot = getRoot(only.container);
    const onlyTrack = getTrack(only.container);
    fireTouch(onlyRoot, "touchstart", 200, 300);
    fireTouch(onlyRoot, "touchmove", 400, 300, 100);
    expect(translateX(onlyTrack.style.transform)).toBeCloseTo(200 * 0.45, 5);
    fireTouch(onlyRoot, "touchend", 400, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    fireTouch(onlyRoot, "touchstart", 200, 300);
    fireTouch(onlyRoot, "touchmove", 0, 300, 100);
    expect(translateX(onlyTrack.style.transform)).toBeCloseTo(-200 * 0.45, 5);
    fireTouch(onlyRoot, "touchend", 0, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
  });
});

describe("MobileEntryPager · 手势仲裁", () => {
  it("竖向拖动不改变轨道 transform，也不 preventDefault", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 200, 300);
    const event = fireTouch(root, "touchmove", 210, 360, 100);
    expect(event.defaultPrevented).toBe(false);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);

    // 横向确认后才 preventDefault
    fireTouch(root, "touchstart", 200, 300);
    const horizontal = fireTouch(root, "touchmove", 170, 305, 100);
    expect(horizontal.defaultPrevented).toBe(true);
  });

  it("起始在横向可滚动元素内且该方向还有余量时不接管；到头后接管", () => {
    const { container } = renderPager(["a", "b", "c"], "b", (id) =>
      id === "b" ? (
        <div data-testid="hscroll" style={{ overflowX: "auto" }}>
          long code line
        </div>
      ) : null,
    );
    const track = getTrack(container);
    const scroller = screen.getByTestId("hscroll");
    let scrollLeft = 0;
    Object.defineProperty(scroller, "scrollWidth", { value: 900, configurable: true });
    Object.defineProperty(scroller, "clientWidth", { value: 300, configurable: true });
    Object.defineProperty(scroller, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = value;
      },
    });

    // 还能往右滚（手指向左）：让原生横滚
    fireTouch(scroller, "touchstart", 300, 300);
    const ignored = fireTouch(scroller, "touchmove", 200, 300, 100);
    expect(ignored.defaultPrevented).toBe(false);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    fireTouch(scroller, "touchend", 200, 300, 20);

    // 已经滚到最右：同方向继续滑 → pager 接管
    scrollLeft = 600;
    fireTouch(scroller, "touchstart", 300, 300);
    const taken = fireTouch(scroller, "touchmove", 200, 300, 100);
    expect(taken.defaultPrevented).toBe(true);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH - 100);
  });

  it("输入控件、多指、长按、已有选区时不接管", () => {
    const { container } = renderPager(["a", "b", "c"], "b", (id) =>
      id === "b" ? <input data-testid="text-input" /> : null,
    );
    const root = getRoot(container);
    const track = getTrack(container);

    // 输入控件内
    const input = screen.getByTestId("text-input");
    fireTouch(input, "touchstart", 300, 300);
    fireTouch(input, "touchmove", 200, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    fireTouch(input, "touchend", 200, 300, 20);

    // 多指
    const multiStart = touchEvent("touchstart", 300, 300, 2);
    act(() => root.dispatchEvent(multiStart));
    const multiMove = touchEvent("touchmove", 200, 300, 1);
    act(() => root.dispatchEvent(multiMove));
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);

    // 长按 > 450ms 后才移动
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 200, 300, 500);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    fireTouch(root, "touchend", 200, 300, 20);

    // 已有文字选区
    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "selected text",
    } as Selection);
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 200, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    fireTouch(root, "touchend", 200, 300, 20);
    selectionSpy.mockRestore();
  });

  it("拖动松手后吞掉补发的 click，350ms 后恢复", () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    const { container } = renderPager(["a", "b", "c"], "b", (id) =>
      id === "b" ? (
        <button type="button" data-testid="link-btn" onClick={onClick}>
          link
        </button>
      ) : null,
    );
    const root = getRoot(container);
    const btn = screen.getByTestId("link-btn");

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 200, 300, 100);
    fireTouch(root, "touchend", 200, 300, 20);

    act(() => {
      btn.click();
    });
    expect(onClick).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    act(() => {
      btn.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("MobileEntryPager · 动效降级与页边预览接入", () => {
  it("reduceMotion / articlePushDirection=none 时松手提交不过渡，直接 selectEntry", () => {
    mocks.noMotion = true;
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    expect(track.style.transition).toBe("none");
    fireTouch(root, "touchend", 150, 300, 20);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(track.style.transition).toBe("none");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
  });

  it("requestSiblingSwitch：下一篇从底升起 / 当前篇向上退出，过渡结束后 selectEntry 并标 arrival", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const track = getTrack(container);
    const current = pageEl(container, "b");
    const target = pageEl(container, "c");
    expect(mocks.controller).not.toBeNull();

    let handled = false;
    act(() => {
      handled = mocks.controller!.requestSiblingSwitch("next");
    });
    expect(handled).toBe(true);
    expect(target.style.transition).toContain("280ms");
    expect(target.style.transform).toBe("translate3d(0, 0, 0)");
    expect(current.style.transition).toContain("280ms");
    expect(current.style.transform).toBe("translate3d(0, -100%, 0)");
    expect(mocks.selectEntry).not.toHaveBeenCalled();

    fireTransitionEnd(target);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    // 布局 effect 清掉页级内联转场样式
    expect(current.style.transform).toBe("");
    expect(target.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
  });

  it("requestSiblingSwitch：上一篇从顶落下 / 当前篇向下退出", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const current = pageEl(container, "b");
    const target = pageEl(container, "a");
    act(() => {
      expect(mocks.controller!.requestSiblingSwitch("previous")).toBe(true);
    });
    expect(current.style.transform).toBe("translate3d(0, 100%, 0)");
    expect(target.style.transform).toBe("translate3d(0, 0, 0)");
    fireTransitionEnd(target);
    expect(mocks.selectEntry).toHaveBeenCalledWith("a");
    expect(screen.getByTestId("page-a").dataset.arrived).toBe("true");
  });

  it("requestSiblingSwitch：无邻篇返回 false；无动效时直接切", () => {
    renderPager(["a", "b"], "a");
    act(() => {
      expect(mocks.controller!.requestSiblingSwitch("previous")).toBe(false);
    });
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    cleanup();

    mocks.noMotion = true;
    mocks.selectEntry.mockClear();
    const { container } = renderPager(["a", "b"], "a");
    const current = pageEl(container, "a");
    const target = pageEl(container, "b");
    act(() => {
      expect(mocks.controller!.requestSiblingSwitch("next")).toBe(true);
    });
    expect(mocks.selectEntry).toHaveBeenCalledWith("b");
    expect(target.style.transition).toBe("");
    expect(current.style.transition).toBe("");
  });

  it("提交切换时外部 entryId 尚未跟上：旧激活页仍保持 arrival，新页更新后标记 arrival", () => {
    const { container } = renderPager(["a", "b", "c", "d"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    // b → c：正常切换，c 标记 arrival
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    // 模拟实时环境 URL 更新滞后：selectEntry 不立刻改 entryId
    mocks.selectEntry.mockImplementation(() => {});
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenLastCalledWith("d");
    // entryId 仍是 c：不能因为 arrivedId 已指向 d 就把 c 降成 false（否则自动已读 effect 会误标）
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    expect(screen.getByTestId("page-d").dataset.arrived).toBe("false");

    // 外部 entryId 跟上后，d 才成为激活页并标记 arrival
    act(() => {
      setHarnessEntryId?.("d");
    });
    expect(screen.getByTestId("page-d").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-d").dataset.arrived).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("false");
  });

  it("外部 entryId 变化不崩溃且不误标 arrival", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    act(() => {
      setHarnessEntryId?.("c");
    });
    expect(pageIds(container)).toEqual(["b", "c"]);
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("false");
    expect(translateX(getTrack(container).style.transform)).toBe(-VIEWPORT_WIDTH);
  });
});