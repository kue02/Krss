import { beforeEach, describe, expect, it } from "vitest";
import {
  MINI_VIDEO_SIZE_STORAGE_KEY,
  isMiniVideoSize,
  readMiniVideoSize,
  stepMiniVideoSize,
  writeMiniVideoSize,
} from "./mini-video-size";

describe("视频小窗尺寸档位", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("默认 md；读取到合法值返回对应档位；非法值 / 存储异常回退 md", () => {
    expect(readMiniVideoSize()).toBe("md");
    window.localStorage.setItem(MINI_VIDEO_SIZE_STORAGE_KEY, "lg");
    expect(readMiniVideoSize()).toBe("lg");
    window.localStorage.setItem(MINI_VIDEO_SIZE_STORAGE_KEY, "huge");
    expect(readMiniVideoSize()).toBe("md");
    expect(isMiniVideoSize("sm")).toBe(true);
    expect(isMiniVideoSize("xl")).toBe(false);
    expect(isMiniVideoSize(null)).toBe(false);
  });

  it("写入后可读回，覆盖旧值", () => {
    writeMiniVideoSize("sm");
    expect(readMiniVideoSize()).toBe("sm");
    writeMiniVideoSize("lg");
    expect(window.localStorage.getItem(MINI_VIDEO_SIZE_STORAGE_KEY)).toBe("lg");
  });

  it("步进：sm → md → lg，端点夹紧不变", () => {
    expect(stepMiniVideoSize("sm", 1)).toBe("md");
    expect(stepMiniVideoSize("md", 1)).toBe("lg");
    expect(stepMiniVideoSize("lg", 1)).toBe("lg");
    expect(stepMiniVideoSize("lg", -1)).toBe("md");
    expect(stepMiniVideoSize("md", -1)).toBe("sm");
    expect(stepMiniVideoSize("sm", -1)).toBe("sm");
  });
});
