import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSetInterested, useSetNotInterested } from "./useEntries";
import { setEntryInterested, setEntryNotInterested } from "@/api";
import type { Entry, RecommendationMeta } from "@/types/api";

vi.mock("@/api", () => ({
  setEntryNotInterested: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    notInterested: value,
  })),
  setEntryInterested: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    interested: value,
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

const other: Entry = { ...entry, id: "e2", title: "另一条" };

interface Pages {
  pages: { entries: Entry[] }[];
  recommendation?: RecommendationMeta;
}

const recMeta = (candidateTotal = 3): RecommendationMeta => ({
  decided: 2,
  candidateTotal,
  total: candidateTotal,
  profileEmpty: false,
  basic: false,
});

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(["entry", "e1"], entry);
  queryClient.setQueryData<Pages>(["entries", { feedId: "f1" }], {
    pages: [{ entries: [entry, other] }],
  });
  queryClient.setQueryData<Pages>(
    ["entries", { contentType: "recommended" }],
    {
      pages: [{ entries: [entry, other] }],
      recommendation: recMeta(),
    },
  );
  queryClient.setQueryData(["entries", "count", "recommended"], { count: 3 });
  queryClient.setQueryData(
    ["entries", "count", { contentType: "recommended" }],
    { count: 3 },
  );
  queryClient.setQueryData(["unreadCounts"], { counts: { f1: 5, f2: 1 } });
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, Wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useSetInterested", () => {
  it("点感兴趣：interested=1 且 read=1；所有列表已读；推荐元信息 / 推荐计数 / 未读数就地 −1", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true });

    expect(setEntryInterested).toHaveBeenCalledWith("e1", true);
    const single = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(single?.interested).toBe(true);
    expect(single?.read).toBe(true);

    const feedList = queryClient.getQueryData<Pages>([
      "entries",
      { feedId: "f1" },
    ]);
    expect(feedList?.pages[0]?.entries[0]?.interested).toBe(true);
    expect(feedList?.pages[0]?.entries[0]?.read).toBe(true);
    expect(feedList?.pages[0]?.entries[1]?.read).toBe(false);

    const recList = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended" },
    ]);
    expect(recList?.pages[0]?.entries[0]?.read).toBe(true);
    expect(recList?.recommendation?.candidateTotal).toBe(2);
    expect(recList?.recommendation?.total).toBe(2);

    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(2);
    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(4);
  });

  it("撤销感兴趣：只清 interested，read 保留，未读数不再变化", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true });
    await result.current.mutateAsync({ id: "e1", value: false });

    expect(setEntryInterested).toHaveBeenLastCalledWith("e1", false);
    const single = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(single?.interested).toBe(false);
    expect(single?.read).toBe(true);
    const feedList = queryClient.getQueryData<Pages>([
      "entries",
      { feedId: "f1" },
    ]);
    expect(feedList?.pages[0]?.entries[0]?.read).toBe(true);
    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(4);
  });

  it("失败：回滚条目、列表、推荐元信息与未读数", async () => {
    vi.mocked(setEntryInterested).mockRejectedValueOnce(new Error("boom"));
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });

    await result.current
      .mutateAsync({ id: "e1", value: true })
      .catch(() => undefined);

    const single = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(single?.interested).toBeFalsy();
    expect(single?.read).toBe(false);
    const feedList = queryClient.getQueryData<Pages>([
      "entries",
      { feedId: "f1" },
    ]);
    expect(feedList?.pages[0]?.entries[0]?.read).toBe(false);
    const recList = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended" },
    ]);
    expect(recList?.recommendation?.candidateTotal).toBe(3);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(3);
    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(5);
  });
});

describe("useSetNotInterested", () => {
  it("点不感兴趣：notInterested=1 且 read=1，与 interested 互斥；未读数 / 推荐计数 −1", async () => {
    const { queryClient, Wrapper } = createWrapper();
    queryClient.setQueryData(["entry", "e1"], {
      ...entry,
      interested: true,
    });
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true });

    expect(setEntryNotInterested).toHaveBeenCalledWith("e1", true);
    const single = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(single?.notInterested).toBe(true);
    expect(single?.interested).toBe(false);
    expect(single?.read).toBe(true);
    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(4);
  });

  it("原本已读的条目再点不感兴趣：不再扣未读数与推荐计数", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const readEntry = { ...entry, read: true };
    queryClient.setQueryData(["entry", "e1"], readEntry);
    queryClient.setQueryData<Pages>(["entries", { feedId: "f1" }], {
      pages: [{ entries: [readEntry, other] }],
    });
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });

    await result.current.mutateAsync({ id: "e1", value: true });

    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(5);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(3);
  });


  it("推荐已读 / 全部过滤缓存：感兴趣保留在列表里（已读不再扣候选），不感兴趣才扣当前列表条数", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const readEntry = { ...entry, read: true };
    const meta = (total: number): RecommendationMeta => ({
      decided: 2,
      candidateTotal: 3,
      total,
      profileEmpty: false,
      basic: false,
    });
    queryClient.setQueryData<Pages>(
      ["entries", { contentType: "recommended", readFilter: "read" }],
      { pages: [{ entries: [readEntry, other] }], recommendation: meta(5) },
    );
    queryClient.setQueryData<Pages>(
      ["entries", { contentType: "recommended", readFilter: "all" }],
      { pages: [{ entries: [readEntry, other] }], recommendation: meta(6) },
    );
    queryClient.setQueryData<Entry>(["entry", "e1"], readEntry);
    queryClient.setQueryData(
      ["entries", "count", { contentType: "recommended", readFilter: "read" }],
      { count: 5 },
    );
    queryClient.setQueryData(
      ["entries", "count", { contentType: "recommended", readFilter: "all" }],
      { count: 6 },
    );

    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    // 已读条目点感兴趣：留在已读 / 全部列表里，候选数与当前列表条数都不变
    const readList = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", readFilter: "read" },
    ]);
    expect(readList?.recommendation?.total).toBe(5);
    expect(readList?.recommendation?.candidateTotal).toBe(3);
    const allList = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", readFilter: "all" },
    ]);
    expect(allList?.recommendation?.total).toBe(6);
    expect(allList?.recommendation?.candidateTotal).toBe(3);

    const { result: notInterestedResult } = renderHook(
      () => useSetNotInterested(),
      { wrapper: Wrapper },
    );
    await notInterestedResult.current.mutateAsync({ id: "e1", value: true });

    // 再点不感兴趣：已读 / 全部列表都要摘出，条数 −1；候选数不受已读条目反馈影响
    const readListAfter = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", readFilter: "read" },
    ]);
    expect(readListAfter?.recommendation?.total).toBe(4);
    expect(readListAfter?.recommendation?.candidateTotal).toBe(3);
    const allListAfter = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", readFilter: "all" },
    ]);
    expect(allListAfter?.recommendation?.total).toBe(5);
    expect(allListAfter?.recommendation?.candidateTotal).toBe(3);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        { contentType: "recommended", readFilter: "read" },
      ])?.count,
    ).toBe(5);
  });

  it("失败：回滚条目状态", async () => {
    vi.mocked(setEntryNotInterested).mockRejectedValueOnce(new Error("boom"));
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });

    await result.current
      .mutateAsync({ id: "e1", value: true })
      .catch(() => undefined);

    const cached = queryClient.getQueryData<Entry>(["entry", "e1"]);
    expect(cached?.notInterested).toBeFalsy();
    expect(cached?.read).toBe(false);
  });
});
