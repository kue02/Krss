import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", () => ({
  warmEntryBriefs: vi.fn(),
  fetchEntryBriefsBatch: vi.fn(),
  regenerateEntryBrief: vi.fn(),
}));

import {
  fetchEntryBriefsBatch,
  regenerateEntryBrief,
  warmEntryBriefs,
} from "@/api";
import {
  configureEntryBriefClient,
  regenerateEntryBriefForEntry,
  requestEntryBrief,
  resetEntryBriefClient,
} from "@/services/entry-brief-client";
import { useEntryBriefStore } from "@/stores/entry-brief-store";

const batchMock = vi.mocked(fetchEntryBriefsBatch);
const warmMock = vi.mocked(warmEntryBriefs);
const regenMock = vi.mocked(regenerateEntryBrief);

beforeEach(() => {
  vi.useFakeTimers();
  batchMock.mockReset();
  warmMock.mockReset();
  regenMock.mockReset();
  resetEntryBriefClient();
  useEntryBriefStore.setState({
    language: "",
    featureEnabled: false,
    items: {},
    pending: {},
  });
  configureEntryBriefClient({ enabled: true, language: "zh-CN" });
});

afterEach(() => {
  resetEntryBriefClient();
  vi.useRealTimers();
});

describe("entry-brief-client", () => {
  it("缓存命中直接显示：只读 batch，不调 warm，不闪骨架", async () => {
    batchMock.mockResolvedValueOnce({
      language: "zh-CN",
      briefs: { "1": { brief: "缓存里的一句话", status: "ready" } },
    });
    requestEntryBrief("1");
    requestEntryBrief("1"); // 重复请求去重
    await vi.advanceTimersByTimeAsync(150);

    expect(batchMock).toHaveBeenCalledTimes(1);
    expect(batchMock).toHaveBeenCalledWith(["1"]);
    expect(warmMock).not.toHaveBeenCalled();
    const state = useEntryBriefStore.getState();
    expect(state.items["1"]?.brief).toBe("缓存里的一句话");
    expect(state.pending["1"]).toBeUndefined();
  });

  it("缓存未命中 → warm 起任务 + 骨架 → 轮询回收就绪", async () => {
    batchMock
      .mockResolvedValueOnce({ language: "zh-CN", briefs: {} })
      .mockResolvedValueOnce({
        language: "zh-CN",
        briefs: { "1": { brief: "推荐软件 Foo：做什么 + 核心功能", status: "ready" } },
      });
    warmMock.mockResolvedValueOnce({ queued: 1 });

    requestEntryBrief("1");
    await vi.advanceTimersByTimeAsync(150);

    expect(batchMock).toHaveBeenCalledTimes(1);
    expect(warmMock).toHaveBeenCalledWith(["1"]);
    expect(useEntryBriefStore.getState().pending["1"]).toBe(true);

    await vi.advanceTimersByTimeAsync(1300);
    expect(batchMock).toHaveBeenCalledTimes(2);
    const state = useEntryBriefStore.getState();
    expect(state.items["1"]?.brief).toBe("推荐软件 Foo：做什么 + 核心功能");
    expect(state.pending["1"]).toBeUndefined();
  });

  it("失败状态直接隐藏且本次会话不重试", async () => {
    batchMock.mockResolvedValue({
      language: "zh-CN",
      briefs: { "2": { status: "failed", error: "boom" } },
    });
    requestEntryBrief("2");
    await vi.advanceTimersByTimeAsync(150);
    expect(warmMock).not.toHaveBeenCalled();
    expect(useEntryBriefStore.getState().items["2"]?.status).toBe("failed");

    requestEntryBrief("2");
    await vi.advanceTimersByTimeAsync(300);
    expect(batchMock).toHaveBeenCalledTimes(1);
  });

  it("右键重写：清缓存 + 骨架 + 轮询拿到新句子", async () => {
    useEntryBriefStore.setState({
      items: { "3": { brief: "旧的一句", status: "ready" } },
    });
    regenMock.mockResolvedValueOnce({ queued: 1 });
    batchMock.mockResolvedValueOnce({
      language: "zh-CN",
      briefs: { "3": { brief: "新的一句", status: "ready" } },
    });

    const ok = await regenerateEntryBriefForEntry("3");
    expect(ok).toBe(true);
    expect(regenMock).toHaveBeenCalledWith("3");
    expect(useEntryBriefStore.getState().items["3"]).toBeUndefined();
    expect(useEntryBriefStore.getState().pending["3"]).toBe(true);

    await vi.advanceTimersByTimeAsync(1300);
    expect(useEntryBriefStore.getState().items["3"]?.brief).toBe("新的一句");
    expect(useEntryBriefStore.getState().pending["3"]).toBeUndefined();
  });

  it("关闭功能后不再发起请求", async () => {
    configureEntryBriefClient({ enabled: false, language: "zh-CN" });
    requestEntryBrief("9");
    await vi.advanceTimersByTimeAsync(300);
    expect(batchMock).not.toHaveBeenCalled();
    expect(warmMock).not.toHaveBeenCalled();
  });
});
