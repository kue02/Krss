import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE_VIEW_TYPES,
  contentTypesFromViewTypes,
  normalizeAppearanceViewTypes,
} from "./appearance-view-types";

describe("appearance-view-types", () => {
  it("默认包含六种内容类型与收藏", () => {
    expect(DEFAULT_APPEARANCE_VIEW_TYPES).toContain("favorites");
    expect(normalizeAppearanceViewTypes(undefined)).toEqual(
      DEFAULT_APPEARANCE_VIEW_TYPES,
    );
  });

  it("保留配置的顺序并过滤非法/重复项；用户隐藏收藏后不会被补回", () => {
    expect(
      normalizeAppearanceViewTypes([
        "favorites",
        "article",
        "favorites",
        "bogus",
        "video",
      ]),
    ).toEqual(["favorites", "article", "video"]);
    expect(normalizeAppearanceViewTypes(["article", "social"])).toEqual([
      "article",
      "social",
    ]);
  });

  it("拆出内容类型时排除收藏", () => {
    expect(
      contentTypesFromViewTypes(["favorites", "social", "video"]),
    ).toEqual(["social", "video"]);
  });
});
