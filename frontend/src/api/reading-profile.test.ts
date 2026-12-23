import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getDecisionLabels,
  getReadingProfile,
  listEntries,
  rescoreDecisions,
  saveReadingProfile,
} from "@/api";

const storage = (() => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
  };
})();

const jsonResponse = (payload: unknown): Response =>
  new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("阅读判定层 API", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("localStorage", storage);
    localStorage.clear();
  });

  it("getReadingProfile 读取两段画像", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ interests: "AI 编程", skip: "营销推广" }),
      );

    const profile = await getReadingProfile();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/ai/reading-profile");
    expect(init?.method ?? "GET").toBe("GET");
    expect(profile).toEqual({ interests: "AI 编程", skip: "营销推广" });
  });

  it("saveReadingProfile 以 PUT 提交两段画像", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ interests: "设计", skip: "八卦" }),
      );

    await saveReadingProfile({ interests: "设计", skip: "八卦" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/ai/reading-profile");
    expect(init).toEqual(
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ interests: "设计", skip: "八卦" }),
      }),
    );
  });

  it("getDecisionLabels 拼接入参并只返回已判定条目", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { entryId: "1", want: 0.75, skipProb: 0.05, confidence: 0.9 },
          ],
        }),
      );

    const labels = await getDecisionLabels(["1", "2"]);

    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/ai/decision/labels?entryIds=1%2C2");
    expect(labels).toHaveLength(1);
    expect(labels[0]?.entryId).toBe("1");
  });

  it("getDecisionLabels 空入参不发请求并返回空数组", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(getDecisionLabels([])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rescoreDecisions 后台排队并回传 queued 数", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ queued: 12 }));

    const result = await rescoreDecisions(200);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/ai/decision/rescore");
    expect(init).toEqual(
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ limit: 200 }),
      }),
    );
    expect(result.queued).toBe(12);
  });

  it("listEntries 透出 sort=decision 参数", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ entries: [], hasMore: false }),
      );

    await listEntries({ viewId: "v1", sort: "decision" });

    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/entries?viewId=v1&sort=decision");
  });
});
