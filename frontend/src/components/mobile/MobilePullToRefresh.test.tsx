import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobilePullToRefresh } from "./MobilePullToRefresh";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

type TouchType = "touchstart" | "touchmove" | "touchend" | "touchcancel";

function touch(type: TouchType, x: number, y: number): TouchEvent {
  const touches =
    type === "touchend" || type === "touchcancel"
      ? []
      : ([{ clientX: x, clientY: y, identifier: 1 }] as unknown as Touch[]);
  return new TouchEvent(type, {
    bubbles: true,
    cancelable: true,
    touches,
  });
}

/** 把事件发到 body：window 是冒泡终点，target 是真实元素（与真机一致） */
function fire(type: TouchType, x: number, y: number): boolean {
  return fireEvent(document.body, touch(type, x, y));
}

function setScrollY(value: number) {
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => value,
  });
}

function progress() {
  return screen.getByTestId("pull-refresh-progress");
}

function progressVisible() {
  return progress().classList.contains("opacity-100");
}

function progressFill() {
  return progress().querySelector("[data-slot='progress-bar-fill']") as HTMLElement;
}

function makeWrapper(attribute: string, value: string): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.setAttribute(attribute, value);
  const inner = document.createElement("span");
  inner.textContent = "浮层内容";
  wrapper.append(inner);
  document.body.append(wrapper);
  return wrapper;
}

