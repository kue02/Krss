import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSetNotInterested } from "./useEntries";
import { setEntryNotInterested } from "@/api";
import type { Entry } from "@/types/api";

vi.mock("@/api", () => ({
  setEntryNotInterested: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    notInterested: value,
  })),
}));

const entry: Entry = {
  id: "e1",
  feedId: "f1",
  title: "条目",
  content: "<p>body</p>",
  read: false,
  starred: false,
  muted: false,
  publishedAt: "2024-01-01T09:00:00.000Z",
  createdAt: "2024-01-01T09:00:00.000Z",
  updatedAt: "2024-01-01T09:00:00.000Z",
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(["entry", "e1"], entry);
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, Wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useSetNotInterested", () => {
  it("成功：以 value 调用接口，并乐观把条目置为不感兴趣", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true });

    expect(setEntryNotInterested).toHaveBeenCalledWith("e1", true);
    const cached = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(cached?.notInterested).toBe(true);
  });

  it("失败：回滚条目状态", async () => {
    vi.mocked(setEntryNotInterested).mockRejectedValueOnce(new Error("boom"));
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true }).catch(() => undefined);

    const cached = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(cached?.notInterested).toBeFalsy();
  });
});
