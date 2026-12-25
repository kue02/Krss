import { beforeEach, describe, expect, it } from "vitest";
import { useFavoriteFilterStore } from "./favorite-filter-store";

const folders = [
  { source: "bilibili" as const, folder: "猫猫", count: 2 },
  { source: "zhihu" as const, folder: "赞同的回答", count: 1 },
];

beforeEach(() => {
  useFavoriteFilterStore.setState({
    source: null,
    account: null,
    folder: null,
    kind: null,
    accountsBySource: {},
    folders: [],
    counts: {},
    kindCounts: {},
    total: 0,
    loaded: false,
  });
});

describe("useFavoriteFilterStore 收藏夹筛选", () => {
  it("选择收藏夹会自动对齐来源，切来源/账号会清掉收藏夹", () => {
    const store = useFavoriteFilterStore.getState();
    store.setFolder({ source: "zhihu", folder: "赞同的回答" });
    expect(useFavoriteFilterStore.getState().source).toBe("zhihu");
    expect(useFavoriteFilterStore.getState().folder).toEqual({
      source: "zhihu",
      folder: "赞同的回答",
    });

    useFavoriteFilterStore.getState().setAccount("ck_z1");
    expect(useFavoriteFilterStore.getState().account).toBe("ck_z1");
    expect(useFavoriteFilterStore.getState().folder).toBeNull();

    useFavoriteFilterStore.getState().setFolder({ source: "zhihu", folder: "赞同的回答" });
    useFavoriteFilterStore.getState().setSource("bilibili");
    expect(useFavoriteFilterStore.getState().folder).toBeNull();
    expect(useFavoriteFilterStore.getState().account).toBeNull();
  });

  it("列表响应写回收藏夹分组与全局计数", () => {
    useFavoriteFilterStore.getState().setCounts({
      counts: { bilibili: 2, zhihu: 1 },
      kindCounts: { video: 2 },
      folders,
      total: 3,
    });
    const state = useFavoriteFilterStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.total).toBe(3);
    expect(state.folders).toEqual(folders);
    expect(state.kindCounts).toEqual({ video: 2 });
  });
});