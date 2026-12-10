import { describe, expect, it } from "vitest";
import {
  normalizeVideoColumns,
  videoGridColumnsClass,
  videoGridMaxWidthClass,
} from "./video-grid-layout";

describe("video-grid-layout（issue #11 第三次改版：列数直选）", () => {
  it("normalizeVideoColumns 只认 2/3/4/5/6，非法值回落默认 4", () => {
    for (const columns of [2, 3, 4, 5, 6] as const) {
      expect(normalizeVideoColumns(columns)).toBe(columns);
    }
    for (const bad of [1, 7, 0, -2, 2.5, "4", null, undefined, true]) {
      expect(normalizeVideoColumns(bad)).toBe(4);
    }
  });

  it("videoGridColumnsClass 输出字面量列模板（单卡 360px 封顶 + 居中），Tailwind 能扫描到", () => {
    for (const columns of [2, 3, 4, 5, 6] as const) {
      const cls = videoGridColumnsClass(columns);
      expect(cls).toContain(`lg:grid-cols-[repeat(${columns},minmax(0,360px))]`);
      expect(cls).toContain("lg:justify-center");
    }
  });

  it("videoGridColumnsClass 对非法列数走归一化，绝不返回 undefined（回落默认 4 列）", () => {
    const fallback = videoGridColumnsClass(4);
    expect(
      videoGridColumnsClass("huge" as unknown as Parameters<typeof videoGridColumnsClass>[0]),
    ).toBe(fallback);
    expect(
      videoGridColumnsClass(99 as unknown as Parameters<typeof videoGridColumnsClass>[0]),
    ).toBe(fallback);
  });

  it("videoGridMaxWidthClass 把档位映射成容器 max-width，none 为空串（铺满）", () => {
    expect(videoGridMaxWidthClass("none")).toBe("");
    expect(videoGridMaxWidthClass("w1200")).toBe("max-w-[1200px]");
    expect(videoGridMaxWidthClass("w1440")).toBe("max-w-[1440px]");
    expect(videoGridMaxWidthClass("w1680")).toBe("max-w-[1680px]");
  });
});
