import { describe, expect, it } from "vitest";
import {
  getMobileGestureZone,
  getMobileGestureZoneAt,
  measureMobileGestureViewport,
  MOBILE_BACK_ZONE_RATIO,
  MOBILE_SWITCH_ZONE_RATIO,
} from "./mobile-gesture-zones";

describe("mobile-gesture-zones", () => {
  it("左 1/3 为返回区、右 2/3 为切篇区（390 宽分界 130）", () => {
    expect(MOBILE_BACK_ZONE_RATIO).toBeCloseTo(1 / 3);
    expect(MOBILE_SWITCH_ZONE_RATIO).toBeCloseTo(2 / 3);
    expect(getMobileGestureZone(0, 390)).toBe("back");
    expect(getMobileGestureZone(129.99, 390)).toBe("back");
    expect(getMobileGestureZone(130, 390)).toBe("switch");
    expect(getMobileGestureZone(389, 390)).toBe("switch");
  });

  it("非正宽度保守归入切篇区", () => {
    expect(getMobileGestureZone(10, 0)).toBe("switch");
    expect(getMobileGestureZone(10, -1)).toBe("switch");
    expect(getMobileGestureZone(Number.NaN, 390)).toBe("switch");
  });

  it("clientX 会先减去容器左边界再判定", () => {
    const viewport = { left: 40, width: 390 };
    expect(getMobileGestureZoneAt(40, viewport)).toBe("back");
    expect(getMobileGestureZoneAt(169.99, viewport)).toBe("back");
    expect(getMobileGestureZoneAt(170, viewport)).toBe("switch");
    expect(getMobileGestureZoneAt(420, viewport)).toBe("switch");
  });

  it("measureMobileGestureViewport 读取 rect.left + clientWidth，缺省回退到 rect 宽与窗口宽", () => {
    const element = {
      clientWidth: 390,
      getBoundingClientRect: () => ({ left: 12, width: 380 }) as DOMRect,
    } as unknown as HTMLElement;
    expect(measureMobileGestureViewport(element)).toEqual({
      left: 12,
      width: 390,
    });

    const rectOnly = {
      clientWidth: 0,
      getBoundingClientRect: () => ({ left: 0, width: 360 }) as DOMRect,
    } as unknown as HTMLElement;
    expect(measureMobileGestureViewport(rectOnly)).toEqual({
      left: 0,
      width: 360,
    });

    expect(measureMobileGestureViewport(null)).toEqual({
      left: 0,
      width: window.innerWidth || 375,
    });
  });
});