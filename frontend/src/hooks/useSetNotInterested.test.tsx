import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMoreLikeEntry, useRemoveReadEntriesFromUnreadList, useSetInterested, useSetNotInterested } from "./useEntries";
import { setEntryInterested, setEntryMoreLike, setEntryNotInterested } from "@/api";
import type { Entry, RecommendationMeta } from "@/types/api";
import {
  deferredRemovalIds,
  mergeDeferredRemovals,
  resetDeferredRemovals,
} from "@/components/entry-list/deferred-removal";

vi.mock("@/api", () => ({
  setEntryNotInterested: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    notInterested: value,
  })),
  setEntryInterested: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    interested: value,
  })),
  setEntryMoreLike: vi.fn(async (id: string, value: boolean) => ({
    entryId: id,
    moreLike: value,
  })),
}));

// 推荐未读候选池有 7 天窗口：夹具用相对当前时间 1 小时前的发布时间，避免固定日期过期后失败。
const recentIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const entry: Entry = {
  id: "e1",
  feedId: "f1",
  title: "条目",
  content: "<p>body</p>",
  read: false,
  starred: false,
  muted: false,
  publishedAt: recentIso,
  createdAt: recentIso,
  updatedAt: recentIso,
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
    ["entries", { contentType: "recommended", unreadOnly: true }],
    {
      pages: [{ entries: [entry, other] }],
      recommendation: recMeta(),
    },
  );
  queryClient.setQueryData(["entries", "count", "recommended"], { count: 3 });
  queryClient.setQueryData(
    ["entries", "count", { contentType: "recommended", unreadOnly: true }],
    { count: 3 },
  );
  queryClient.setQueryData(
    ["entries", "count", { contentType: "recommended", unreadOnly: false }],
    { count: 6 },
  );
  queryClient.setQueryData(["unreadCounts"], { counts: { f1: 5, f2: 1 } });
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, Wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDeferredRemovals();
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
      { contentType: "recommended", unreadOnly: true },
    ]);
    expect(recList?.pages[0]?.entries[0]?.read).toBe(true);
    expect(recList?.recommendation?.candidateTotal).toBe(2);
    expect(recList?.recommendation?.total).toBe(2);
    // 22-3 deferred：条目记入「先别摘」，重拉丢掉后仍按原位插回，不即时移出
    expect(deferredRemovalIds()).toContain("e1");
    expect(mergeDeferredRemovals([other]).map((e) => e.id)).toContain("e1");

    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(2);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        { contentType: "recommended", unreadOnly: true },
      ])?.count,
    ).toBe(2);
    // 推荐「全部」口径的计数不受反馈影响
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        { contentType: "recommended", unreadOnly: false },
      ])?.count,
    ).toBe(6);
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
      { contentType: "recommended", unreadOnly: true },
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


  it("推荐「全部」(unreadOnly=false)：只打标不移出列表，不重拉推荐列表；重拉丢条也按原位补回", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const readEntry = { ...entry, read: true };
    const unreadOther = { ...other, read: false };
    const recKey = [
      "entries",
      { contentType: "recommended", unreadOnly: false },
    ] as const;
    queryClient.setQueryData<Pages>(recKey, {
      pages: [{ entries: [readEntry, unreadOther] }],
      recommendation: recMeta(),
    });
    queryClient.setQueryData<Entry>(["entry", "e1"], readEntry);

    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    // 不重拉推荐列表（否则重排会把条目从原位置/首屏带走）
    expect(queryClient.getQueryState(recKey)?.isInvalidated).toBe(false);
    expect(deferredRemovalIds()).toContain("e1");
    // 即便后续自动刷新/重排只回了另一条，插回后仍在原下标且保留反馈态
    const merged = mergeDeferredRemovals([unreadOther]);
    expect(merged.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(merged[0]?.read).toBe(true);
    expect(merged[0]?.notInterested).toBe(true);
  });

  it("推荐「全部」(unreadOnly=false)：只打标不移出列表，total 与计数不变；未读候选口径才 −1", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const readEntry = { ...entry, read: true };
    const unreadOther = { ...other, read: false };
    const meta = (total: number): RecommendationMeta => ({
      decided: 2,
      candidateTotal: 3,
      total,
      profileEmpty: false,
      basic: false,
    });
    queryClient.setQueryData<Pages>(
      ["entries", { contentType: "recommended", unreadOnly: false }],
      {
        pages: [{ entries: [readEntry, unreadOther] }],
        recommendation: meta(6),
      },
    );
    queryClient.setQueryData<Entry>(["entry", "e1"], readEntry);
    queryClient.setQueryData(
      ["entries", "count", { contentType: "recommended", unreadOnly: false }],
      { count: 6 },
    );
    queryClient.setQueryData(["entries", "count", "recommended"], { count: 4 });
    queryClient.setQueryData(
      ["entries", "count", { contentType: "recommended", unreadOnly: true }],
      { count: 4 },
    );

    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    // 已读条目点感兴趣：全部列表保留原位，候选数与当前列表条数都不变
    const allList = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", unreadOnly: false },
    ]);
    expect(allList?.pages[0]?.entries.map((e) => e.id)).toContain("e1");
    expect(allList?.pages[0]?.entries[0]?.interested).toBe(true);
    expect(allList?.recommendation?.total).toBe(6);
    expect(allList?.recommendation?.candidateTotal).toBe(3);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(4);

    // 未读条目点不感兴趣：全部列表仍保留条目（只打标 + 已读），total 不变；候选口径 −1
    const { result: notInterestedResult } = renderHook(
      () => useSetNotInterested(),
      { wrapper: Wrapper },
    );
    await notInterestedResult.current.mutateAsync({ id: "e2", value: true });

    const allListAfter = queryClient.getQueryData<Pages>([
      "entries",
      { contentType: "recommended", unreadOnly: false },
    ]);
    expect(allListAfter?.pages[0]?.entries.map((e) => e.id)).toEqual([
      "e1",
      "e2",
    ]);
    expect(allListAfter?.pages[0]?.entries[1]?.notInterested).toBe(true);
    expect(allListAfter?.pages[0]?.entries[1]?.read).toBe(true);
    expect(allListAfter?.recommendation?.total).toBe(6);
    expect(allListAfter?.recommendation?.candidateTotal).toBe(2);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        { contentType: "recommended", unreadOnly: false },
      ])?.count,
    ).toBe(6);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(3);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        { contentType: "recommended", unreadOnly: true },
      ])?.count,
    ).toBe(3);
  });

  it("在别的视图反馈未加载的推荐条目：同作用域推荐缓存的候选数 / 总数也同步 −1，其它订阅不误扣", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const otherFeedEntry: Entry = { ...entry, id: "e-other", feedId: "f2" };
    const globalRecKey = [
      "entries",
      { contentType: "recommended", unreadOnly: true },
    ] as const;
    const otherFeedRecKey = [
      "entries",
      { contentType: "recommended", unreadOnly: true, feedId: "f2" },
    ] as const;
    queryClient.setQueryData(globalRecKey, {
      pages: [
        {
          entries: [other],
          recommendation: recMeta(5),
        },
      ],
      recommendation: recMeta(5),
    });
    queryClient.setQueryData(otherFeedRecKey, {
      pages: [
        {
          entries: [otherFeedEntry],
          recommendation: recMeta(9),
        },
      ],
      recommendation: recMeta(9),
    });

    // 模拟用户切到订阅 f1 列表，此时 e1 不在推荐列表已加载分页里
    queryClient.setQueryData(["entry", "e1"], entry);
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    const globalRec = queryClient.getQueryData<
      Pages & { pages: { entries: Entry[]; recommendation?: RecommendationMeta }[] }
    >(globalRecKey);
    expect(globalRec?.recommendation?.candidateTotal).toBe(4);
    expect(globalRec?.recommendation?.total).toBe(4);
    expect(globalRec?.pages[0]?.recommendation?.candidateTotal).toBe(4);
    expect(globalRec?.pages[0]?.recommendation?.total).toBe(4);

    const otherFeedRec = queryClient.getQueryData<
      Pages & { pages: { entries: Entry[]; recommendation?: RecommendationMeta }[] }
    >(otherFeedRecKey);
    expect(otherFeedRec?.recommendation?.candidateTotal).toBe(9);
    expect(otherFeedRec?.pages[0]?.recommendation?.candidateTotal).toBe(9);
  });

  it("折叠页脚计数随反馈失效；离开列表清理把已反馈条目从推荐折叠缓存摘掉", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const foldedKey = [
      "entries",
      { contentType: "recommended", unreadOnly: false, foldedOnly: true },
    ] as const;
    queryClient.setQueryData(foldedKey, {
      pages: [{ entries: [entry, other], hasMore: false }],
    });
    const foldedCountKey = [
      "entries",
      "count",
      { contentType: "recommended", unreadOnly: false, foldedOnly: true },
    ] as const;
    queryClient.setQueryData(foldedCountKey, { count: 2 });

    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    // 计数查询必须随反馈失效（重拉后得到最新折叠条数），展开时页脚由 deferred 保留。
    expect(queryClient.getQueryState(foldedCountKey)?.isInvalidated).toBe(true);
    // 点击当场：折叠缓存里条目仍在（deferred 保留原位）。
    const beforeLeave = queryClient.getQueryData<Pages>(foldedKey);
    expect(beforeLeave?.pages[0]?.entries.map((e) => e.id)).toEqual([
      "e1",
      "e2",
    ]);

    const { result: cleanup } = renderHook(
      () => useRemoveReadEntriesFromUnreadList(),
      { wrapper: Wrapper },
    );
    cleanup.current();

    const afterLeave = queryClient.getQueryData<Pages>(foldedKey);
    expect(afterLeave?.pages[0]?.entries.map((e) => e.id)).toEqual(["e2"]);
  });

  it("仅剩 deferred 快照的条目再次点击：按快照的已读态判断，不重复扣减计数；失败能回滚快照", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });
    const countsAfterFirst = {
      unread: queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
      recommended: queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    };

    // 模拟重拉：缓存里不再有 e1，只剩 deferred 保留它
    queryClient.setQueryData(["entry", "e1"], undefined);
    queryClient.setQueryData<Pages>(["entries", { feedId: "f1" }], {
      pages: [{ entries: [other] }],
    });
    queryClient.setQueryData<Pages>(
      ["entries", { contentType: "recommended", unreadOnly: true }],
      { pages: [{ entries: [other] }], recommendation: recMeta(2) },
    );

    const { result: interestedResult } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });
    vi.mocked(setEntryInterested).mockRejectedValueOnce(new Error("boom"));
    await interestedResult.current
      .mutateAsync({ id: "e1", value: true })
      .catch(() => undefined);

    // 再次点击没有重复扣减未读/推荐计数
    expect(
      queryClient.getQueryData<{ counts: Record<string, number> }>([
        "unreadCounts",
      ])?.counts.f1,
    ).toBe(countsAfterFirst.unread);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(countsAfterFirst.recommended);

    // 失败后 deferred 快照回到第一次点击后的状态（仍是不感兴趣 + 已读，不是失败请求的感兴趣）
    const merged = mergeDeferredRemovals([other]);
    expect(merged.find((item) => item.id === "e1")?.read).toBe(true);
    expect(merged.find((item) => item.id === "e1")?.notInterested).toBe(true);
    expect(merged.find((item) => item.id === "e1")?.interested).toBeFalsy();
  });

  it("多看这类：推荐视图不重拉、条目保留原位且标为已读", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const recKey = [
      "entries",
      { contentType: "recommended", unreadOnly: true },
    ] as const;
    const { result } = renderHook(() => useMoreLikeEntry(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    expect(setEntryMoreLike).toHaveBeenCalledWith("e1", true);
    expect(queryClient.getQueryState(recKey)?.isInvalidated).toBe(false);
    const recList = queryClient.getQueryData<Pages>(recKey);
    expect(recList?.pages[0]?.entries[0]?.id).toBe("e1");
    expect(recList?.pages[0]?.entries[0]?.moreLike).toBe(true);
    expect(recList?.pages[0]?.entries[0]?.read).toBe(true);
    expect(deferredRemovalIds()).toContain("e1");
    expect(mergeDeferredRemovals([other]).map((item) => item.id)).toContain(
      "e1",
    );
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
    // 失败后本次新记的 deferred 记账被撤销，后续重拉不会再把 e1 插回其它列表。
    const merged = mergeDeferredRemovals([other]);
    expect(merged.map((item) => item.id)).toEqual(["e2"]);
  });

  it("7 天窗外的旧条目点反馈：不算推荐未读候选，不误扣 candidateTotal / 推荐计数", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const oldIso = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const oldEntry: Entry = {
      ...entry,
      publishedAt: oldIso,
      createdAt: oldIso,
    };
    const recKey = [
      "entries",
      { contentType: "recommended", unreadOnly: true },
    ] as const;
    queryClient.setQueryData(["entry", "e1"], oldEntry);
    queryClient.setQueryData<Pages>(recKey, {
      pages: [{ entries: [oldEntry, other] }],
      recommendation: recMeta(3),
    });

    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    const recList = queryClient.getQueryData<Pages>(recKey);
    expect(recList?.recommendation?.candidateTotal).toBe(3);
    expect(recList?.recommendation?.total).toBe(3);
    expect(recList?.pages[0]?.entries[0]?.notInterested).toBe(true);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(3);
  });

  it("已静音条目点反馈：不误扣推荐候选数 / 推荐计数", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const mutedEntry: Entry = { ...entry, muted: true };
    const recKey = [
      "entries",
      { contentType: "recommended", unreadOnly: true },
    ] as const;
    queryClient.setQueryData(["entry", "e1"], mutedEntry);
    queryClient.setQueryData<Pages>(recKey, {
      pages: [{ entries: [mutedEntry, other] }],
      recommendation: recMeta(3),
    });

    const { result } = renderHook(() => useSetNotInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    const recList = queryClient.getQueryData<Pages>(recKey);
    expect(recList?.recommendation?.candidateTotal).toBe(3);
    expect(recList?.recommendation?.total).toBe(3);
    expect(
      queryClient.getQueryData<{ count: number }>([
        "entries",
        "count",
        "recommended",
      ])?.count,
    ).toBe(3);
  });

  it("推荐计数缓存按订阅作用域扣减：f1 反馈不误扣 f2 的未读推荐计数", async () => {
    const { queryClient, Wrapper } = createWrapper();
    const f1Key = [
      "entries",
      "count",
      { contentType: "recommended", unreadOnly: true, feedId: "f1" },
    ] as const;
    const f2Key = [
      "entries",
      "count",
      { contentType: "recommended", unreadOnly: true, feedId: "f2" },
    ] as const;
    queryClient.setQueryData(f1Key, { count: 5 });
    queryClient.setQueryData(f2Key, { count: 4 });

    const { result } = renderHook(() => useSetInterested(), {
      wrapper: Wrapper,
    });
    await result.current.mutateAsync({ id: "e1", value: true });

    expect(queryClient.getQueryData<{ count: number }>(f1Key)?.count).toBe(4);
    expect(queryClient.getQueryData<{ count: number }>(f2Key)?.count).toBe(4);
  });
});
