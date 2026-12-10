import { describe, expect, it } from "vitest";
import {
  legacyVideoColumnsToCardSize,
  normalizeVideoCardSize,
  videoGridMaxWidthClass,
  videoGridSizeClass,
} from "./video-grid-layout";

describe("video-grid-layout（issue #11）", () => {
  it("normalizeVideoCardSize 只认三档，非法值回落中档", () => {
    expect(normalizeVideoCardSize("compact")).toBe("compact");
    expect(normalizeVideoCardSize("standard")).toBe("standard");
    expect(normalizeVideoCardSize("large")).toBe("large");
    expect(normalizeVideoCardSize("small")).toBe("standard");
    expect(normalizeVideoCardSize(3)).toBe("standard");
    expect(normalizeVideoCardSize(undefined)).toBe("standard");
  });

  it("legacyVideoColumnsToCardSize 把老列数迁成接近的卡片大小", () => {
    expect(legacyVideoColumnsToCardSize(2)).toBe("large");
    expect(legacyVideoColumnsToCardSize(3)).toBe("large");
    expect(legacyVideoColumnsToCardSize(4)).toBe("standard");
    expect(legacyVideoColumnsToCardSize(5)).toBe("compact");
    expect(legacyVideoColumnsToCardSize(6)).toBe("compact");
    expect(legacyVideoColumnsToCardSize("4")).toBe("standard");
  });

  it("videoGridSizeClass 输出字面量自动列数模板（Tailwind 能扫描到）且非法值不返回 undefined", () => {
    expect(videoGridSizeClass("compact")).toContain(
      "lg:grid-cols-[repeat(4,minmax(0,320px))]",
    );
    expect(videoGridSizeClass("compact")).toContain(
      "xl:grid-cols-[repeat(5,minmax(0,320px))]",
    );
    expect(videoGridSizeClass("standard")).toContain(
      "lg:grid-cols-[repeat(3,minmax(0,380px))]",
    );
    expect(videoGridSizeClass("standard")).toContain(
      "xl:grid-cols-[repeat(4,minmax(0,380px))]",
    );
    expect(videoGridSizeClass("large")).toContain(
      "lg:grid-cols-[repeat(3,minmax(0,460px))]",
    );
    // 非法档位走归一化，绝不返回 undefined（否则 className 会出现 "undefined"）
    expect(
      videoGridSizeClass("huge" as unknown as Parameters<typeof videoGridSizeClass>[0]),
    ).toBe(videoGridSizeClass("standard"));
  });

  it("videoGridMaxWidthClass 把档位映射成容器 max-width，none 为空串（铺满）", () => {
    expect(videoGridMaxWidthClass("none")).toBe("");
    expect(videoGridMaxWidthClass("w1200")).toBe("max-w-[1200px]");
    expect(videoGridMaxWidthClass("w1440")).toBe("max-w-[1440px]");
    expect(videoGridMaxWidthClass("w1680")).toBe("max-w-[1680px]");
  });
});
