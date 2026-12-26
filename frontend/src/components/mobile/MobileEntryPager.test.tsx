import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "@/types/api";
import type { MobileEntryPagerController } from "./mobile-entry-pager-context";

const mocks = vi.hoisted(() => ({
  selectEntry: vi.fn(),
  onBack: vi.fn(),
  getEntry: vi.fn(),
  noMotion: false,
  controller: null as MobileEntryPagerController | null,
  feeds: [] as { id: string; title: string }[],
}));

vi.mock("@/api", () => ({
  getEntry: mocks.getEntry,
}));

vi.mock("@/hooks/useSelection", () => ({
  useSelection: () => ({ selectEntry: mocks.selectEntry }),
}));

vi.mock("@/hooks/useFeeds", () => ({
  useFeeds: () => ({ data: mocks.feeds }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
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
import { MobileEntryEdgePeek } from "./MobileEntryEdgePeek";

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
  active = true,
}: {
  client: QueryClient;
  initialId: string;
  pageExtra?: (id: string) => ReactNode;
  active?: boolean;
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
        active={active}
        onBack={mocks.onBack}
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

function EdgePeekHost({ id }: { id: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={rootRef} data-testid={`peek-root-${id}`}>
      <div ref={setScrollNode} data-testid={`peek-scroller-${id}`} />
      <MobileEntryEdgePeek
        entryId={id}
        scrollNode={scrollNode}
        rootRef={rootRef}
      />
    </div>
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

/** 记录一次同步样式变更里的全部 transform 值（含起点与终点），用于断言转场几何。 */
function captureTransforms(el: HTMLElement): () => string[] {
  const values: string[] = [];
  const pushTransform = (style: string | null | undefined) => {
    const match = /(?:^|;)\s*transform:\s*([^;]+)/.exec(style ?? "");
    values.push(match?.[1]?.trim() ?? "");
  };
  const observer = new MutationObserver(() => {});
  observer.observe(el, {
    attributes: true,
    attributeFilter: ["style"],
    attributeOldValue: true,
  });
  const initial = el.getAttribute("style");
  return () => {
    const records = observer.takeRecords();
    pushTransform(initial);
    for (const record of records) pushTransform(record.oldValue);
    pushTransform(el.getAttribute("style"));
    observer.disconnect();
    return values;
  };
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
  mocks.feeds = [];
  mocks.selectEntry.mockReset();
  mocks.onBack.mockReset();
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

  it("向右拖过阈值松手切到上一篇（右 4/5 区仍切篇，不移动 root、不返回）", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 160, 300);
    fireTouch(root, "touchmove", 310, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH + 150);
    expect(root.style.transform).toBe("");
    fireTouch(root, "touchend", 310, 300, 20);
    expect(translateX(track.style.transform)).toBe(0);
    expect(root.style.transform).toBe("");
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("a");
    expect(mocks.onBack).not.toHaveBeenCalled();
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

    // 当前 pages = [b, c]（c 末篇），向右拖回 b（右 4/5 切篇区起手）
    fireTouch(root, "touchstart", 160, 300);
    fireTouch(root, "touchmove", 310, 300, 100);
    fireTouch(root, "touchend", 310, 300, 20);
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
    fireTouch(firstRoot, "touchstart", 160, 300);
    fireTouch(firstRoot, "touchmove", 360, 300, 100);
    const firstOffset = translateX(firstTrack.style.transform);
    expect(firstOffset).toBeCloseTo(200 * 0.45, 5);
    expect(firstOffset).toBeLessThan(200);
    expect(firstOffset).toBeLessThanOrEqual(VIEWPORT_WIDTH * 0.26 + 0.001);
    fireTouch(firstRoot, "touchend", 360, 300, 20);
    expect(translateX(firstTrack.style.transform)).toBe(0);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(mocks.onBack).not.toHaveBeenCalled();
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

describe("MobileEntryPager · 左右手势分区（左 1/5 返回 / 右 4/5 切篇）", () => {
  it("旧左区新切篇区（x=100 > 78）向右滑切上一篇且不调 onBack", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 100, 300);
    fireTouch(root, "touchmove", 250, 300, 100);
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH + 150);
    expect(root.style.transform).toBe("");
    fireTouch(root, "touchend", 250, 300, 500);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(track.style.transition).toContain("260ms");
    expect(translateX(track.style.transform)).toBe(0);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("a");
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(root.style.transform).toBe("");
    expect(screen.getByTestId("page-a").dataset.pageActive).toBe("true");
  });

  it("左区向右拖过距离阈值：只移动 root 阻尼跟手、track 保持原位；松手先复位 root 再调 onBack，不调 selectEntry", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;
    let rootTransformAtBack = "unset";
    let rootTransitionAtBack = "unset";
    let trackTransformAtBack = "unset";
    mocks.onBack.mockImplementation(() => {
      rootTransformAtBack = root.style.transform;
      rootTransitionAtBack = root.style.transition;
      trackTransformAtBack = track.style.transform;
    });

    // 左区起点 60（< 78），慢速拖 150px：root 阻尼位移 150 * 0.45 = 67.5
    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 210, 300, 100);
    expect(translateX(root.style.transform)).toBeCloseTo(150 * 0.45, 5);
    expect(root.style.transition).toBe("none");
    // 轨道保持当前篇原位，不露上一篇邻页
    expect(translateX(track.style.transform)).toBe(base);
    expect(track.style.transition).toBe("none");
    expect(mocks.onBack).not.toHaveBeenCalled();

    fireTouch(root, "touchend", 210, 300, 500);
    expect(mocks.onBack).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    // 调 onBack 的瞬间 root 已复位到基准位且无过渡，轨道仍在原位
    expect(translateX(rootTransformAtBack)).toBe(0);
    expect(rootTransitionAtBack).toBe("none");
    expect(translateX(trackTransformAtBack)).toBe(base);
    expect(translateX(root.style.transform)).toBe(0);
    expect(translateX(track.style.transform)).toBe(base);
  });

  it("左区 root 阻尼封顶 0.26 屏宽；未过阈值 240ms 回弹并清理 root 内联样式", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;

    // 拖 300px：root 阻尼封顶 390 * 0.26 = 101.4，轨道不动
    fireTouch(root, "touchstart", 40, 300);
    fireTouch(root, "touchmove", 340, 300, 100);
    expect(translateX(root.style.transform)).toBeCloseTo(
      VIEWPORT_WIDTH * 0.26,
      5,
    );
    expect(translateX(track.style.transform)).toBe(base);
    // 300px 已过距离阈值，松手提交返回并复位 root
    fireTouch(root, "touchend", 340, 300, 500);
    expect(mocks.onBack).toHaveBeenCalledTimes(1);
    expect(translateX(root.style.transform)).toBe(0);
    expect(translateX(track.style.transform)).toBe(base);
    cleanup();

    // 慢速小位移 100px：root 阻尼 45px，未过 26% 屏宽距离阈值（101.4px），240ms 回弹后清理内联样式
    mocks.onBack.mockReset();
    const small = renderPager(["a", "b", "c"], "b");
    const smallRoot = getRoot(small.container);
    const smallTrack = getTrack(small.container);
    fireTouch(smallRoot, "touchstart", 60, 300);
    fireTouch(smallRoot, "touchmove", 160, 300, 100);
    expect(translateX(smallRoot.style.transform)).toBeCloseTo(45, 5);
    expect(translateX(smallTrack.style.transform)).toBe(base);
    fireTouch(smallRoot, "touchend", 160, 300, 500);
    expect(smallRoot.style.transition).toContain("240ms");
    expect(translateX(smallRoot.style.transform)).toBe(0);
    expect(translateX(smallTrack.style.transform)).toBe(base);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    fireTransitionEnd(smallRoot);
    expect(smallRoot.style.transition).toBe("");
    expect(smallRoot.style.transform).toBe("");
  });

  it("左区短快滑（36px / 20ms，未过 26% 屏宽）不返回，240ms 回弹并清理 root 内联样式", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;

    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 96, 300, 20);
    expect(translateX(root.style.transform)).toBeCloseTo(36 * 0.45, 5);
    expect(translateX(track.style.transform)).toBe(base);
    fireTouch(root, "touchend", 96, 300, 10);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(root.style.transition).toContain("240ms");
    expect(translateX(root.style.transform)).toBe(0);
    expect(translateX(track.style.transform)).toBe(base);
    fireTransitionEnd(root);
    expect(root.style.transition).toBe("");
    expect(root.style.transform).toBe("");
  });

  it("左区向左滑忽略、不切下一篇；左区轻点不影响点击", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;

    // 左区向左拖 60px：不 preventDefault、root/track 均不动、无回调
    fireTouch(root, "touchstart", 60, 300);
    const leftMove = fireTouch(root, "touchmove", 0, 300, 100);
    expect(leftMove.defaultPrevented).toBe(false);
    expect(root.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(base);
    fireTouch(root, "touchend", 0, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(root.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(base);

    // 左区轻点：不触发返回、不改轨道，且不拦截后续 click
    const clickListener = vi.fn();
    root.addEventListener("click", clickListener);
    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchend", 60, 300, 10);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => {
      root.dispatchEvent(click);
    });
    expect(clickListener).toHaveBeenCalledTimes(1);
    expect(click.defaultPrevented).toBe(false);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(root.style.transform).toBe("");
    root.removeEventListener("click", clickListener);
  });

  it("左区竖向滚动忽略：不 preventDefault、root/track 不动、不触发返回或切篇", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;

    fireTouch(root, "touchstart", 60, 300);
    const move = fireTouch(root, "touchmove", 66, 380, 100);
    expect(move.defaultPrevented).toBe(false);
    expect(root.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(base);
    fireTouch(root, "touchend", 66, 380, 20);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(root.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(base);
  });

  it("左区拖动中 touchcancel 取消手势：root 240ms 回弹并清理内联样式，不返回", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    const base = -VIEWPORT_WIDTH;

    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 160, 300, 100);
    expect(translateX(root.style.transform)).toBeCloseTo(45, 5);
    expect(translateX(track.style.transform)).toBe(base);

    fireTouch(root, "touchcancel", 160, 300, 20);
    expect(root.style.transition).toContain("240ms");
    expect(translateX(root.style.transform)).toBe(0);
    expect(mocks.onBack).not.toHaveBeenCalled();
    expect(mocks.selectEntry).not.toHaveBeenCalled();

    fireTransitionEnd(root);
    expect(root.style.transition).toBe("");
    expect(root.style.transform).toBe("");
    expect(translateX(track.style.transform)).toBe(base);
  });

  it("左区拖动中列表重排（layout effect）与卸载清理都会复位 root", () => {
    const client = makeClient(["b", "c"]);
    const utils = render(
      <PagerHarness client={client} initialId="b" />,
    );
    const root = getRoot(utils.container);
    const track = getTrack(utils.container);

    fireTouch(root, "touchstart", 60, 300);
    fireTouch(root, "touchmove", 160, 300, 100);
    expect(translateX(root.style.transform)).toBeCloseTo(45, 5);

    // 邻篇重排触发 layout effect：root 内联位移被复位，轨道按新页序对齐
    act(() => {
      client.setQueryData(LIST_KEY, {
        pages: [{ entries: ["a", "b", "c"].map(makeEntry) }],
      });
    });
    expect(root.style.transform).toBe("");
    expect(root.style.transition).toBe("");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);

    // 继续右拖后卸载：清理副作用直接复位 root
    fireTouch(root, "touchmove", 180, 300, 100);
    expect(translateX(root.style.transform)).toBeCloseTo(120 * 0.45, 5);
    utils.unmount();
    expect(root.style.transform).toBe("");
    expect(root.style.transition).toBe("");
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

  it("requestSiblingSwitch：下一篇从底升起 / 当前篇向上退出，过渡前后几何正确，结束后 selectEntry 并标 arrival", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const track = getTrack(container);
    const current = pageEl(container, "b");
    const target = pageEl(container, "c");
    expect(mocks.controller).not.toBeNull();
    const currentTransforms = captureTransforms(current);
    const targetTransforms = captureTransforms(target);

    let handled = false;
    act(() => {
      handled = mocks.controller!.requestSiblingSwitch("next");
    });
    expect(handled).toBe(true);
    const targetStyles = targetTransforms();
    const currentStyles = currentTransforms();
    // 起点：目标页横向对齐中心（centerDelta = -width）并从底部 100% 进入
    expect(targetStyles).toContain(
      `translate3d(${-VIEWPORT_WIDTH}px, 100%, 0)`,
    );
    // 终点：目标页保持横向居中，只沿 Y 推入到 0（不能横移到邻位斜着滑出屏幕）
    expect(targetStyles).toContain(
      `translate3d(${-VIEWPORT_WIDTH}px, 0, 0)`,
    );
    expect(currentStyles).toContain("translate3d(0, 0, 0)");
    expect(currentStyles).toContain("translate3d(0, -100%, 0)");
    expect(target.style.transition).toContain("280ms");
    expect(target.style.transform).toBe(
      `translate3d(${-VIEWPORT_WIDTH}px, 0, 0)`,
    );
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
    expect(current.style.transition).toBe("");
    expect(target.style.transition).toBe("");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
  });

  it("requestSiblingSwitch：上一篇从顶落下 / 当前篇向下退出（起点终点 transform 对称）", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const current = pageEl(container, "b");
    const target = pageEl(container, "a");
    const currentTransforms = captureTransforms(current);
    const targetTransforms = captureTransforms(target);
    act(() => {
      expect(mocks.controller!.requestSiblingSwitch("previous")).toBe(true);
    });
    // 上一篇在左侧一格：centerDelta = +width；起点从顶 -100% 落下，终点保持 +width 横向居中
    const targetStyles = targetTransforms();
    const currentStyles = currentTransforms();
    expect(targetStyles).toContain(
      `translate3d(${VIEWPORT_WIDTH}px, -100%, 0)`,
    );
    expect(targetStyles).toContain(
      `translate3d(${VIEWPORT_WIDTH}px, 0, 0)`,
    );
    expect(currentStyles).toContain("translate3d(0, 0, 0)");
    expect(currentStyles).toContain("translate3d(0, 100%, 0)");
    expect(current.style.transform).toBe("translate3d(0, 100%, 0)");
    expect(target.style.transform).toBe(
      `translate3d(${VIEWPORT_WIDTH}px, 0, 0)`,
    );
    fireTransitionEnd(target);
    expect(mocks.selectEntry).toHaveBeenCalledWith("a");
    expect(screen.getByTestId("page-a").dataset.arrived).toBe("true");
    expect(current.style.transform).toBe("");
    expect(target.style.transform).toBe("");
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

describe("MobileEntryPager · 审查返修回归", () => {
  it("B1：active=false（详情关闭离场）不清空 arrival，detailActive 同步为 false", () => {
    const { container, client, rerender } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    expect(mocks.controller!.detailActive).toBe(true);

    rerender(<PagerHarness client={client} initialId="b" active={false} />);
    expect(mocks.controller!.detailActive).toBe(false);
    // 离场动画期间旧页仍激活且保持滑入标记，不能退化成初始打开触发自动已读
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    rerender(<PagerHarness client={client} initialId="b" active />);
    expect(mocks.controller!.detailActive).toBe(true);
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
  });

  it("N1：提交后邻篇列表先重排、entryId 后到，目标页仍保留 arrival", () => {
    const { container, client } = renderPager(["a", "b", "c", "d"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    // b → c 正常切换
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    // c → d：模拟 URL / entryId 更新滞后
    mocks.selectEntry.mockImplementation(() => {});
    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenLastCalledWith("d");
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    // 提交后、entryId 跟上之前，邻篇列表重排（pageSignature 变化）：不得裁掉已提交目标 d
    act(() => {
      client.setQueryData(LIST_KEY, {
        pages: [{ entries: ["b", "c", "d", "e"].map(makeEntry) }],
      });
    });
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");

    act(() => {
      setHarnessEntryId?.("d");
    });
    expect(screen.getByTestId("page-d").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-d").dataset.arrived).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("false");
  });

  it("N2：水平提交动画在途时邻篇列表重排不取消已提交的 selectEntry", () => {
    const { container, client } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(translateX(track.style.transform)).toBe(-2 * VIEWPORT_WIDTH);

    // 动画在途：列表去掉 a，b 的邻篇签名变化
    act(() => {
      client.setQueryData(LIST_KEY, {
        pages: [{ entries: ["b", "c", "d"].map(makeEntry) }],
      });
    });
    // 不归位、不取消：保留目标位与过渡
    expect(translateX(track.style.transform)).toBe(-2 * VIEWPORT_WIDTH);
    expect(track.style.transition).toContain("260ms");

    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
  });

  it("N2：页边预览上下转场在途时邻篇列表重排不取消已提交的 selectEntry", () => {
    const { container, client } = renderPager(["a", "b", "c"], "b");
    const target = pageEl(container, "c");

    act(() => {
      expect(mocks.controller!.requestSiblingSwitch("next")).toBe(true);
    });
    expect(target.style.transform).toBe(
      `translate3d(${-VIEWPORT_WIDTH}px, 0, 0)`,
    );

    act(() => {
      client.setQueryData(LIST_KEY, {
        pages: [{ entries: ["b", "c", "d"].map(makeEntry) }],
      });
    });
    // 动画在途不归位、不清内联样式，仍可跑到 finish
    expect(target.style.transform).toBe(
      `translate3d(${-VIEWPORT_WIDTH}px, 0, 0)`,
    );

    fireTransitionEnd(target);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
  });

  it("N3/N8②：提交动画期间轨道禁用交互，新触摸被锁定不开启手势", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 150, 300, 100);
    fireTouch(root, "touchend", 150, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    expect(track.className).toContain("pointer-events-none");
    expect(track.dataset.switching).toBe("true");
    const lockedOffset = translateX(track.style.transform);

    // 转场期间再起手拖动应被忽略
    fireTouch(root, "touchstart", 300, 300, 50);
    fireTouch(root, "touchmove", 80, 300, 50);
    expect(translateX(track.style.transform)).toBe(lockedOffset);
    fireTouch(root, "touchend", 80, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();

    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(track.className).not.toContain("pointer-events-none");
    expect(track.dataset.switching).toBe("false");
  });

  it("N6：拖动中途出现弹层 / 菜单（popover / dialog）时取消本次拖动并回弹", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);

    fireTouch(root, "touchstart", 300, 300);
    fireTouch(root, "touchmove", 180, 300, 100);
    expect(translateX(track.style.transform)).toBe(
      -VIEWPORT_WIDTH - 120,
    );

    const overlay = document.createElement("div");
    overlay.dataset.slot = "popover";
    document.body.appendChild(overlay);
    try {
      fireTouch(root, "touchmove", 140, 300, 50);
      // 取消拖动 → 回弹到中心页基准位
      expect(track.style.transition).toContain("240ms");
      expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
      fireTouch(root, "touchend", 140, 300, 20);
      expect(mocks.selectEntry).not.toHaveBeenCalled();
    } finally {
      overlay.remove();
    }
  });

  it("N8①：水平提交 transitionend 不到达时兜底定时器仍完成 selectEntry", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const root = getRoot(container);
    const track = getTrack(container);
    vi.useFakeTimers();
    try {
      fireTouch(root, "touchstart", 300, 300);
      fireTouch(root, "touchmove", 150, 300, 100);
      fireTouch(root, "touchend", 150, 300, 20);
      expect(mocks.selectEntry).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(260 + 120);
      });
      expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
      expect(mocks.selectEntry).toHaveBeenCalledWith("c");
      expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
      expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
      expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    } finally {
      vi.useRealTimers();
    }
  });

  it("N8①：页边预览上下转场 transitionend 不到达时兜底定时器仍完成 selectEntry", () => {
    renderPager(["a", "b", "c"], "b");
    vi.useFakeTimers();
    try {
      act(() => {
        expect(mocks.controller!.requestSiblingSwitch("next")).toBe(true);
      });
      expect(mocks.selectEntry).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(280 + 120);
      });
      expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
      expect(mocks.selectEntry).toHaveBeenCalledWith("c");
      expect(screen.getByTestId("page-c").dataset.pageActive).toBe("true");
      expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("N8③：requestSiblingSwitch 动画在途二次调用不会重复切换", () => {
    const { container } = renderPager(["a", "b", "c"], "b");
    const target = pageEl(container, "c");
    let first = false;
    let second = false;
    act(() => {
      first = mocks.controller!.requestSiblingSwitch("next");
      second = mocks.controller!.requestSiblingSwitch("previous");
    });
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(mocks.selectEntry).not.toHaveBeenCalled();

    fireTransitionEnd(target);
    expect(mocks.selectEntry).toHaveBeenCalledTimes(1);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
  });

  it("N8④：页边预览与 pager 同根挂载时方向互斥（竖向归预览、横向归 pager）", () => {
    mocks.feeds = [{ id: "feed-1", title: "Feed" }];
    const { container } = renderPager(["a", "b", "c"], "b", (id) =>
      id === "b" ? <EdgePeekHost id="b" /> : null,
    );
    const track = getTrack(container);
    const peekRoot = screen.getByTestId("peek-root-b");
    const previousPanel = peekRoot.querySelector<HTMLElement>(
      '[data-entry-peek-panel="previous"]',
    )!;

    // 顶部竖向继续下滑（右 4/5 区起手）：pager 不接管（轨道不动），由 EdgePeek 露出上一篇预览
    fireTouch(peekRoot, "touchstart", 200, 300);
    fireTouch(peekRoot, "touchmove", 200, 330, 100);
    expect(previousPanel.style.getPropertyValue("--peek-offset")).toBe("30px");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH);
    fireTouch(peekRoot, "touchend", 200, 330, 30);
    expect(previousPanel.style.getPropertyValue("--peek-offset")).toBe("0px");
    expect(mocks.selectEntry).not.toHaveBeenCalled();

    // 横向拖动：EdgePeek 不抢，pager 跟手并在松手后提交到下一篇
    fireTouch(peekRoot, "touchstart", 300, 300);
    fireTouch(peekRoot, "touchmove", 180, 300, 100);
    expect(previousPanel.style.getPropertyValue("--peek-offset")).toBe("0px");
    expect(translateX(track.style.transform)).toBe(-VIEWPORT_WIDTH - 120);
    fireTouch(peekRoot, "touchend", 180, 300, 20);
    expect(mocks.selectEntry).not.toHaveBeenCalled();
    fireTransitionEnd(track);
    expect(mocks.selectEntry).toHaveBeenCalledWith("c");
    expect(screen.getByTestId("page-c").dataset.arrived).toBe("true");
  });
});