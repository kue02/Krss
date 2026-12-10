import { describe, expect, it } from "vitest";
import {
  normalizeVideoColumns,
  videoGridColumnClass,
  videoGridMaxWidthClass,
} from "./video-grid-layout";

describe("video-grid-layout（issue #11）", () => {
  it("normalizeVideoColumns 把越界 / 非整数 / 非有限值夹进 2–6", () => {
    expect(normalizeVideoColumns(1)).toBe(2);
    expect(normalizeVideoColumns(9)).toBe(6);
    expect(normalizeVideoColumns(4.6)).toBe(5);
    expect(normalizeVideoColumns(3)).toBe(3);
    expect(normalizeVideoColumns(Number.NaN)).toBe(4);
    expect(normalizeVideoColumns(Number.POSITIVE_INFINITY)).toBe(4);
  });

  it("videoGridColumnClass 输出字面量列数类名（Tailwind 能扫描到）且越界不返回 undefined", () => {
    expect(videoGridColumnClass(2)).toBe("lg:grid-cols-2");
    // 4 = 旧版默认观感，保留 lg:3 → xl:4 过渡
    expect(videoGridColumnClass(4)).toBe("lg:grid-cols-3 xl:grid-cols-4");
    expect(videoGridColumnClass(6)).toBe("lg:grid-cols-6");
    // 越界走归一化，绝不返回 undefined（否则 className 会出现 "undefined"）
    expect(videoGridColumnClass(99)).toBe("lg:grid-cols-6");
    expect(videoGridColumnClass(0)).toBe("lg:grid-cols-2");
  });

  it("videoGridMaxWidthClass 把档位映射成容器 max-width，none 为空串（铺满）", () => {
    expect(videoGridMaxWidthClass("none")).toBe("");
    expect(videoGridMaxWidthClass("w1200")).toBe("max-w-[1200px]");
    expect(videoGridMaxWidthClass("w1440")).toBe("max-w-[1440px]");
    expect(videoGridMaxWidthClass("w1680")).toBe("max-w-[1680px]");
  });
});
