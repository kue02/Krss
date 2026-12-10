import { describe, expect, it } from "vitest";
import {
  normalizeVideoColumns,
  videoGridColumnsClass,
  videoGridMaxWidthClass,
} from "./video-grid-layout";

describe("video-grid-layout（issue #11：自动 + 列数直选）", () => {
  it("normalizeVideoColumns 只认 auto / 2/3/4/5/6，非法值回落默认 auto", () => {
    for (const columns of ["auto", 2, 3, 4, 5, 6] as const) {
      expect(normalizeVideoColumns(columns)).toBe(columns);
    }
    for (const bad of [1, 7, 0, -2, 2.5, "abc", null, undefined, true]) {
      expect(normalizeVideoColumns(bad)).toBe("auto");
    }
  });

  it("auto 输出原版响应式断点（sm 2 / lg 3 / xl 4），不套 360px 上限", () => {
    const cls = videoGridColumnsClass("auto");
    expect(cls).toContain("sm:grid-cols-2");
    expect(cls).toContain("lg:grid-cols-3");
    expect(cls).toContain("xl:grid-cols-4");
    expect(cls).not.toContain("360px");
  });

  it("固定列数输出字面量列模板（单卡 360px 封顶 + 居中），Tailwind 能扫描到", () => {
    for (const columns of [2, 3, 4, 5, 6] as const) {
      const cls = videoGridColumnsClass(columns);
      expect(cls).toContain(`sm:grid-cols-[repeat(2,minmax(0,360px))]`);
      expect(cls).toContain(`lg:grid-cols-[repeat(${columns},minmax(0,360px))]`);
      expect(cls).toContain("lg:justify-center");
    }
  });

  it("videoGridColumnsClass 对非法列数走归一化，绝不返回 undefined（回落默认 auto）", () => {
    const fallback = videoGridColumnsClass("auto");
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
