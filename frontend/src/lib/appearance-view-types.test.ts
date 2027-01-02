import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE_VIEW_TYPES,
  contentTypesFromViewTypes,
  normalizeAppearanceViewOrder,
  normalizeAppearanceViewTypes,
  resolveAppearanceViewOrder,
} from "./appearance-view-types";

describe("appearance-view-types", () => {
  it("默认顺序为推荐、六种内容类型、全部、收藏", () => {
    expect(DEFAULT_APPEARANCE_VIEW_TYPES).toEqual([
      "recommended",
      "article",
      "social",
      "picture",
      "video",
      "podcast",
      "notification",
      "allview",
      "favorites",
    ]);
    expect(normalizeAppearanceViewTypes(undefined)).toEqual(
      DEFAULT_APPEARANCE_VIEW_TYPES,
    );
  });

  it("保留配置的顺序并过滤非法/重复项；用户隐藏收藏/推荐后不会被补回", () => {
    expect(
      normalizeAppearanceViewTypes([
        "favorites",
        "article",
        "favorites",
        "bogus",
        "video",
        "recommended",
      ]),
    ).toEqual(["favorites", "article", "video", "recommended"]);
    expect(normalizeAppearanceViewTypes(["article", "social"])).toEqual([
      "article",
      "social",
    ]);
  });

  it("拆出内容类型时排除收藏、推荐与全部（混排/聚合视图不是订阅类型）", () => {
    expect(
      contentTypesFromViewTypes([
        "favorites",
        "recommended",
        "allview",
        "social",
        "video",
      ]),
    ).toEqual(["social", "video"]);
  });

  it("normalizeAppearanceViewOrder 只保留合法视图并去重，不补默认", () => {
    expect(
      normalizeAppearanceViewOrder([
        "video",
        "bogus",
        "video",
        "recommended",
      ]),
    ).toEqual(["video", "recommended"]);
    expect(normalizeAppearanceViewOrder(undefined)).toEqual([]);
  });

  it("resolveAppearanceViewOrder：可见项子序列一致时保留隐藏项原位", () => {
    const visible = DEFAULT_APPEARANCE_VIEW_TYPES.filter(
      (type) => type !== "podcast",
    );
    expect(resolveAppearanceViewOrder(visible, DEFAULT_APPEARANCE_VIEW_TYPES)).toEqual(
      DEFAULT_APPEARANCE_VIEW_TYPES,
    );
  });

  it("resolveAppearanceViewOrder：可见顺序变化时隐藏项留原槽位，可见项顺次填入空槽，缺失项按默认补", () => {
    const visible = ["video", "recommended", "article"] as const;
    expect(
      resolveAppearanceViewOrder(
        [...visible],
        ["recommended", "article", "podcast", "video", "social"],
      ),
    ).toEqual([
      "video",
      "recommended",
      "podcast",
      "article",
      "social",
      "picture",
      "notification",
      "allview",
      "favorites",
    ]);
    expect(resolveAppearanceViewOrder([...visible], undefined)).toEqual([
      "video",
      "recommended",
      "social",
      "picture",
      "article",
      "podcast",
      "notification",
      "allview",
      "favorites",
    ]);
  });
});
