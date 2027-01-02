import { describe, it, expect, vi } from "vitest";

vi.mock("@/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api")>();
  return { ...actual, request: vi.fn(), requestNDJSON: vi.fn() };
});

import { requestNDJSON } from "@/api";
import { installFromMarket } from "./api";

async function* streamEvents(...events: unknown[]) {
  for (const event of events) yield event;
}

describe("plugins/api installFromMarket", () => {
  it("走 NDJSON 流式接口并带 120s 超时，按真实进度回调并返回 done 里的插件清单", async () => {
    const source = "https://raw.githubusercontent.com/kue02/krss-plugins/main/registry.json";
    vi.mocked(requestNDJSON).mockReturnValueOnce(
      streamEvents(
        { type: "progress", stage: "locating", percent: 2 },
        {
          type: "progress",
          stage: "downloading",
          percent: 42,
          downloadedBytes: 420,
          totalBytes: 1000,
        },
        {
          type: "done",
          plugins: [{ id: "yyds", name: "YYDS", version: "1.0.0" }],
        },
      ) as never,
    );
    const progress: unknown[] = [];
    const result = await installFromMarket("yyds", "1.0.0", source, (item) =>
      progress.push(item),
    );
    expect(requestNDJSON).toHaveBeenCalledWith(
      "/api/plugins/market/install/stream",
      {
        method: "POST",
        body: JSON.stringify({ id: "yyds", version: "1.0.0", source }),
        timeoutMs: 120_000,
      },
    );
    expect(progress).toEqual([
      { stage: "locating", percent: 2, downloadedBytes: undefined, totalBytes: undefined },
      { stage: "downloading", percent: 42, downloadedBytes: 420, totalBytes: 1000 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("yyds");
    expect(result[0]?.actions).toEqual([]);
  });

  it("错误事件转成 ApiError，不把失败当成功", async () => {
    vi.mocked(requestNDJSON).mockReturnValueOnce(
      streamEvents({ type: "error", error: "插件包下载失败" }) as never,
    );
    await expect(installFromMarket("yyds", "1.0.0")).rejects.toMatchObject({
      message: "插件包下载失败",
      status: 502,
    });
  });

  it("流提前结束未收到 done 时视为连接中断", async () => {
    vi.mocked(requestNDJSON).mockReturnValueOnce(
      streamEvents({ type: "progress", stage: "downloading", percent: 50 }) as never,
    );
    await expect(installFromMarket("yyds", "1.0.0")).rejects.toMatchObject({
      message: expect.stringContaining("安装连接中断"),
    });
  });
});
