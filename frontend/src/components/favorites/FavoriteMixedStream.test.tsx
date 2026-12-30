import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { FavoriteItem, FavoriteKind } from "@/types/favorites";
import { FavoriteMixedStream } from "./FavoriteMixedStream";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

function makeItem(id: string, kind: FavoriteKind, extra?: Partial<FavoriteItem>): FavoriteItem {
  return {
    id,
    source: "bilibili",
    sourceItemId: `s-${id}`,
    title: `title-${id}`,
    url: `https://example.com/${id}`,
    author: `author-${id}`,
    kind,
    kindSource: "auto",
    savedAt: new Date().toISOString(),
    ...extra,
  };
}

describe("FavoriteMixedStream · 混合布局", () => {
  it("按 kind 渲染每张卡片（data-kind），点卡片回调 onSelectFavorite", () => {
    const items = [
      makeItem("1", "video", { coverUrl: "https://img/1.jpg" }),
      makeItem("2", "picture", { coverUrl: "https://img/2.jpg" }),
      makeItem("3", "article", { summary: "摘要", coverUrl: "https://img/3.jpg" }),
      makeItem("4", "podcast"),
      makeItem("5", "social", { summary: "纯文本正文" }),
      makeItem("6", "notification"),
      makeItem("7", "other"),
    ];
    const onSelectFavorite = vi.fn();
    render(
      <FavoriteMixedStream
        items={items}
        selectedFavoriteId={null}
        onSelectFavorite={onSelectFavorite}
      />,
    );

    const cards = screen.getAllByTestId("favorite-mixed-card");
    expect(cards).toHaveLength(7);
    expect(cards.map((el) => el.getAttribute("data-kind"))).toEqual([
      "video",
      "picture",
      "article",
      "podcast",
      "social",
      "notification",
      "other",
    ]);

    fireEvent.click(cards[1]!);
    expect(onSelectFavorite).toHaveBeenCalledWith("2");
  });

  it("选中项带 data-selected 标记", () => {
    const items = [makeItem("1", "article"), makeItem("2", "article")];
    render(
      <FavoriteMixedStream
        items={items}
        selectedFavoriteId="2"
        onSelectFavorite={vi.fn()}
      />,
    );
    const cards = screen.getAllByTestId("favorite-mixed-card");
    expect(cards[0]!.getAttribute("data-selected")).toBeNull();
    expect(cards[1]!.getAttribute("data-selected")).toBe("true");
  });
});
