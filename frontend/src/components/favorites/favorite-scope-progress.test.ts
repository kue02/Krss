import { describe, expect, it } from "vitest";
import type { FavoriteScopeProgress } from "@/types/favorites";
import {
  cooldownMinutes,
  folderProgressLabel,
  nextPendingScope,
  scopesForFolder,
  summarizeScopes,
} from "./favorite-scope-progress";

function scope(
  overrides: Partial<FavoriteScopeProgress> = {},
): FavoriteScopeProgress {
  return {
    id: "1",
    source: "bilibili",
    account: "ck_1",
    kind: "bilibili_folder",
    folder: "猫猫",
    title: "猫猫",
    loaded: 20,
    total: 45,
    hasMore: true,
    ...overrides,
  };
}

describe("favorite-scope-progress 收藏夹进度", () => {
  it("按来源 + 收藏夹匹配范围，知乎赞同统一范围覆盖赞同的回答/文章行", () => {
    const scopes = [
      scope({ id: "b1", source: "bilibili", folder: "猫猫" }),
      scope({
        id: "z1",
        source: "zhihu",
        kind: "zhihu_collection",
        folder: "我的收藏夹",
      }),
      scope({
        id: "z2",
        source: "zhihu",
        kind: "zhihu_voted",
        folder: "赞同",
        loaded: 3,
        total: 0,
      }),
      scope({
        id: "z3",
        source: "zhihu",
        kind: "zhihu_segments",
        folder: "划线",
        loaded: 0,
        total: 0,
        hasMore: false,
      }),
    ];
    expect(scopesForFolder(scopes, "bilibili", "猫猫").map((s) => s.id)).toEqual([
      "b1",
    ]);
    expect(scopesForFolder(scopes, "zhihu", "我的收藏夹").map((s) => s.id)).toEqual([
      "z1",
    ]);
    expect(scopesForFolder(scopes, "zhihu", "赞同的回答").map((s) => s.id)).toEqual([
      "z2",
    ]);
    expect(scopesForFolder(scopes, "zhihu", "赞同的文章").map((s) => s.id)).toEqual([
      "z2",
    ]);
    expect(scopesForFolder(scopes, "zhihu", "划线").map((s) => s.id)).toEqual([
      "z3",
    ]);
    // 站点隔离：B站同名收藏夹不会匹配到知乎范围
    expect(scopesForFolder(scopes, "x", "猫猫")).toEqual([]);
  });

  it("已知总数显示 已加载/总数，未知总数显示 已加载+，加载完恢复本地条数", () => {
    const known = summarizeScopes([scope({ loaded: 20, total: 45 })]);
    expect(known.hasMore).toBe(true);
    expect(known.total).toBe(45);
    expect(known.remaining).toBe(25);
    expect(folderProgressLabel(20, known)).toBe("20/45");

    const unknown = summarizeScopes([
      scope({ loaded: 3, total: 0, kind: "zhihu_voted", folder: "赞同" }),
    ]);
    expect(unknown.hasMore).toBe(true);
    expect(unknown.total).toBeNull();
    expect(unknown.remaining).toBe(0);
    expect(folderProgressLabel(3, unknown)).toBe("3+");

    const done = summarizeScopes([
      scope({ loaded: 45, total: 45, hasMore: false }),
    ]);
    expect(done.hasMore).toBe(false);
    expect(folderProgressLabel(45, done)).toBe("45");
  });

  it("多个合集范围只全部已知总数时才展示总进度，否则按未知处理", () => {
    const bothKnown = summarizeScopes([
      scope({ id: "1", loaded: 20, total: 45 }),
      scope({ id: "2", loaded: 30, total: 30, hasMore: false }),
    ]);
    expect(bothKnown.total).toBe(75);
    expect(bothKnown.remaining).toBe(25);
    expect(bothKnown.hasMore).toBe(true);
    expect(folderProgressLabel(50, bothKnown)).toBe("50/75");

    const partial = summarizeScopes([
      scope({ id: "1", loaded: 20, total: 45 }),
      scope({ id: "2", loaded: 30, total: 0 }),
    ]);
    expect(partial.total).toBeNull();
    expect(folderProgressLabel(50, partial)).toBe("50+");
  });

  it("冷却时间只认未来时间，并换算至少 1 分钟的剩余时间", () => {
    const now = Date.parse("2026-12-25T10:00:00Z");
    const future = new Date(now + 90_000).toISOString();
    const past = new Date(now - 10_000).toISOString();
    expect(cooldownMinutes(future, now)).toBe(2);
    expect(cooldownMinutes(past, now)).toBe(0);
    const summary = summarizeScopes(
      [
        scope({ cooldownUntil: past, lastError: "旧错误" }),
        scope({ cooldownUntil: future }),
      ],
      now,
    );
    expect(summary.cooldownUntil).toBe(future);
    expect(summary.lastError).toBe("旧错误");
    expect(summarizeScopes([scope({ cooldownUntil: past })], now).cooldownUntil).toBeNull();
  });

  it("按顺序选中下一个还有更多的范围", () => {
    const first = scope({ id: "1", hasMore: false });
    const second = scope({ id: "2", hasMore: true });
    const third = scope({ id: "3", hasMore: true });
    expect(nextPendingScope([first, second, third])?.id).toBe("2");
    expect(nextPendingScope([first])).toBeNull();
  });
});