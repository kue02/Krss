import { describe, expect, it } from "vitest";
import { sanitizeVideoLayoutBag } from "./useUISettings";
import { legacyVideoColumnsToCardSize } from "@/lib/video-grid-layout";

/**
 * issue #11：跨设备同步回来的 videoCardSize / videoCardMaxWidth 可能是脏值，
 * 这里锁定「卡片大小只认三档、认不得的宽度档位删除回落默认」的容错行为。
 */
describe("视频布局脏值清洗（issue #11）", () => {
  it("videoCardSize 只留 compact/standard/large，非法值删除（读方回落中档）", () => {
    for (const preset of ["compact", "standard", "large"]) {
      const bag: Record<string, unknown> = { videoCardSize: preset };
      sanitizeVideoLayoutBag(bag);
      expect(bag.videoCardSize).toBe(preset);
    }
    for (const bad of ["small", "medium", "", "4", 4]) {
      const bag: Record<string, unknown> = { videoCardSize: bad };
      sanitizeVideoLayoutBag(bag);
      expect("videoCardSize" in bag).toBe(false);
    }
  });

  it("老 videoColumns 迁成接近的卡片大小，新值存在时以新值为准", () => {
    const cases: Array<[number, string]> = [
      [2, "large"],
      [3, "large"],
      [4, "standard"],
      [5, "compact"],
      [6, "compact"],
    ];
    for (const [columns, expected] of cases) {
      expect(legacyVideoColumnsToCardSize(columns)).toBe(expected);
      const bag: Record<string, unknown> = {};
      sanitizeVideoLayoutBag(bag, columns);
      expect(bag.videoCardSize).toBe(expected);
    }

    const winner: Record<string, unknown> = { videoCardSize: "compact" };
    sanitizeVideoLayoutBag(winner, 3);
    expect(winner.videoCardSize).toBe("compact");

    // 跨设备同步的脏字符串档位不该压掉老 videoColumns 的迁移。
    const dirtyWinner: Record<string, unknown> = { videoCardSize: "x-large" };
    sanitizeVideoLayoutBag(dirtyWinner, 5);
    expect(dirtyWinner.videoCardSize).toBe("compact");
  });

  it("videoCardMaxWidth 只留认得的档位，非法值删除（读方回落 none）", () => {
    for (const preset of ["none", "w1200", "w1440", "w1680"]) {
      const bag: Record<string, unknown> = { videoCardMaxWidth: preset };
      sanitizeVideoLayoutBag(bag);
      expect(bag.videoCardMaxWidth).toBe(preset);
    }
    for (const bad of ["huge", "w999", "", "1200"]) {
      const bag: Record<string, unknown> = { videoCardMaxWidth: bad };
      sanitizeVideoLayoutBag(bag);
      expect("videoCardMaxWidth" in bag).toBe(false);
    }
  });

  it("非数值 / 非字符串类型不动其它键", () => {
    const bag: Record<string, unknown> = {
      videoCardSize: 3,
      videoCardMaxWidth: 1440,
      entryFontSize: 16,
    };
    sanitizeVideoLayoutBag(bag);
    expect("videoCardSize" in bag).toBe(false);
    expect(bag.videoCardMaxWidth).toBe(1440);
    expect(bag.entryFontSize).toBe(16);
  });
});
