import { describe, expect, it } from "vitest";
import { sanitizeVideoLayoutBag } from "./useUISettings";

/**
 * issue #11：跨设备同步回来的 videoColumns / videoCardMaxWidth 可能是脏值，
 * 这里锁定「列数夹进 2–6、认不得的宽度档位删除回落默认」的容错行为。
 */
describe("视频布局脏值清洗（issue #11）", () => {
  it("videoColumns 越界 / 非整数被夹进 2–6，NaN 回落默认 4", () => {
    const cases: Array<[number, number]> = [
      [99, 6],
      [1, 2],
      [4.6, 5],
      [3, 3],
      [Number.NaN, 4],
    ];
    for (const [input, expected] of cases) {
      const bag: Record<string, unknown> = { videoColumns: input };
      sanitizeVideoLayoutBag(bag);
      expect(bag.videoColumns).toBe(expected);
    }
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
      videoColumns: "4",
      videoCardMaxWidth: 1440,
      entryFontSize: 16,
    };
    sanitizeVideoLayoutBag(bag);
    expect(bag.videoColumns).toBe("4");
    expect(bag.videoCardMaxWidth).toBe(1440);
    expect(bag.entryFontSize).toBe(16);
  });
});
