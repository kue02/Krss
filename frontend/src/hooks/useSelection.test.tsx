import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * 问题2回归：从「只看未读」列表点侧栏「星标」时，星标是收藏视图，
 * 不该带上当前未读筛选。之前 selectStarred 用 routeState.unreadOnly 拼 URL，
 * 在 `/all?type=social&unread=true` 下会生成 `/starred?...&unread=true`，
 * 而收藏里多半没有未读条目 ⇒ 「暂无文章」。这里锁死：任何未读状态下都 unread=false。
 */
const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  location: "/all",
  search: "?type=social&unread=true",
  rememberedUnreadOnly: true,
}));

vi.mock("wouter", () => ({
  useLocation: () => [mocks.location, mocks.navigate],
  useSearch: () => mocks.search,
}));

vi.mock("@/hooks/useUISettings", () => ({
  useUISettingKey: (key: string) =>
    key === "unreadOnly" ? mocks.rememberedUnreadOnly : undefined,
  setUISetting: vi.fn(),
  getUISettings: () => ({}),
}));

import {
  buildMarkAllReadParams,
  createStarredReturnSnapshot,
  resolveStarredRestoreTarget,
  selectionToParams,
  useSelection,
} from "./useSelection";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useSelection selectStarred（问题2）", () => {
  beforeEach(() => {
    mocks.navigate.mockClear();
    mocks.location = "/all";
    mocks.search = "?type=social&unread=true";
  });

  it("当前 unread=true 时，selectStarred 生成的 URL 仍是 unread=false", () => {
    const { result } = renderHook(() => useSelection(), { wrapper });

    act(() => {
      result.current.selectStarred({ replace: true }, true);
    });

    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("unread=false");
    expect(url).not.toContain("unread=true");
    expect(url).toContain("scope=view");
    expect(url).toContain("type=social");
  });

  it("viewOnly=false（看全部星标）时同样 unread=false、scope=all", () => {
    const { result } = renderHook(() => useSelection(), { wrapper });

    act(() => {
      result.current.selectStarred({ replace: true }, false);
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("unread=false");
    expect(url).not.toContain("unread=true");
    expect(url).toContain("scope=all");
  });

});

