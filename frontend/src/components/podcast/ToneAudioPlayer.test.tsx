import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToneAudioPlayer } from "./ToneAudioPlayer";
import { buildPodcastPeaks } from "./podcast-peaks";

describe("buildPodcastPeaks", () => {
  it("同一集生成稳定且合法的 32 段振幅", () => {
    const a = buildPodcastPeaks("episode-1");
    const b = buildPodcastPeaks("episode-1");
    expect(a).toHaveLength(32);
    expect(a).toEqual(b);
    expect(a.every((v) => v >= 0.16 && v <= 1)).toBe(true);
  });

  it("不同集波形有区分", () => {
    expect(buildPodcastPeaks("episode-1")).not.toEqual(
      buildPodcastPeaks("episode-2"),
    );
  });
});

describe("ToneAudioPlayer（受控波形播放器）", () => {
  it("键盘：←→ 5 秒、Shift 10 秒、Home/End、空格切换播放", () => {
    const onSeek = vi.fn();
    const onTogglePlay = vi.fn();
    render(
      <ToneAudioPlayer
        playing={false}
        currentTime={30}
        duration={120}
        progressLabel="音频进度"
        onSeek={onSeek}
        onTogglePlay={onTogglePlay}
      />,
    );
    const slider = screen.getByRole("slider", { name: "音频进度" });

    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onSeek).toHaveBeenLastCalledWith(35);
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(onSeek).toHaveBeenLastCalledWith(20);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onSeek).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(slider, { key: "End" });
    expect(onSeek).toHaveBeenLastCalledWith(120);
    fireEvent.keyDown(slider, { key: " " });
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it("seekDisabled 只锁波形，播放按钮仍可点", () => {
    const onSeek = vi.fn();
    const onTogglePlay = vi.fn();
    render(
      <ToneAudioPlayer
        playing={false}
        currentTime={0}
        duration={120}
        seekDisabled
        playLabel="播放本期节目"
        progressLabel="音频进度"
        onSeek={onSeek}
        onTogglePlay={onTogglePlay}
      />,
    );
    const slider = screen.getByRole("slider", { name: "音频进度" });
    expect(slider.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onSeek).not.toHaveBeenCalled();

    const play = screen.getByRole("button", { name: "播放本期节目" });
    expect((play as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(play);
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });
});
