import { describe, expect, it } from "vitest";
import {
  ENTRIES_LIST_STALE_MS,
  entriesFirstPageSize,
  entriesInfiniteQueryKey,
} from "./entries-query-key";

describe("entriesFirstPageSize —— 首屏小页按视图行高换算", () => {
  it("常规文章卡片流按 148px 行高估算，约一屏多一点", () => {
    // 900 / 148 = 6.08 → 7 + 2 = 9
    expect(
      entriesFirstPageSize("article", {
        articleLayout: "list",
        viewportHeight: 900,
      }),
    ).toBe(9);
  });

  it("紧凑行排布（inoreader / rows）按 42px 行高估算，首屏条数更多", () => {
    // 900 / 42 = 21.4 → 22 + 2 = 24
    expect(
      entriesFirstPageSize("article", {
        articleLayout: "inoreader",
        viewportHeight: 900,
      }),
    ).toBe(24);
    expect(
      entriesFirstPageSize("article", {
        articleLayout: "rows",
        viewportHeight: 900,
      }),
    ).toBe(24);
  });

  it("各内置视图的首屏条数都明显小于整页 50，且至少够铺一屏", () => {
    const cases = [
      ["social", 5],
      ["notification", 14],
      ["recommended", 9],
      ["allview", 9],
      ["picture", 12],
      ["video", 12],
      ["podcast", 11],
    ] as const;
    for (const [contentType, expected] of cases) {
      const size = entriesFirstPageSize(contentType, { viewportHeight: 900 });
      expect(size, contentType).toBe(expected);
      expect(size, contentType).toBeLessThanOrEqual(50);
      expect(size, contentType).toBeGreaterThanOrEqual(5);
    }
  });

  it("视口很矮 / 很高时落在合理区间（不会为 0，也不会把整页拉回来）", () => {
    expect(
      entriesFirstPageSize("article", {
        articleLayout: "list",
        viewportHeight: 120,
      }),
    ).toBe(8);
    expect(
      entriesFirstPageSize("article", {
        articleLayout: "list",
        viewportHeight: 4000,
      }),
    ).toBeLessThanOrEqual(32);
  });

  it("未知视图回退到默认估算", () => {
    expect(entriesFirstPageSize(undefined, { viewportHeight: 900 })).toBe(10);
  });
});

describe("entriesInfiniteQueryKey / staleTime", () => {
  it("queryKey 保持默认 limit=50（与首屏小页无关，预载与正式查询共用）", () => {
    expect(entriesInfiniteQueryKey({ feedId: "f1" })).toEqual([
      "entries",
      { feedId: "f1", limit: 50 },
    ]);
  });

  it("列表 staleTime 从 30s 拉长到 5 分钟，避免切回旧视图就整窗重拉", () => {
    expect(ENTRIES_LIST_STALE_MS).toBe(5 * 60 * 1000);
  });
});
