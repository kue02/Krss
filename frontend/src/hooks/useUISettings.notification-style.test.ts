import { describe, expect, it } from "vitest";
import { defaultUISettings, sanitizeBag } from "./useUISettings";

describe("通知样式与排布脏值清洗（notificationCardStyle / notificationLayout）", () => {
  it("合法值原样保留", () => {
    for (const value of ["classic", "modern"]) {
      expect(sanitizeBag({ notificationCardStyle: value }).notificationCardStyle).toBe(value);
    }
    for (const value of ["timeline", "cards"]) {
      expect(sanitizeBag({ notificationLayout: value }).notificationLayout).toBe(value);
    }
  });

  it("非法值被丢弃并回落默认", () => {
    for (const bad of ["MODERN", "new", "", 1, true, null, {}]) {
      const bag = sanitizeBag({ notificationCardStyle: bad, notificationLayout: bad });
      expect("notificationCardStyle" in bag).toBe(false);
      expect("notificationLayout" in bag).toBe(false);
    }
    expect(defaultUISettings.notificationCardStyle).toBe("classic");
    expect(defaultUISettings.notificationLayout).toBe("timeline");
  });
});
