import { describe, expect, it } from "vitest";
import { isPodcastCompleted } from "./podcast-player-store";

describe("isPodcastCompleted", () => {
  it("未开始时不算听完", () => {
    expect(isPodcastCompleted(0, 1800)).toBe(false);
    expect(isPodcastCompleted(0, 0)).toBe(false);
  });

  it("距结尾不足 5 秒或超过 98% 算听完", () => {
    expect(isPodcastCompleted(1796, 1800)).toBe(true);
    expect(isPodcastCompleted(1765, 1800)).toBe(true);
    expect(isPodcastCompleted(1760, 1800)).toBe(false);
  });

  it("时长非法时不算听完", () => {
    expect(isPodcastCompleted(10, Number.NaN)).toBe(false);
    expect(isPodcastCompleted(10, -1)).toBe(false);
  });
});
