import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { act, render, cleanup } from "@testing-library/react";
import { useEmbeddedVideoHost } from "./use-embedded-video-host";
import {
  useVideoPlayerStore,
  type VideoSourceKind,
} from "@/stores/video-player-store";
import type { EntryVideoHost } from "@/components/ui/entry-video-context";
import type { Entry } from "@/types/api";

vi.mock("@/api", () => ({
  updateEntryReadStatus: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/hooks/useEntries", () => ({
  patchEntriesReadStatus: vi.fn(),
}));
vi.mock("@/components/entry-list/deferred-removal", () => ({
  deferUnreadRemovals: vi.fn(),
  patchDeferredEntry: vi.fn(),
}));
vi.mock("@/hooks/useEntryFeedback", () => ({
  markReadCompleteOnce: vi.fn(),
}));
vi.mock("@/hooks/useUISettings", () => ({
  getUISettings: () => ({}),
}));

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-host-1",
    feedId: "f1",
    title: "一条内嵌视频",
    url: "https://example.com/v.mp4",
    read: false,
    starred: false,
    muted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeHost(overrides: Partial<EntryVideoHost> = {}): EntryVideoHost {
  return {
    entry: makeEntry(),
    feed: null,
    ...overrides,
  };
}

/** 假 IntersectionObserver：可手动触发「进入 / 离开视口」回调。 */
function stubIntersectionObserver() {
  const callbacks: IntersectionObserverCallback[] = [];
  const observed: Element[] = [];

  class FakeIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      callbacks.push(callback);
    }
    observe(target: Element) {
      observed.push(target);
    }
    unobserve() {}
    disconnect() {}
  }

  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

  return {
    trigger(isIntersecting: boolean) {
      const entries = observed.map(
        (target) =>
          ({ target, isIntersecting }) as unknown as IntersectionObserverEntry,
      );
      for (const callback of callbacks) {
        callback(entries, {} as IntersectionObserver);
      }
    },
  };
}

function Harness({
  host,
  kind = "direct",
  src = "/api/proxy/v.mp4",
}: {
  host: EntryVideoHost | null;
  kind?: VideoSourceKind;
  src?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEmbeddedVideoHost({ host, kind, src, containerRef });
  return (
    <div ref={containerRef}>
      <video src={src} />
    </div>
  );
}

describe("useEmbeddedVideoHost 内嵌视频小窗接入", () => {
  beforeEach(() => {
    useVideoPlayerStore.getState().close();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("无宿主上下文时不登记会话", () => {
    stubIntersectionObserver();
    render(<Harness host={null} />);
    expect(useVideoPlayerStore.getState().session).toBeNull();
  });

  it("宿主挂载时登记内嵌会话并按当前路由补返回地址", () => {
    stubIntersectionObserver();
    render(<Harness host={makeHost()} />);
    const state = useVideoPlayerStore.getState();
    expect(state.session?.entryId).toBe("e-host-1");
    expect(state.detailOpen).toBe(false);
    expect(state.floating).toBe(false);
    expect(state.session?.returnHref).toContain("/all/e-host-1");
  });

  it("未手动点播 / 未在播：滚出视口不升起小窗，会话保留", () => {
    const io = stubIntersectionObserver();
    render(<Harness host={makeHost()} />);

    // 自动续播上报在播，但没有 markManual
    useVideoPlayerStore.getState().reportPlay();
    act(() => io.trigger(false));

    const state = useVideoPlayerStore.getState();
    expect(state.floating).toBe(false);
    expect(state.session?.entryId).toBe("e-host-1");
  });

  it("手动点播且在播：滚出视口升起小窗并记录进度", () => {
    const io = stubIntersectionObserver();
    render(<Harness host={makeHost()} />);

    useVideoPlayerStore.getState().markManual();
    useVideoPlayerStore.getState().reportPlay();
    useVideoPlayerStore.getState().reportTimeUpdate(18.4, 120);
    act(() => io.trigger(false));

    const state = useVideoPlayerStore.getState();
    expect(state.floating).toBe(true);
    expect(state.session?.entryId).toBe("e-host-1");
    expect(state.session?.resumeAt).toBeCloseTo(18.4);
  });

  it("iframe 源即使手动在播：滚出视口也不接管", () => {
    const io = stubIntersectionObserver();
    render(<Harness host={makeHost()} kind="iframe" />);
    useVideoPlayerStore.getState().markManual();
    useVideoPlayerStore.getState().reportPlay();
    act(() => io.trigger(false));

    expect(useVideoPlayerStore.getState().floating).toBe(false);
  });

  it("小窗接管本条目时暂停内嵌播放器，避免双声", () => {
    const io = stubIntersectionObserver();
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause");
    render(<Harness host={makeHost()} />);

    useVideoPlayerStore.getState().markManual();
    useVideoPlayerStore.getState().reportPlay();
    act(() => io.trigger(false));

    expect(useVideoPlayerStore.getState().floating).toBe(true);
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("卸载符合口径的在播会话：升起小窗；卸载未手动点播的会话：清空", () => {
    stubIntersectionObserver();
    const { unmount } = render(<Harness host={makeHost()} />);
    useVideoPlayerStore.getState().markManual();
    useVideoPlayerStore.getState().reportPlay();
    useVideoPlayerStore.getState().reportTimeUpdate(10, 120);

    act(() => unmount());
    let state = useVideoPlayerStore.getState();
    expect(state.floating).toBe(true);

    // 未手动点播：卸载清空
    useVideoPlayerStore.getState().close();
    const second = render(<Harness host={makeHost()} />);
    useVideoPlayerStore.getState().reportPlay();
    act(() => second.unmount());
    state = useVideoPlayerStore.getState();
    expect(state.floating).toBe(false);
    expect(state.session).toBeNull();
  });
});
