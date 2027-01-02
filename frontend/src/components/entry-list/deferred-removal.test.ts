import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { Entry } from "@/types/api";
import {
  clearDeferredRemovals,
  deferEntryRemoval,
  deferredRemovalIds,
  deferListedEntryRemoval,
  deferredScopeKey,
  deferUnreadRemovals,
  getDeferredRemovalsVersion,
  hasDeferredRemovals,
  mergeDeferredRemovals,
  patchDeferredEntry,
  releaseDeferredRemoval,
  resetDeferredRemovals,
  subscribeDeferredRemovals,
} from "./deferred-removal";

function makeEntry(id: string, read = false): Entry {
  return {
    id,
    feedId: "f1",
    title: `entry ${id}`,
    url: `https://example.com/${id}`,
    content: "content",
    read,
    starred: false,
    muted: false,
    createdAt: "2026-09-18T00:00:00Z",
    updatedAt: "2026-09-18T00:00:00Z",
  } as unknown as Entry;
}

function idsOf(entries: Entry[]): string[] {
  return entries.map((entry) => entry.id);
}

describe("deferred-removal", () => {
  beforeEach(() => {
    resetDeferredRemovals();
  });

  it("没有记账时原样返回同一个引用（不白渲染）", () => {
    const list = [makeEntry("a"), makeEntry("b")];
    expect(mergeDeferredRemovals(list)).toBe(list);
  });

  it("重拉把已读条目换掉后，按原下标插回去", () => {
    const a = makeEntry("a");
    const b = makeEntry("b");
    const c = makeEntry("c");
    const d = makeEntry("d");
    // b、c 被标已读并「先别消失」，记下它们当时的本体与下标
    deferEntryRemoval("b", { ...b, read: true }, 1);
    deferEntryRemoval("c", { ...c, read: true }, 2);
    // 服务端这次只回了 a、d（这就是「只看未读」重拉后的样子）
    const refetched = [a, d];
    const merged = mergeDeferredRemovals(refetched);
    expect(idsOf(merged)).toEqual(["a", "b", "c", "d"]);
    expect(merged[1]?.read).toBe(true);
    expect(merged[2]?.read).toBe(true);
  });

  it("服务端还回着这些条目时不重复插入", () => {
    const a = makeEntry("a");
    const b = makeEntry("b");
    const list = [a, b];
    deferEntryRemoval("a", { ...a, read: true }, 0);
    expect(mergeDeferredRemovals(list)).toBe(list);
  });

  it("离开列表清空后不再插回（换订阅再回来它们就该消失）", () => {
    deferEntryRemoval("b", makeEntry("b", true), 1);
    expect(hasDeferredRemovals()).toBe(true);
    clearDeferredRemovals();
    expect(hasDeferredRemovals()).toBe(false);
    expect(deferredRemovalIds()).toEqual([]);
    const refetched = [makeEntry("a")];
    expect(mergeDeferredRemovals(refetched)).toBe(refetched);
  });

  it("下标越界时落在列表末尾，不抛错", () => {
    deferEntryRemoval("x", makeEntry("x", true), 99);
    const merged = mergeDeferredRemovals([makeEntry("a")]);
    expect(idsOf(merged)).toEqual(["a", "x"]);
  });

  it("订阅者能收到变更通知（渲染要跟着走）", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDeferredRemovals(listener);
    const version = getDeferredRemovalsVersion();
    deferEntryRemoval("a", makeEntry("a", true), 0);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getDeferredRemovalsVersion()).toBe(version + 1);
    unsubscribe();
    clearDeferredRemovals();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  describe("deferUnreadRemovals（24-1：点开看过的离列表才摘）", () => {
    function seedClient(lists: { unreadOnly: boolean; entries: Entry[] }[]) {
      const client = new QueryClient();
      for (const [i, list] of lists.entries()) {
        client.setQueryData(["entries", { unreadOnly: list.unreadOnly, tag: i }], {
          pages: [{ entries: list.entries, hasMore: false }],
        });
      }
      return client;
    }

    it("同一条目同时存在于多个未读缓存列表：每个列表各自按自己的 scope 记账，互不覆盖", () => {
      const a = makeEntry("a");
      const client = seedClient([
        { unreadOnly: true, entries: [a] },
        { unreadOnly: true, entries: [a] },
      ]);
      client.setQueryData(["entry", "a"], { ...a, read: true });
      deferUnreadRemovals(client, new Set(["a"]));

      const scope0 = deferredScopeKey(["entries", { unreadOnly: true, tag: 0 }]);
      const scope1 = deferredScopeKey(["entries", { unreadOnly: true, tag: 1 }]);
      expect(idsOf(mergeDeferredRemovals([], scope0))).toEqual(["a"]);
      expect(idsOf(mergeDeferredRemovals([], scope1))).toEqual(["a"]);
      expect(deferredRemovalIds()).toEqual(["a"]);
    });

    it("只看未读查询里的已读条目会被记下（带本体 + 下标）", () => {
      const a = makeEntry("a");
      const b = makeEntry("b");
      const client = seedClient([{ unreadOnly: true, entries: [a, b] }]);
      client.setQueryData(["entry", "b"], { ...b, read: true });

      deferUnreadRemovals(client, new Set(["b"]));

      expect(deferredRemovalIds()).toEqual(["b"]);
      // 重拉换掉后按原下标插回已读态
      const merged = mergeDeferredRemovals([a]);
      expect(merged.map((item) => item.id)).toEqual(["a", "b"]);
      expect(merged[1]?.read).toBe(true);
    });

    it("非未读查询（全部/星标）里的条目不记", () => {
      const a = makeEntry("a");
      const client = seedClient([{ unreadOnly: false, entries: [a] }]);
      client.setQueryData(["entry", "a"], { ...a, read: true });

      deferUnreadRemovals(client, new Set(["a"]));

      expect(hasDeferredRemovals()).toBe(false);
    });

    it("缓存里已经没了的 id 不记（重拉换掉了，本来就不用留）", () => {
      const client = seedClient([
        { unreadOnly: true, entries: [makeEntry("a")] },
      ]);

      deferUnreadRemovals(client, new Set(["ghost"]));

      expect(hasDeferredRemovals()).toBe(false);
    });

    it("又被切回未读的不记", () => {
      const a = makeEntry("a");
      const client = seedClient([{ unreadOnly: true, entries: [a] }]);
      client.setQueryData(["entry", "a"], { ...a, read: false });

      deferUnreadRemovals(client, new Set(["a"]));

      expect(hasDeferredRemovals()).toBe(false);
    });

    it("连续标读两篇且前一篇已被重拉移除：新条目下标按合并后的展示顺序计算，重拉后仍保持 [a, b, c]", () => {
      const a = makeEntry("a");
      const b = makeEntry("b");
      const c = makeEntry("c");
      const queryKey = ["entries", { unreadOnly: true, tag: 0 }];
      const client = seedClient([
        { unreadOnly: true, entries: [a, b, c] },
      ]);

      // 标读 a（原位置 0）并 deferred
      client.setQueryData(["entry", "a"], { ...a, read: true });
      deferUnreadRemovals(client, new Set(["a"]));

      // 列表重拉：未读列表里 a 已被移除，展示顺序仍是 [a, b, c]
      client.setQueryData(queryKey, {
        pages: [{ entries: [b, c], hasMore: false }],
      });
      expect(idsOf(mergeDeferredRemovals([b, c]))).toEqual(["a", "b", "c"]);

      // 再标读 b：raw cache 只有 [b, c]，b 的 raw 下标是 0；
      // 但展示顺序是 [a, b, c]，记录的下标必须是 1，否则重拉后插回成 [b, a, c]
      client.setQueryData(["entry", "b"], { ...b, read: true });
      deferUnreadRemovals(client, new Set(["b"]));

      // 第二次重拉：未读列表只剩 c
      client.setQueryData(queryKey, {
        pages: [{ entries: [c], hasMore: false }],
      });
      const merged = mergeDeferredRemovals([c]);
      expect(idsOf(merged)).toEqual(["a", "b", "c"]);
      expect(merged[0]?.read).toBe(true);
      expect(merged[1]?.read).toBe(true);
    });
  });

  describe("deferListedEntryRemoval（反馈点击：所有视图都先别消失）", () => {
    it("非未读查询（推荐全部 / 普通全部）里的条目也会记账，重拉丢掉后按原位插回", () => {
      const a = makeEntry("a");
      const b = makeEntry("b", true);
      const client = new QueryClient();
      client.setQueryData(
        ["entries", { contentType: "recommended", unreadOnly: false }],
        { pages: [{ entries: [a, b], hasMore: false }] },
      );
      client.setQueryData(["entry", "b"], { ...b, notInterested: true });

      deferListedEntryRemoval(client, "b");

      expect(deferredRemovalIds()).toEqual(["b"]);
      const merged = mergeDeferredRemovals([a]);
      expect(idsOf(merged)).toEqual(["a", "b"]);
      expect(merged[1]?.read).toBe(true);
      expect(merged[1]?.notInterested).toBe(true);
    });

    it("多个缓存列表都含该条时，各按自己的 scope 与展示下标记账，互不污染", () => {
      const a = makeEntry("a");
      const b = makeEntry("b", true);
      const c = makeEntry("c", true);
      const client = new QueryClient();
      const feedKey = ["entries", { feedId: "f1" }] as const;
      client.setQueryData(feedKey, {
        pages: [{ entries: [b, a], hasMore: false }],
      });
      const activeKey = [
        "entries",
        { contentType: "recommended", unreadOnly: false },
      ] as const;
      client.setQueryData(activeKey, {
        pages: [{ entries: [a, c, b], hasMore: false }],
      });

      deferListedEntryRemoval(client, "b", activeKey);

      // active 里 b 在展示位置 2；feed 里 b 在位置 0。两个列表重拉后各自按原位插回。
      expect(
        idsOf(mergeDeferredRemovals([a], deferredScopeKey(activeKey))),
      ).toEqual(["a", "b"]);
      expect(
        idsOf(mergeDeferredRemovals([a], deferredScopeKey(feedKey))),
      ).toEqual(["b", "a"]);
    });

    it("未带 scope 的旧记录不会插入带 scope 的列表合并（防主列表条目漏进折叠页脚）", () => {
      const a = makeEntry("a");
      const b = makeEntry("b", true);
      const mainKey = ["entries", { feedId: "f1" }] as const;
      const foldedKey = [
        "entries",
        { contentType: "recommended", unreadOnly: false, foldedOnly: true },
      ] as const;
      deferEntryRemoval("b", b, 0);
      deferEntryRemoval("a", a, 0, deferredScopeKey(mainKey));

      expect(
        idsOf(mergeDeferredRemovals([], deferredScopeKey(foldedKey))),
      ).toEqual([]);
      expect(
        idsOf(mergeDeferredRemovals([], deferredScopeKey(mainKey))),
      ).toEqual(["a"]);
    });

    it("foldedOnly 页脚按自己的 scope 记账：只插回折叠页脚，不插进主列表", () => {
      const a = makeEntry("a");
      const mainKey = [
        "entries",
        { contentType: "recommended", unreadOnly: false },
      ] as const;
      const foldedKey = [
        "entries",
        { contentType: "recommended", unreadOnly: false, foldedOnly: true },
      ] as const;
      const client = new QueryClient();
      client.setQueryData(foldedKey, {
        pages: [{ entries: [a], hasMore: false }],
      });

      deferListedEntryRemoval(client, "a");

      expect(hasDeferredRemovals()).toBe(true);
      expect(mergeDeferredRemovals([], deferredScopeKey(mainKey))).toEqual([]);
      expect(
        idsOf(mergeDeferredRemovals([], deferredScopeKey(foldedKey))),
      ).toEqual(["a"]);
    });

    it("当前主列表不含该条、但其它缓存列表含它：按那个列表的 scope 记账，不污染当前列表", () => {
      const activeEntry = makeEntry("active");
      const hot = makeEntry("hot", true);
      const activeKey = ["entries", { feedId: "feed-a" }] as const;
      const otherKey = [
        "entries",
        { contentType: "recommended", unreadOnly: false },
      ] as const;
      const client = new QueryClient();
      client.setQueryData(activeKey, {
        pages: [{ entries: [activeEntry], hasMore: false }],
      });
      client.setQueryData(otherKey, {
        pages: [{ entries: [hot], hasMore: false }],
      });

      deferListedEntryRemoval(client, "hot", activeKey);

      expect(hasDeferredRemovals()).toBe(true);
      expect(idsOf(mergeDeferredRemovals([], deferredScopeKey(activeKey)))).toEqual([]);
      expect(idsOf(mergeDeferredRemovals([], deferredScopeKey(otherKey)))).toEqual([
        "hot",
      ]);
    });

    it("跨页重复条目先按渲染口径去重再算下标，插回位置不偏移", () => {
      const a = makeEntry("a");
      const b = makeEntry("b");
      const c = makeEntry("c", true);
      const d = makeEntry("d");
      const x = makeEntry("x");
      const queryKey = ["entries", { contentType: "recommended" }] as const;
      const client = new QueryClient();
      client.setQueryData(queryKey, {
        pages: [
          { entries: [a, b], hasMore: true },
          { entries: [a, b, c, d], hasMore: false },
        ],
      });

      deferListedEntryRemoval(client, "c", queryKey);

      // 渲染去重后的顺序是 [a, b, c, d]；c 应插在 x 之前，而不是按原始 flatMap 下标插到末尾。
      const merged = mergeDeferredRemovals(
        [a, b, x, d],
        deferredScopeKey(queryKey),
      );
      expect(idsOf(merged)).toEqual(["a", "b", "c", "x", "d"]);
    });

    it("显式摘除时 releaseDeferredRemoval 撤销记账", () => {
      const a = makeEntry("a", true);
      deferEntryRemoval("a", a, 0);
      expect(hasDeferredRemovals()).toBe(true);

      releaseDeferredRemoval(["a"]);

      expect(hasDeferredRemovals()).toBe(false);
    });
  });

  describe("patchDeferredEntry（47-1：先别摘的条目上继续改星标/已读）", () => {
    it("patch 已记下的条目，插回时带上新字段", () => {
      const b = makeEntry("b");
      deferEntryRemoval("b", { ...b, read: true }, 1);
      patchDeferredEntry("b", { starred: true });
      const merged = mergeDeferredRemovals([makeEntry("a")]);
      expect(merged.map((item) => item.id)).toEqual(["a", "b"]);
      expect(merged[1]?.read).toBe(true);
      expect(merged[1]?.starred).toBe(true);
    });

    it("没记下的 id 什么都不做（也不白 emit）", () => {
      const listener = vi.fn();
      subscribeDeferredRemovals(listener);
      patchDeferredEntry("ghost", { starred: true });
      expect(listener).not.toHaveBeenCalled();
      expect(hasDeferredRemovals()).toBe(false);
    });
  });
});
