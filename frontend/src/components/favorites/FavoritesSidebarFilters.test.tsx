import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FavoritesSidebarFilters } from "./FavoritesSidebarFilters";
import { useFavoriteFilterStore } from "@/stores/favorite-filter-store";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

beforeEach(() => {
  useFavoriteFilterStore.setState({
    source: null,
    kind: null,
    counts: { bilibili: 6, zhihu: 8, x: 5 },
    kindCounts: { video: 7, article: 8, music: 1, other: 3 },
    total: 19,
    loaded: true,
  });
});

afterEach(() => {
  cleanup();
});

describe("FavoritesSidebarFilters 第一栏筛选", () => {
  it("展示来源与内容形态两组筛选及全局计数", () => {
    render(<FavoritesSidebarFilters />);
    const sources = screen.getAllByTestId("favorites-sidebar-source");
    expect(sources.map((el) => el.getAttribute("data-source"))).toEqual([
      "all",
      "bilibili",
      "zhihu",
      "x",
    ]);
    expect(sources[0]!.textContent).toContain("19");
    expect(sources[2]!.textContent).toContain("8");

    const kinds = screen.getAllByTestId("favorites-sidebar-kind");
    expect(kinds.map((el) => el.getAttribute("data-kind"))).toEqual([
      "all",
      "video",
      "article",
      "music",
      "other",
    ]);
    expect(kinds[1]!.textContent).toContain("7");
  });

  it("点来源或形态会更新共享筛选状态，并通知移动端收起", () => {
    const onSelectDone = vi.fn();
    render(<FavoritesSidebarFilters onSelectDone={onSelectDone} />);

    fireEvent.click(
      screen.getAllByTestId("favorites-sidebar-source")[2]!,
    );
    expect(useFavoriteFilterStore.getState().source).toBe("zhihu");
    expect(onSelectDone).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getAllByTestId("favorites-sidebar-kind")[1]!);
    expect(useFavoriteFilterStore.getState().kind).toBe("video");
    expect(onSelectDone).toHaveBeenCalledTimes(2);

    const row = screen
      .getAllByTestId("favorites-sidebar-kind")
      .find((el) => el.getAttribute("data-kind") === "video");
    expect(row?.getAttribute("data-active")).toBe("true");
    expect(row?.getAttribute("aria-pressed")).toBe("true");
  });

  it("有筛选条件时可一键重置", () => {
    useFavoriteFilterStore.setState({ source: "x", kind: "music" });
    render(<FavoritesSidebarFilters />);
    fireEvent.click(screen.getByTestId("favorites-sidebar-reset"));
    expect(useFavoriteFilterStore.getState().source).toBeNull();
    expect(useFavoriteFilterStore.getState().kind).toBeNull();
  });
});