describe("MobilePullToRefresh", () => {
  let onRefresh: () => Promise<void>;

  beforeEach(() => {
    setScrollY(0);
    onRefresh = vi.fn(async () => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderComponent(isRefreshing = false) {
    render(
      <MobilePullToRefresh
        enabled
        isRefreshing={isRefreshing}
        onRefresh={onRefresh}
      />,
    );
  }

  it("横滑（dx > dy）不显示进度条，也不 preventDefault", async () => {
    renderComponent();
    expect(progressVisible()).toBe(false);

    fire("touchstart", 100, 100);
    // 第一次 move 就是横向占优：判定为横向
    const horizontal = touch("touchmove", 160, 105);
    expect(fireEvent(document.body, horizontal)).toBe(true);
    expect(horizontal.defaultPrevented).toBe(false);
    expect(progressVisible()).toBe(false);

    // 之后即使同一次手势里纵向位移变大，也应保持忽略
    const later = touch("touchmove", 165, 230);
    expect(fireEvent(document.body, later)).toBe(true);
    expect(later.defaultPrevented).toBe(false);
    expect(progressVisible()).toBe(false);

    fire("touchend", 165, 230);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(progressVisible()).toBe(false);
  });

  it("从 [data-swipe-row] 起手纵向下拉仍然触发（不再整层排除）", async () => {
    renderComponent();
    const row = makeWrapper("data-swipe-row", "");
    const inner = row.firstElementChild as HTMLElement;

    try {
      fireEvent(inner, touch("touchstart", 100, 100));
      const move = touch("touchmove", 100, 240);
      expect(fireEvent(inner, move)).toBe(false);
      expect(move.defaultPrevented).toBe(true);
      expect(progressVisible()).toBe(true);

      fireEvent(inner, touch("touchend", 100, 240));
      await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    } finally {
      row.remove();
    }
  });

  it("从 [data-swipe-row] 起手横滑不 preventDefault、不显示进度", async () => {
    renderComponent();
    const row = makeWrapper("data-swipe-row", "");
    const inner = row.firstElementChild as HTMLElement;

    try {
      fireEvent(inner, touch("touchstart", 100, 100));
      const move = touch("touchmove", 160, 105);
      expect(fireEvent(inner, move)).toBe(true);
      expect(move.defaultPrevented).toBe(false);
      expect(progressVisible()).toBe(false);

      fireEvent(inner, touch("touchend", 160, 105));
      expect(onRefresh).not.toHaveBeenCalled();
    } finally {
      row.remove();
    }
  });

  it.each([
    ["data-overlay", ""],
    ["data-slot", "sheet-content"],
    ["data-slot", "sheet"],
  ])("浮层 [%s=%s] 内起手不接管、不 preventDefault、不刷新", async (attr, value) => {
    renderComponent();
    const overlay = makeWrapper(attr, value);
    const inner = overlay.firstElementChild as HTMLElement;

    try {
      fireEvent(inner, touch("touchstart", 100, 100));
      const move = touch("touchmove", 100, 240);
      expect(fireEvent(inner, move)).toBe(true);
      expect(move.defaultPrevented).toBe(false);
      expect(progressVisible()).toBe(false);

      fireEvent(inner, touch("touchend", 100, 240));
      expect(onRefresh).not.toHaveBeenCalled();
    } finally {
      overlay.remove();
    }
  });

  it("先纵后横：未过阈值时改判横向，停止 preventDefault 并复位", async () => {
    renderComponent();

    fire("touchstart", 100, 100);
    // 先纵移 30px：进入下拉并 preventDefault
    const vertical = touch("touchmove", 100, 130);
    expect(fireEvent(document.body, vertical)).toBe(false);
    expect(vertical.defaultPrevented).toBe(true);
    expect(progressVisible()).toBe(true);

    // 再大幅横移（dx=120），纵向仍只有 30px：应改判横向、复位且不阻断
    const horizontal = touch("touchmove", 220, 130);
    expect(fireEvent(document.body, horizontal)).toBe(true);
    expect(horizontal.defaultPrevented).toBe(false);
    expect(progressVisible()).toBe(false);

    fire("touchend", 220, 130);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("先纵后横（已过阈值）仍改判横向，停止 preventDefault 并允许横向滚动", async () => {
    renderComponent();

    fire("touchstart", 100, 100);
    // 先纵移 140px：已超过 64 阈值
    const vertical = touch("touchmove", 100, 240);
    expect(fireEvent(document.body, vertical)).toBe(false);
    expect(vertical.defaultPrevented).toBe(true);
    expect(progressVisible()).toBe(true);

    // 再大幅横移（dx=220 > dy=140 * 1.2）：任何阶段都改判横向
    const horizontal = touch("touchmove", 320, 240);
    expect(fireEvent(document.body, horizontal)).toBe(true);
    expect(horizontal.defaultPrevented).toBe(false);
    expect(progressVisible()).toBe(false);

    fire("touchend", 320, 240);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("父级更换 onRefresh 身份不打断进行中的下拉", async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const { rerender } = render(
      <MobilePullToRefresh enabled isRefreshing={false} onRefresh={first} />,
    );

    fire("touchstart", 100, 100);
    fire("touchmove", 100, 240);
    expect(progressVisible()).toBe(true);

    // 父级重渲染换了回调：cleanup 不应清掉进行中的 pull
    rerender(
      <MobilePullToRefresh enabled isRefreshing={false} onRefresh={second} />,
    );
    expect(progressVisible()).toBe(true);

    fire("touchend", 100, 240);
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).not.toHaveBeenCalled();
  });

  it("纵向下拉超过阈值后松手触发 onRefresh", async () => {
    renderComponent();

    fire("touchstart", 100, 100);
    // dy = 140 -> pow(140, 0.86) ≈ 70，已超过 64 的阈值
    const move = touch("touchmove", 100, 240);
    expect(fireEvent(document.body, move)).toBe(false);
    expect(move.defaultPrevented).toBe(true);
    expect(progressVisible()).toBe(true);

    fire("touchend", 100, 240);
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));

    // 刷新结束后复位，进度条隐藏
    await waitFor(() => expect(progressVisible()).toBe(false));
  });

  it("拉动未超过阈值：回弹、不刷新", async () => {
    renderComponent();

    fire("touchstart", 100, 100);
    // dy = 40 -> pow(40, 0.86) ≈ 24，未到 64
    fire("touchmove", 100, 140);
    expect(progressVisible()).toBe(true);

    fire("touchend", 100, 140);
    expect(onRefresh).not.toHaveBeenCalled();
    await waitFor(() => expect(progressVisible()).toBe(false));
  });

  it("touchcancel 只复位，即使已拉过阈值也不刷新", async () => {
    renderComponent();

    fire("touchstart", 100, 100);
    fire("touchmove", 100, 240);
    expect(progressVisible()).toBe(true);

    fire("touchcancel", 100, 240);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(progressVisible()).toBe(false);
  });

  it("scrollY > 0 时不触发下拉", async () => {
    setScrollY(120);
    renderComponent();

    fire("touchstart", 100, 100);
    const move = touch("touchmove", 100, 240);
    expect(fireEvent(document.body, move)).toBe(true);
    expect(move.defaultPrevented).toBe(false);

    fire("touchend", 100, 240);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("isRefreshing 为 true 时不再接管新手势", async () => {
    renderComponent(true);

    fire("touchstart", 100, 100);
    const move = touch("touchmove", 100, 240);
    expect(fireEvent(document.body, move)).toBe(true);
    expect(move.defaultPrevented).toBe(false);

    fire("touchend", 100, 240);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("刷新中再次下拉：进度条保持停靠位置与进度、不重复触发，结束后隐藏", async () => {
    const onRefreshSpy = vi.fn(async () => {});
    const { rerender } = render(
      <MobilePullToRefresh
        enabled
        isRefreshing
        onRefresh={onRefreshSpy}
        progressTotal={100}
        progressCompleted={50}
      />,
    );

    // 刷新中：进度条可见、仍停靠在列表头下方（fixed + 顶部内联定位），单实例。
    expect(progressVisible()).toBe(true);
    expect(progress().classList.contains("fixed")).toBe(true);
    expect(progress().style.top).toBe(
      "calc(2.75rem + env(safe-area-inset-top))",
    );
    expect(screen.queryAllByTestId("pull-refresh-progress")).toHaveLength(1);
    expect(progressFill().style.width).toBe("50%");

    // 刷新进行中再次向下拖拽 / 下拉。
    fire("touchstart", 100, 120);
    const move = touch("touchmove", 100, 200);
    expect(fireEvent(document.body, move)).toBe(true);
    expect(move.defaultPrevented).toBe(false);
    fire("touchmove", 100, 280);
    fire("touchend", 100, 280);

    // 不重复触发刷新、不出现第二条进度条。
    expect(onRefreshSpy).not.toHaveBeenCalled();
    expect(screen.queryAllByTestId("pull-refresh-progress")).toHaveLength(1);
    // 进度不被下拉手势覆盖、也不回退。
    expect(progressVisible()).toBe(true);
    expect(progressFill().style.width).toBe("50%");

    // 刷新结束：进度条隐藏。
    rerender(
      <MobilePullToRefresh
        enabled
        isRefreshing={false}
        onRefresh={onRefreshSpy}
        progressTotal={0}
        progressCompleted={0}
      />,
    );
    await waitFor(() => expect(progressVisible()).toBe(false));
  });

  it("刷新进度随已完成数推进，不会回退到中间值", () => {
    const { rerender } = render(
      <MobilePullToRefresh
        enabled
        isRefreshing
        onRefresh={onRefresh}
        progressTotal={100}
        progressCompleted={25}
      />,
    );
    expect(progressFill().style.width).toBe("25%");

    rerender(
      <MobilePullToRefresh
        enabled
        isRefreshing
        onRefresh={onRefresh}
        progressTotal={100}
        progressCompleted={75}
      />,
    );
    expect(progressFill().style.width).toBe("75%");
  });

  it("手势进行中进入刷新态：在途手势不再触发第二轮刷新、不留下拉残留", () => {
    const onRefreshSpy = vi.fn(async () => {});
    const { rerender } = render(
      <MobilePullToRefresh
        enabled
        isRefreshing={false}
        onRefresh={onRefreshSpy}
        progressTotal={100}
        progressCompleted={50}
      />,
    );

    // 先起手纵向下拉，随后本轮刷新进入活动态。
    fire("touchstart", 100, 100);
    fire("touchmove", 100, 200);
    rerender(
      <MobilePullToRefresh
        enabled
        isRefreshing
        onRefresh={onRefreshSpy}
        progressTotal={100}
        progressCompleted={50}
      />,
    );
    fire("touchmove", 100, 280);
    fire("touchend", 100, 280);

    // 在途手势被忽略：不二次触发刷新，进度仍按刷新态 50% 展示，不残留下拉进度。
    expect(onRefreshSpy).not.toHaveBeenCalled();
    expect(progressVisible()).toBe(true);
    expect(progressFill().style.width).toBe("50%");
  });
});
