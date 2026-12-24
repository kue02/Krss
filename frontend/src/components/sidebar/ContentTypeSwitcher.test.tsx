import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { ContentTypeSwitcher } from "./ContentTypeSwitcher";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("m3-ripple", () => ({
  Ripple: () => null,
}));

const COUNTS = {
  article: 236,
  social: 533,
  picture: 0,
  video: 40,
  podcast: 0,
  notification: 1114,
};

function renderSwitcher(overrides: { favoritesActive?: boolean } = {}) {
  const onSelect = vi.fn();
  const onSelectFavorites = vi.fn();
  render(
    <ContentTypeSwitcher
      contentType="article"
      counts={COUNTS}
      onSelect={onSelect}
      visibleContentTypes={["article", "social"]}
      favoritesCount={19}
      favoritesActive={overrides.favoritesActive ?? false}
      onSelectFavorites={onSelectFavorites}
    />,
  );
  return { onSelect, onSelectFavorites };
}

afterEach(() => {
  cleanup();
});

describe("ContentTypeSwitcher 收藏入口", () => {
  it("收藏与内容类型在同一个分段胶囊里，是平等的一项", () => {
    const { onSelectFavorites } = renderSwitcher({ favoritesActive: true });
    const builtin = screen.getByTestId("view-switcher-builtin");
    const favorite = within(builtin).getByTestId("view-switcher-favorites");
    expect(favorite.getAttribute("data-active")).toBe("true");
    expect(within(builtin).getAllByRole("button")).toHaveLength(3);

    favorite.click();
    expect(onSelectFavorites).toHaveBeenCalledTimes(1);
  });

  it("停在收藏时不再把之前的内容类型高亮成当前项", () => {
    renderSwitcher({ favoritesActive: true });
    const builtin = screen.getByTestId("view-switcher-builtin");
    const buttons = within(builtin).getAllByRole("button");
    const article = buttons[0]!;
    expect(article.className).not.toContain("bg-card");
  });

  it("不在收藏时仍正常高亮内容类型", () => {
    renderSwitcher({ favoritesActive: false });
    const builtin = screen.getByTestId("view-switcher-builtin");
    const buttons = within(builtin).getAllByRole("button");
    expect(buttons[0]!.className).toContain("bg-card");
    expect(within(builtin).getByTestId("view-switcher-favorites").getAttribute("data-active")).toBe("false");
  });
});