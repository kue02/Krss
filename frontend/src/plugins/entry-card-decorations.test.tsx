import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  getEntryCardDecorationState,
  invalidateEntryCardDecorations,
  resetEntryCardDecorations,
  useEntryCardDecoration,
} from "./entry-card-decorations";

const requestMock = vi.hoisted(() => vi.fn());

vi.mock("@/api", () => ({
  request: requestMock,
}));

function Probe({ id }: { id: string }) {
  useEntryCardDecoration(id);
  return null;
}

function renderProbe(id: string) {
  return render(<Probe id={id} />);
}

beforeEach(() => {
  resetEntryCardDecorations();
  requestMock.mockReset();
});

afterEach(() => {
  cleanup();
  resetEntryCardDecorations();
});

function idsOfCall(call: unknown[]): string[] {
  const url = call[0] as string;
  const params = new URLSearchParams(url.slice(url.indexOf("?")));
  return (params.get("ids") ?? "").split(",").filter(Boolean);
}

describe("entry-card-decorations 批量管理器", () => {
  it("同一 tick 内订阅的多个 id 合并成一次请求", async () => {
    requestMock.mockResolvedValue({
      decorations: {
        a: { kind: "blur" },
        b: {},
        c: { kind: "mosaic" },
      },
    });

    renderProbe("a");
    renderProbe("b");
    renderProbe("c");

    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    const ids = idsOfCall(requestMock.mock.calls[0]!);
    expect(ids).toEqual(["a", "b", "c"]);

    expect(getEntryCardDecorationState("a")).toBe("blur");
    expect(getEntryCardDecorationState("b")).toBe("clear");
    expect(getEntryCardDecorationState("c")).toBe("clear");
  });

  it("超过 200 条按 ≤200 分片，拆成多批请求", async () => {
    requestMock.mockResolvedValue({ decorations: {} });
    const ids = Array.from({ length: 201 }, (_, index) => `e${index}`);

    for (const id of ids) renderProbe(id);

    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(2));
    const first = idsOfCall(requestMock.mock.calls[0]!);
    const second = idsOfCall(requestMock.mock.calls[1]!);
    expect(first).toHaveLength(200);
    expect(second).toHaveLength(1);
    expect(new Set([...first, ...second])).toHaveLength(201);
  });

  it("请求失败整批降级为 clear，内容不被永久遮住", async () => {
    requestMock.mockRejectedValue(new Error("boom"));

    renderProbe("x");

    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(1));
    expect(getEntryCardDecorationState("x")).toBe("clear");
  });

  it("invalidate 清缓存并重取当前仍在订阅的条目", async () => {
    requestMock.mockResolvedValue({ decorations: { k: { kind: "blur" } } });
    renderProbe("k");

    await waitFor(() => expect(getEntryCardDecorationState("k")).toBe("blur"));
    const beforeCalls = requestMock.mock.calls.length;

    act(() => {
      invalidateEntryCardDecorations();
    });

    await waitFor(() =>
      expect(requestMock).toHaveBeenCalledTimes(beforeCalls + 1),
    );
    expect(getEntryCardDecorationState("k")).toBe("blur");
  });

  it("缺省 entryId 的同步查询视为无装饰", () => {
    expect(getEntryCardDecorationState(undefined)).toBe("clear");
    expect(getEntryCardDecorationState("missing")).toBe("unknown");
  });
});
