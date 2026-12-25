import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FavoriteItem, FavoriteScopeProgress } from "@/types/favorites";

const mockState = vi.hoisted(() => ({
  data: null as unknown,
  loadMoreScope: vi.fn(),
  loading: false,
  showToast: vi.fn(),
  hasNextPage: false,
  fetchNextPage: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

vi.mock("@/stores/toast-store", () => ({
  showToast: mockState.showToast,
}));

vi.mock("@/hooks/useFavorites", () => ({
  useFavorites: () => ({
    data: mockState.data,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    fetchNextPage: mockState.fetchNextPage,
    hasNextPage: mockState.hasNextPage,
    isFetchingNextPage: false,
  }),
  useFavoriteStatus: () => ({
    data: {
      sources: [
        {
          source: "bilibili",
          name: "B站",
          configured: true,
          count: 20,
          supportsQrLogin: true,
          supportsPublic: true,
          cookieCount: 1,
          publicCount: 0,
        },
      ],
    },
  }),
  useLoadMoreFavoriteScope: () => ({
    mutateAsync: mockState.loadMoreScope,
    isPending: mockState.loading,
  }),
  useSyncFavorites: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { FavoritesList } from "./FavoritesList";
import { useFavoriteFilterStore } from "@/stores/favorite-filter-store";

function makeItems(count: number): FavoriteItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    source: "bilibili",
    sourceItemId: `BV1${index}`,
    title: `猫猫视频 ${index + 1}`,
    url: `https://www.bilibili.com/video/BV1${index}`,
    author: "UP主",
    folder: "猫猫",
    kind: "video",
    kindSource: "auto",
    savedAt: "2026-12-25T00:00:00Z",
  }));
}

function makeScope(
  overrides: Partial<FavoriteScopeProgress> = {},
): FavoriteScopeProgress {
  return {
    id: "101",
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

function setQuery(scope: FavoriteScopeProgress | undefined, items = makeItems(20)) {
  mockState.data = {
    pages: [
      {
        items,
        total: items.length,
        counts: { bilibili: items.length },
        kindCounts: { video: items.length },
        folders: [{ source: "bilibili", folder: "猫猫", count: items.length }],
        scopes: scope ? [scope] : [],
      },
    ],
  };
}

type ObserverEntry = { callback: IntersectionObserverCallback; targets: Element[] };
const scrollObservers: ObserverEntry[] = [];

function triggerIntersection(target: Element, isIntersecting: boolean) {
  for (const observer of scrollObservers) {
    if (!observer.targets.includes(target)) continue;
    observer.callback(
      [
        {
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
        } as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
  }
}

beforeEach(() => {
  scrollObservers.length = 0;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      callback: IntersectionObserverCallback;
      targets: Element[] = [];
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.targets.push(target);
        scrollObservers.push({ callback: this.callback, targets: this.targets });
      }
      unobserve(target: Element) {
        this.targets = this.targets.filter((item) => item !== target);
      }
      disconnect() {
        this.targets = [];
      }
    },
  );
  mockState.loadMoreScope.mockReset();
  mockState.loadMoreScope.mockResolvedValue({
    scope: makeScope({ loaded: 40 }),
    added: 20,
    updated: 0,
    remaining: 5,
  });
  mockState.loading = false;
  mockState.showToast.mockReset();
  mockState.hasNextPage = false;
  mockState.fetchNextPage.mockReset();
  scrollObservers.length = 0;
  useFavoriteFilterStore.setState({
    source: "bilibili",
    account: null,
    folder: { source: "bilibili", folder: "猫猫" },
    scopeAutoLoadKey: "bilibili:猫猫",
    kind: null,
    folders: [],
    scopes: [],
    counts: {},
    kindCounts: {},
    accountsBySource: {},
    total: 0,
    loaded: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FavoritesList 渐进式加载", () => {
  it("选中还有更多的收藏夹时自动续拉一页，只自动一次，之后可手动继续", async () => {
    setQuery(makeScope());
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);
    });
    expect(mockState.loadMoreScope).toHaveBeenCalledWith("101");
    expect(mockState.showToast).toHaveBeenCalledWith(
      expect.stringContaining("favorites.scope_loaded"),
    );

    const button = screen.getByTestId("favorites-scope-load-button");
    fireEvent.click(button);
    await waitFor(() => {
      expect(mockState.loadMoreScope).toHaveBeenCalledTimes(2);
    });
  });

  it("列表重挂载（如移动/桌面断点切换）不会对同一收藏夹再次自动续拉", async () => {
    setQuery(makeScope());
    const first = render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    expect(useFavoriteFilterStore.getState().scopeAutoLoadKey).toBeNull();
    first.unmount();

    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
        isMobile
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);
  });

  it("列表底部显示 已加载/共 条数与继续加载按钮", () => {
    setQuery(makeScope());
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    const loader = screen.getByTestId("favorites-scope-loader");
    expect(loader.textContent).toContain("favorites.scope_progress");
    expect(loader.textContent).toContain('"loaded":20');
    expect(loader.textContent).toContain('"total":45');
    expect(screen.getByTestId("favorites-scope-load-button").textContent).toContain(
      "favorites.scope_load_more",
    );
  });

  it("平台冷却中不自动拉取也不显示按钮，只提示冷却", () => {
    setQuery(
      makeScope({
        cooldownUntil: new Date(Date.now() + 5 * 60_000).toISOString(),
        lastError: "平台风控中",
      }),
    );
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    expect(screen.getByTestId("favorites-scope-cooldown").textContent).toContain(
      "favorites.scope_cooldown",
    );
    expect(screen.queryByTestId("favorites-scope-load-button")).toBeNull();
    expect(mockState.loadMoreScope).not.toHaveBeenCalled();
  });

  it("本地列表还有下一页时加载更多 CTA 未挂载，本地翻完出现后滚到底应自动续拉一页", async () => {
    mockState.hasNextPage = true;
    setQuery(makeScope());
    const view = render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("favorites-scope-loader")).toBeNull();
    mockState.hasNextPage = false;
    view.rerender(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    const loader = screen.getByTestId("favorites-scope-loader");
    // 选择收藏夹时已经自动拉过一页（20→40），这里验证滚动触发的是再次续拉。
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    expect(scrollObservers.some((item) => item.targets.includes(loader))).toBe(true);
    fireEvent.wheel(window);
    triggerIntersection(loader, true);
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(2));
    // 滚动锚定触发的普通 scroll 事件不会重新武装自动续拉；未发生新的用户滚动时不重复拉取。
    fireEvent.scroll(window);
    triggerIntersection(loader, true);
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(2);
  });

  it("点击按钮或指针落在按钮上不会武装滚轮自动续拉", async () => {
    setQuery(makeScope());
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    const loader = screen.getByTestId("favorites-scope-loader");
    const button = screen.getByTestId("favorites-scope-load-button");
    fireEvent.pointerDown(button);
    triggerIntersection(loader, true);
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);
  });

  it("续拉进行中忽略滚轮，避免加载期间多余的滚动在挂载观察器后立刻多拉一页", async () => {
    let resolveLoad: (value: unknown) => void = () => {};
    mockState.loadMoreScope.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    );
    setQuery(makeScope());
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    const loader = screen.getByTestId("favorites-scope-loader");
    fireEvent.wheel(window);
    triggerIntersection(loader, true);
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveLoad({
        scope: makeScope({ loaded: 40 }),
        added: 20,
        updated: 0,
        remaining: 5,
      });
    });
    await waitFor(() =>
      expect(mockState.showToast).toHaveBeenCalledWith(
        expect.stringContaining("favorites.scope_loaded"),
      ),
    );
    triggerIntersection(loader, true);
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);
  });

  it("子合集同步产生告警时展示本地化提示，不透传后端中文", async () => {
    setQuery(makeScope());
    mockState.loadMoreScope.mockResolvedValueOnce({
      scope: makeScope({ loaded: 40 }),
      added: 0,
      updated: 0,
      remaining: 5,
      warnings: ["合集「合集一」：平台接口失败"],
    });
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(mockState.showToast).toHaveBeenCalledWith(
        "favorites.scope_partial_warning",
      );
    });
  });

  it("续拉失败返回 429 冷却时提示本地化冷却文案，不透传后端中文 message", async () => {
    setQuery(makeScope());
    mockState.loadMoreScope.mockRejectedValueOnce(
      new Error("收藏同步冷却中：平台风控冷却中，约 7 分钟后可重试"),
    );
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(mockState.showToast).toHaveBeenCalledWith(
        expect.stringContaining("favorites.scope_cooldown"),
      );
    });
    const toastText = String(mockState.showToast.mock.calls[0]?.[0] ?? "");
    expect(toastText).toContain('"minutes":7');
    expect(toastText).not.toContain("平台风控冷却中");
  });

  it("筛选后本地为空但范围还有下一页时，空态里也提供继续加载按钮", async () => {
    setQuery(makeScope(), []);
    mockState.loadMoreScope.mockResolvedValue({
      scope: makeScope({ loaded: 40 }),
      added: 0,
      updated: 0,
      remaining: 5,
    });
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("favorites-empty")).toBeTruthy();
    const button = screen.getByTestId("favorites-scope-load-button");
    fireEvent.click(button);
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(2));
  });

  it("续拉进行中切换收藏夹不并发重复请求，结束后再拉新选中的收藏夹", async () => {
    setQuery(makeScope());
    const view = render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1));
    expect(mockState.loadMoreScope).toHaveBeenLastCalledWith("101");

    mockState.loading = true;
    view.rerender(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("favorites-scope-load-button"));
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);

    setQuery(makeScope({ id: "202", folder: "F1", title: "F1" }));
    useFavoriteFilterStore.getState().setFolder({ source: "bilibili", folder: "F1" });
    view.rerender(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockState.loadMoreScope).toHaveBeenCalledTimes(1);

    mockState.loading = false;
    view.rerender(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    await waitFor(() => expect(mockState.loadMoreScope).toHaveBeenCalledTimes(2));
    expect(mockState.loadMoreScope).toHaveBeenLastCalledWith("202");
  });

  it("知乎赞同的子类型行显示范围已加载条数而不是子类型本地条数配跨类型分母", () => {
    useFavoriteFilterStore.getState().setFolder({
      source: "zhihu",
      folder: "赞同的回答",
    });
    setQuery(
      makeScope({
        source: "zhihu",
        kind: "zhihu_voted",
        folder: "赞同",
        title: "赞同",
        loaded: 12,
        total: 40,
      }),
      makeItems(5).map((item) => ({ ...item, source: "zhihu" as const })),
    );
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    const loader = screen.getByTestId("favorites-scope-loader");
    expect(loader.textContent).toContain("favorites.scope_loaded_count");
    expect(loader.textContent).toContain('"loaded":12');
    expect(loader.textContent).not.toContain("scope_progress");
  });

  it("未选具体收藏夹时底部提示去左侧收藏夹继续加载，不显示操作按钮", () => {
    useFavoriteFilterStore.getState().setFolder(null);
    setQuery(makeScope());
    render(
      <FavoritesList
        selectedFavoriteId={null}
        onSelectFavorite={vi.fn()}
        onOpenSources={vi.fn()}
      />,
    );
    const hint = screen.getByTestId("favorites-scope-hint");
    expect(hint.textContent).toContain("favorites.scope_remaining_hint");
    expect(hint.textContent).toContain('"count":25');
    expect(screen.queryByTestId("favorites-scope-load-button")).toBeNull();
    expect(mockState.loadMoreScope).not.toHaveBeenCalled();
  });
});