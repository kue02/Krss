import { describe, expect, it } from "vitest";
import { sanitizeVideoLayoutBag } from "./useUISettings";

/**
 * issue #11：跨设备同步回来的 videoColumns / videoCardMaxWidth 可能是脏值，
 * 这里锁定「列数只认 auto 或 2..6、旧临时键 videoCardSize 迁移后删除、认不得的宽度档位删除回落默认」
 * 的容错行为。
 */
describe("视频布局脏值清洗（issue #11：自动 + 列数直选）", () => {
  it("videoColumns 只留 auto / 2/3/4/5/6，非法值删除（读方回落默认 auto）", () => {
    for (const columns of ["auto", 2, 3, 4, 5, 6]) {
      const bag: Record<string, unknown> = { videoColumns: columns };
      sanitizeVideoLayoutBag(bag);
      expect(bag.videoColumns).toBe(columns);
    }
    for (const bad of [0, 1, 7, -2, 2.5, "4", true, null]) {
      const bag: Record<string, unknown> = { videoColumns: bad };
      sanitizeVideoLayoutBag(bag);
      expect("videoColumns" in bag).toBe(false);
    }
  });

  it("旧临时键 videoCardSize 在没有合法列数时迁移：compact→5 / standard→4 / large→3，并删除该键", () => {
    const cases: Array<[string, number]> = [
      ["compact", 5],
      ["standard", 4],
      ["large", 3],
    ];
    for (const [legacy, expected] of cases) {
      // 走 sanitizeBag 的真实路径：第二个参数带原始 videoCardSize
      const viaArg: Record<string, unknown> = {};
      sanitizeVideoLayoutBag(viaArg, legacy);
      expect(viaArg.videoColumns).toBe(expected);
      expect("videoCardSize" in viaArg).toBe(false);

      // 直接放在 bag 里也能识别（防御性）
      const viaBag: Record<string, unknown> = { videoCardSize: legacy };
      sanitizeVideoLayoutBag(viaBag);
      expect(viaBag.videoColumns).toBe(expected);
      expect("videoCardSize" in viaBag).toBe(false);
    }
  });

  it("有合法 videoColumns 时优先用它，不被 videoCardSize 覆盖；两键都在时也删掉 videoCardSize", () => {
    const bag: Record<string, unknown> = {
      videoColumns: 2,
      videoCardSize: "compact",
    };
    sanitizeVideoLayoutBag(bag, "compact");
    expect(bag.videoColumns).toBe(2);
    expect("videoCardSize" in bag).toBe(false);
  });

  it("videoColumns 非法时回退迁移 videoCardSize", () => {
    const bag: Record<string, unknown> = { videoColumns: 9 };
    sanitizeVideoLayoutBag(bag, "large");
    expect(bag.videoColumns).toBe(3);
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

  it("合法列数与其它类型键并存时不动其它键", () => {
    const bag: Record<string, unknown> = {
      videoColumns: 3,
      videoCardMaxWidth: 1440,
      entryFontSize: 16,
    };
    sanitizeVideoLayoutBag(bag);
    expect(bag.videoColumns).toBe(3);
    // 非字符串的宽度值不动（sanitizeBag 已按类型闸门挡在外面）
    expect(bag.videoCardMaxWidth).toBe(1440);
    expect(bag.entryFontSize).toBe(16);
  });
});
