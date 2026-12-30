import { describe, expect, it } from "vitest";
import { defaultUISettings } from "./useUISettings";

describe("订阅图标角标显示范围默认值", () => {
  it("未设置过时默认 both：侧栏与条目各视图都渲染", () => {
    expect(defaultUISettings.feedIconBadgeScope).toBe("both");
  });
});
