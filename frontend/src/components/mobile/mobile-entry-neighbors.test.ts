import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Entry } from "@/types/api";
import {
  findMobileEntryNeighbors,
  mobileEntryNeighborsSignature,
} from "./mobile-entry-neighbors";

function makeEntry(id: string): Entry {
  return {
    id,
    feedId: "feed-1",
    title: `Title ${id}`,
    read: false,
    starred: false,
    muted: false,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

function fakeQueryClient(lists: Entry[][]): Pick<QueryClient, "getQueryCache"> {
  const queries = lists.map((entries) => ({
    state: { data: { pages: [{ entries }] } },
  }));
  return {
    getQueryCache: () => ({ findAll: () => queries }),
  } as unknown as Pick<QueryClient, "getQueryCache">;
}

describe("mobile-entry-neighbors", () => {
  it("取包含当前条目且最长的那份列表计算前后项与序号", () => {
    const client = fakeQueryClient([
      [makeEntry("x"), makeEntry("y")],
      ["a", "b", "c", "d"].map(makeEntry),
      ["a", "b", "c"].map(makeEntry),
    ]);
    const nav = findMobileEntryNeighbors(client, "b");
    expect(nav?.previous?.id).toBe("a");
    expect(nav?.next?.id).toBe("c");
    expect(nav?.position).toBe(2);
    expect(nav?.total).toBe(4);
  });

  it("首尾条目只给存在的一侧；列表里没有当前条目返回 null", () => {
    const client = fakeQueryClient([["a", "b"].map(makeEntry)]);
    expect(findMobileEntryNeighbors(client, "a")).toMatchObject({
      previous: undefined,
      next: { id: "b" },
      position: 1,
      total: 2,
    });
    expect(findMobileEntryNeighbors(client, "b")).toMatchObject({
      previous: { id: "a" },
      next: undefined,
      position: 2,
      total: 2,
    });
    expect(findMobileEntryNeighbors(client, "zzz")).toBeNull();
    expect(mobileEntryNeighborsSignature(client, "zzz")).toBe("");
  });

  it("签名只随邻篇 id 变化", () => {
    const client = fakeQueryClient([["a", "b", "c"].map(makeEntry)]);
    expect(mobileEntryNeighborsSignature(client, "b")).toBe("a\u0000c");
    const single = fakeQueryClient([[makeEntry("only")]]);
    expect(mobileEntryNeighborsSignature(single, "only")).toBe("\u0000");
  });
});