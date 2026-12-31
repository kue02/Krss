import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { FavoriteStats } from "@/types/favorites";
import { FavoriteStatsRow } from "./FavoriteStatsRow";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

const stats: FavoriteStats = {
  language: "TypeScript",
  languageColor: "#3572A5",
  hasStars: true,
  stars: 1234,
  license: "MIT",
  updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
  latestRelease: "v1.4.9",
  latestReleaseUrl: "https://github.com/kue02/krss/releases/tag/v1.4.9",
};

describe("FavoriteStatsRow · 紧凑属性行", () => {
  it("渲染语言、星标、协议、更新时间与最新版本链接，缺省字段不占位", () => {
    render(<FavoriteStatsRow stats={stats} />);
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(screen.getByText(/1\.2k|1234/)).toBeTruthy();
    expect(screen.getByText("MIT")).toBeTruthy();
    expect(screen.getByText(/favorites.stats_updated/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "v1.4.9" });
    expect(link.getAttribute("href")).toBe(
      "https://github.com/kue02/krss/releases/tag/v1.4.9",
    );
  });

  it("stats 为空或全空时不渲染", () => {
    const { container: empty } = render(<FavoriteStatsRow stats={undefined} />);
    expect(empty.firstChild).toBeNull();
    const { container: allEmpty } = render(
      <FavoriteStatsRow stats={{}} />,
    );
    expect(allEmpty.firstChild).toBeNull();
  });

  it("只有语言时只渲染语言，其余不出现", () => {
    render(<FavoriteStatsRow stats={{ language: "Go" }} />);
    expect(screen.getByText("Go")).toBeTruthy();
    expect(screen.queryByText("MIT")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("最新版本没有外链时退化为纯文本，不生成链接", () => {
    render(<FavoriteStatsRow stats={{ latestRelease: "v0.2.0" }} />);
    expect(screen.getByText("v0.2.0")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
