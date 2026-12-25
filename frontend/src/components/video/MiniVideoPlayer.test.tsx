import { beforeEach, describe, expect, it, vi } from "vitest";
import { forwardRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MiniVideoPlayer } from "./MiniVideoPlayer";
import { useVideoPlayerStore, type VideoSession } from "@/stores/video-player-store";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  createObjectURL: vi.fn(() => "blob:mock-mpd"),
  revokeObjectURL: vi.fn(),
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/all", mocks.navigate],
  useSearch: () => "",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/stores/podcast-player-store", () => ({
  usePodcastPlayerStore: () => null,
}));

// DASH 组件打桩：转发 ref 到原生 <video>，避免把 dash.js 拖进单测。
vi.mock("@videojs/react/media/dash-video", () => ({
  DashVideo: forwardRef(function DashVideoStub(props, ref) {
    const setRef = (node: HTMLVideoElement | null) => {
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: HTMLVideoElement | null }).current = node;
    };
    return <video ref={setRef} data-testid="mini-dash-video" {...props} />;
  }),
}));

function seedFloatingSession(
  overrides: Partial<VideoSession> = {},
) {
  useVideoPlayerStore.getState().close();
  useVideoPlayerStore.getState().attachDetail(makeSession(overrides), "video");
  useVideoPlayerStore.getState().markManual();
  useVideoPlayerStore.getState().reportPlay();
  useVideoPlayerStore.getState().reportTimeUpdate(20, 120);
  useVideoPlayerStore.getState().detachDetail();
}

function makeSession(overrides: Partial<VideoSession> = {}): VideoSession {
  return {
    entryId: "e1",
    feedId: "f1",
    title: "视频标题",
    feedTitle: "频道名",
    kind: "direct",
    src: "/api/video/e1",
    resumeAt: 20,
    ...overrides,
  };
}

describe("MiniVideoPlayer", () => {
  beforeEach(() => {
    mocks.navigate.mockClear();
    mocks.createObjectURL.mockClear();
    mocks.revokeObjectURL.mockClear();
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
    // jsdom 不实现 blob URL 工厂，补最小桩
    URL.createObjectURL = mocks.createObjectURL;
    URL.revokeObjectURL = mocks.revokeObjectURL;
  });

  it("未升起小窗时不渲染任何内容", () => {
    useVideoPlayerStore.getState().close();
    render(<MiniVideoPlayer />);
    expect(screen.queryByTestId("mini-video-player")).toBeNull();
  });

  it("小窗升起后渲染画面、标题与控制按钮，点标题按钮返回详情", () => {
    seedFloatingSession();
    render(<MiniVideoPlayer />);

    const mini = screen.getByTestId("mini-video-player");
    expect(mini).toBeTruthy();
    expect(screen.getByText("视频标题")).toBeTruthy();
    expect(screen.getByText("频道名")).toBeTruthy();

    // 标题行按钮 → 跳到该视频详情
    const titleButton = screen
      .getByText("视频标题")
      .closest("button") as HTMLElement;
    expect(titleButton).toBeTruthy();
    fireEvent.click(titleButton);
    expect(mocks.navigate).toHaveBeenCalledWith("/all/e1?type=video");
  });

  it("画面区点击也返回详情", () => {
    seedFloatingSession();
    render(<MiniVideoPlayer />);
    const surface = screen
      .getAllByLabelText("video.mini_open_detail")
      .find((el) => el.getAttribute("role") === "button" && !el.textContent?.includes("视频标题"));
    expect(surface).toBeTruthy();
    fireEvent.click(surface!);
    expect(mocks.navigate).toHaveBeenCalledWith("/all/e1?type=video");
  });

  it("拖动 / 点击进度条不触发跳详情", () => {
    seedFloatingSession();
    render(<MiniVideoPlayer />);

    const range = screen.getByLabelText("video.mini_progress");
    fireEvent.pointerDown(range);
    fireEvent.click(range);
    fireEvent.change(range, { target: { value: 30 } });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("点关闭按钮停止播放并清空会话，小窗卸载", () => {
    seedFloatingSession();
    const { unmount } = render(<MiniVideoPlayer />);

    expect(screen.getByTestId("mini-video-player")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("video.mini_close"));

    expect(useVideoPlayerStore.getState().session).toBeNull();
    expect(screen.queryByTestId("mini-video-player")).toBeNull();
    unmount();
  });

  it("播放 / 暂停按钮触发媒体元素切换", () => {
    seedFloatingSession();
    render(<MiniVideoPlayer />);

    // jsdom 里媒体元素默认 paused=true：首次点击走播放分支。
    const toggle = screen.getByLabelText("video.mini_pause");
    fireEvent.click(toggle);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it("DASH 会话用桩 DashVideo 渲染并按 MPD 重建 blob URL，卸载时 revoke", async () => {
    seedFloatingSession({
      kind: "bili-dash",
      src: undefined,
      mpd: '<MPD><BaseURL>https://cdn.example.com/</BaseURL></MPD>',
    });
    const { unmount } = render(<MiniVideoPlayer />);

    await waitFor(() =>
      expect(screen.getByTestId("mini-dash-video")).toBeTruthy(),
    );
    expect(mocks.createObjectURL).toHaveBeenCalled();
    unmount();
    expect(mocks.revokeObjectURL).toHaveBeenCalled();
  });

  it("接管小窗时继承详情播放器的静音态与音量", async () => {
    seedFloatingSession();
    useVideoPlayerStore.getState().reportVolume(true, 0.3);
    render(<MiniVideoPlayer />);

    const video = screen
      .getByTestId("mini-video-player")
      .querySelector("video") as HTMLVideoElement;
    await waitFor(() => expect(video.muted).toBe(true));
    expect(video.volume).toBeCloseTo(0.3);
  });

  it("小窗自身 volumechange 把静音态 / 音量回写 store", () => {
    seedFloatingSession();
    render(<MiniVideoPlayer />);

    const video = screen
      .getByTestId("mini-video-player")
      .querySelector("video") as HTMLVideoElement;
    Object.defineProperty(video, "volume", { configurable: true, get: () => 0.5 });
    Object.defineProperty(video, "muted", { configurable: true, get: () => false });
    fireEvent(video, new Event("volumechange"));

    const state = useVideoPlayerStore.getState();
    expect(state.muted).toBe(false);
    expect(state.volume).toBeCloseTo(0.5);
  });
});