describe("useSelection selectFolder（社媒文件夹空列表回归）", () => {
  beforeEach(() => {
    mocks.navigate.mockClear();
    mocks.location = "/all";
    // 模拟：正在看社交媒体，但被点的是动画期间残留的旧类型（article）文件夹
    mocks.search = "?type=social&unread=false";
  });

  it("传入文件夹自身 type 时以它为准，不被当前路由类型覆盖", () => {
    const { result } = renderHook(() => useSelection(), { wrapper });

    act(() => {
      result.current.selectFolder(
        "2102570001444638720",
        { replace: true },
        "article",
      );
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("folder/2102570001444638720");
    expect(url).toContain("type=article");
    expect(url).not.toContain("type=social");
  });

  it("未传 type 时沿用当前路由类型", () => {
    const { result } = renderHook(() => useSelection(), { wrapper });

    act(() => {
      result.current.selectFolder("f1", { replace: true });
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("type=social");
  });
});

describe("selectionToParams 内容类型口径", () => {
  it("文件夹也带 contentType：列表/未读数/全部标读三处口径一致（混类型子树不会条数对不上）", () => {
    expect(
      selectionToParams({ type: "folder", folderId: "f1" }, "article"),
    ).toEqual({ folderId: "f1", contentType: "article" });
  });

  it("订阅自带类型，不额外带 contentType", () => {
    expect(
      selectionToParams({ type: "feed", feedId: "e1" }, "article"),
    ).toEqual({ feedId: "e1" });
  });

  it("推荐视图点订阅要带 contentType=recommended，列表与计数才走推荐口径", () => {
    expect(
      selectionToParams({ type: "feed", feedId: "e1" }, "recommended"),
    ).toEqual({ feedId: "e1", contentType: "recommended" });
  });

  it("全部视图仍按当前内容类型筛", () => {
    expect(selectionToParams({ type: "all" }, "picture")).toEqual({
      contentType: "picture",
    });
  });

  it("星标「全部」不带内容类型，只有「只显示当前视图」才带", () => {
    expect(selectionToParams({ type: "starred" }, "article")).toEqual({
      starredOnly: true,
    });
    expect(
      selectionToParams({ type: "starred", viewOnly: true }, "social"),
    ).toEqual({ starredOnly: true, contentType: "social" });
  });
});

/**
 * 回归（2026-12-25 用户原话：「切换到收藏视图后，再切换到其他视图时，
 * 已读/未读切换会变成『显示全部』」）：
 *
 * 收藏 / 星标这类不参与未读筛选的视图，路由里被写死 `unread=false`；
 * 离开它们切回普通视图（全部 / 订阅 / 文件夹）时，若把这个 false 原样拼进新地址，
 * 新地址上显式的 `unread=false` 会压过「记住的那档」兜底，普通视图就被卡成全部。
 * 这里锁死：从收藏 / 星标切走时，未读档位一律回到 UI 设置里记住的 `unreadOnly`。
 */
describe("离开收藏 / 星标视图后未读档位回归", () => {
  beforeEach(() => {
    mocks.navigate.mockClear();
    mocks.rememberedUnreadOnly = true;
  });

  /** 收藏 / 星标两类「不参与未读筛选」的视图及其进入时的路由 */
  const UNREAD_FREE_SOURCES = [
    { name: "收藏", location: "/favorites", search: "?type=social&unread=false" },
    { name: "星标", location: "/starred", search: "?scope=view&type=social&unread=false" },
  ] as const;

  /** 离开后要落到的普通视图入口及其调用 */
  const NORMAL_TARGETS = [
    { name: "全部", call: (r: ReturnType<typeof useSelection>) => r.selectAll() },
    { name: "订阅", call: (r: ReturnType<typeof useSelection>) => r.selectFeed("feed-1", { replace: true }) },
    { name: "文件夹", call: (r: ReturnType<typeof useSelection>) => r.selectFolder("folder-1", { replace: true }) },
  ] as const;

  for (const source of UNREAD_FREE_SOURCES) {
    for (const target of NORMAL_TARGETS) {
      it(`从${source.name}切到${target.name}：记住的档位为 true 时，地址栏是 unread=true、不带 unread=false`, () => {
        mocks.location = source.location;
        mocks.search = source.search;

        const { result } = renderHook(() => useSelection(), { wrapper });
        act(() => {
          target.call(result.current);
        });

        const url = mocks.navigate.mock.calls[0]?.[0] as string;
        expect(url).toContain("unread=true");
        expect(url).not.toContain("unread=false");
      });
    }
  }

  for (const source of UNREAD_FREE_SOURCES) {
    for (const target of NORMAL_TARGETS) {
      it(`从${source.name}切到${target.name}：记住的档位为 false（显示全部）时，保持 unread=false、不误翻成 unread=true`, () => {
        mocks.rememberedUnreadOnly = false;
        mocks.location = source.location;
        mocks.search = source.search;

        const { result } = renderHook(() => useSelection(), { wrapper });
        act(() => {
          target.call(result.current);
        });

        const url = mocks.navigate.mock.calls[0]?.[0] as string;
        expect(url).toContain("unread=false");
        expect(url).not.toContain("unread=true");
      });
    }
  }

  it("从收藏视图切到「全部」：地址栏未读档位是记住的 true，不带 unread=false", () => {
    mocks.location = "/favorites";
    mocks.search = "?type=social&unread=false";

    const { result } = renderHook(() => useSelection(), { wrapper });
    act(() => {
      result.current.selectAll();
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("unread=true");
    expect(url).not.toContain("unread=false");
    expect(url).toContain("type=social");
  });

  it("记住的档位为 false 时，从收藏切回普通视图保持 unread=false（不误翻成未读）", () => {
    mocks.rememberedUnreadOnly = false;
    mocks.location = "/favorites";
    mocks.search = "?type=social&unread=false";

    const { result } = renderHook(() => useSelection(), { wrapper });
    act(() => {
      result.current.selectAll();
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("unread=false");
    expect(url).not.toContain("unread=true");
  });

  it("普通视图内部切换订阅仍沿用当前未读档位（既有行为不变）", () => {
    mocks.location = "/all";
    mocks.search = "?type=social&unread=true";

    const { result } = renderHook(() => useSelection(), { wrapper });
    act(() => {
      result.current.selectFeed("feed-1", { replace: true });
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("unread=true");
    expect(url).not.toContain("unread=false");
  });

  it("进入收藏视图仍显式写 unread=false（收藏列表自身不被未读筛选）", () => {
    mocks.location = "/all";
    mocks.search = "?type=social&unread=true";

    const { result } = renderHook(() => useSelection(), { wrapper });
    act(() => {
      result.current.selectFavorites({ replace: true });
    });

    const url = mocks.navigate.mock.calls[0]?.[0] as string;
    expect(url).toContain("/favorites");
    expect(url).toContain("unread=false");
  });
});


describe("星标入口返回记忆（审查 P3-1）", () => {
  it("记住进入前的内容类型，星标页里切换了类型也能原样回去", () => {
    const snapshot = createStarredReturnSnapshot(
      { type: "feed", feedId: "f1" },
      "article",
    );
    expect(resolveStarredRestoreTarget(snapshot, "video")).toEqual({
      action: "feed",
      feedId: "f1",
      contentType: "article",
    });
  });

  it("文件夹 / 收藏 / 全部 / 无记忆兜底各自回正确目标", () => {
    expect(
      resolveStarredRestoreTarget(
        createStarredReturnSnapshot({ type: "folder", folderId: "d1" }, "social"),
        "video",
      ),
    ).toEqual({ action: "folder", folderId: "d1", contentType: "social" });
    expect(
      resolveStarredRestoreTarget(
        createStarredReturnSnapshot({ type: "favorites" }, "article"),
        "video",
      ),
    ).toEqual({ action: "favorites" });
    expect(
      resolveStarredRestoreTarget(
        createStarredReturnSnapshot({ type: "all" }, "notification"),
        "video",
      ),
    ).toEqual({ action: "all", contentType: "notification" });
    expect(resolveStarredRestoreTarget(null, "podcast")).toEqual({
      action: "all",
      contentType: "podcast",
    });
  });
});

describe("全部标为已读请求体与列表同口径（审查 P1-1 / P2-5）", () => {
  const emptyStore = { viewId: null, scopeKey: null, mutedOnly: false };

  it("星标「只当前视图」：带 starredOnly + contentType，不误标普通未读", () => {
    expect(
      buildMarkAllReadParams(
        { type: "starred", viewOnly: true },
        "article",
        emptyStore,
      ),
    ).toEqual({ starredOnly: true, contentType: "article" });
  });

  it("星标「全部星标」：只带 starredOnly，不带类型", () => {
    expect(
      buildMarkAllReadParams(
        { type: "starred", viewOnly: false },
        "recommended",
        emptyStore,
      ),
    ).toEqual({ starredOnly: true });
  });

  it("保存筛选视图：当前作用域匹配时带 viewId，切换类型后不带", () => {
    expect(
      buildMarkAllReadParams({ type: "all" }, "article", {
        viewId: "42",
        scopeKey: "all:article",
        mutedOnly: false,
      }),
    ).toEqual({ contentType: "article", viewId: "42" });
    expect(
      buildMarkAllReadParams({ type: "all" }, "social", {
        viewId: "42",
        scopeKey: "all:article",
        mutedOnly: false,
      }),
    ).toEqual({ contentType: "social" });
  });

  it("已静音回看：只带 mutedOnly，不带 contentType，也不叠加 viewId", () => {
    expect(
      buildMarkAllReadParams({ type: "all" }, "article", {
        viewId: "42",
        scopeKey: "all:article",
        mutedOnly: true,
      }),
    ).toEqual({ mutedOnly: true });
  });

  it("视频/图片/播客列表不读已静音 store：星标/全部仍按列表自身口径", () => {
    expect(
      buildMarkAllReadParams({ type: "all" }, "video", {
        viewId: "42",
        scopeKey: "all:video",
        mutedOnly: true,
      }),
    ).toEqual({ contentType: "video" });
  });

  it("普通订阅 / 文件夹照旧", () => {
    expect(
      buildMarkAllReadParams({ type: "feed", feedId: "f1" }, "article", emptyStore),
    ).toEqual({ feedId: "f1" });
    expect(
      buildMarkAllReadParams({ type: "folder", folderId: "d1" }, "article", emptyStore),
    ).toEqual({ folderId: "d1", contentType: "article" });
  });
});
