import { beforeEach, describe, expect, it } from "vitest";
import type { EntryQualityItem } from "@/types/settings";
import { useQualityStore } from "./quality-store";

function item(quality: number, updatedAt: string): EntryQualityItem {
  return {
    title: "",
    quality,
    category: "评测",
    isAd: false,
    adProb: 0,
    isClickbait: false,
    clickbaitProb: 0,
    confidence: 0.9,
    model: "jev-latest",
    providerName: "typesafe",
    updatedAt,
  };
}

describe("quality-store updatedAt ordering", () => {
  beforeEach(() => {
    useQualityStore.setState({ labels: {} });
  });

  it("丢弃乱序返回的更旧标签，避免覆盖重新评分后的新结果", () => {
    const store = useQualityStore.getState();
    store.setLabels({ "1": item(78, "2027-01-02T13:31:00Z") });
    store.setLabels({ "1": item(61, "2027-01-02T13:30:00Z") });
    expect(useQualityStore.getState().labels["1"]?.quality).toBe(78);

    // 手动纠错/重评响应是权威值，强制覆盖。
    store.setLabel("1", item(51, "2027-01-02T13:32:00Z"));
    expect(useQualityStore.getState().labels["1"]?.quality).toBe(51);
    store.setLabels({ "1": item(70, "2027-01-02T13:31:30Z") });
    expect(useQualityStore.getState().labels["1"]?.quality).toBe(51);
  });
});
