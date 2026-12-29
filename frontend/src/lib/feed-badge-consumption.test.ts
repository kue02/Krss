import { afterEach, describe, expect, it } from "vitest";
import {
  consumeFeedBadges,
  getFeedBadgeConsumedSnapshot,
  resetFeedBadgeConsumedForTest,
} from "./feed-badge-consumption";

afterEach(() => {
  resetFeedBadgeConsumedForTest({});
  window.localStorage.clear();
});

describe("feed-badge-consumption", () => {
  it("按 feedId + badgeKey 记录消费 token；重复消费同一 token 不触发变更", () => {
    expect(consumeFeedBadges(undefined, [{ key: "sync:miniflux", token: "t1" }])).toBe(false);
    expect(consumeFeedBadges("5", [])).toBe(false);
    expect(consumeFeedBadges("5", [{ key: "sync:miniflux", token: "t1" }])).toBe(true);
    expect(getFeedBadgeConsumedSnapshot()).toEqual({ "5": { "sync:miniflux": "t1" } });
    expect(consumeFeedBadges("5", [{ key: "sync:miniflux", token: "t1" }])).toBe(false);
    expect(consumeFeedBadges("5", [{ key: "sync:miniflux", token: "t2" }])).toBe(true);
    expect(getFeedBadgeConsumedSnapshot()).toEqual({ "5": { "sync:miniflux": "t2" } });
    // 不同 feed 独立
    expect(consumeFeedBadges("6", [{ key: "sync:miniflux", token: "t1" }])).toBe(true);
    expect(getFeedBadgeConsumedSnapshot()).toEqual({
      "5": { "sync:miniflux": "t2" },
      "6": { "sync:miniflux": "t1" },
    });
  });
});
