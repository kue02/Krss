import { describe, expect, it } from "vitest";
import {
  feedBadgeOverridesEqual,
  resolveFeedBadgeLayers,
} from "./feed-badges";
import type { PluginMeta } from "@/plugins/types";

const t = (key: string) => key;

const plugin = (badges: PluginMeta["badges"]): PluginMeta => ({
  id: "gh",
  name: "GitHub",
  description: "GitHub 插件",
  version: "1.0.0",
  builtin: false,
  transport: "http",
  enabled: true,
  icon: "github",
  actions: [],
  sections: [],
  badges,
});

describe("feedBadgeOverridesEqual", () => {
  it("visibility 键序不同也视为等价", () => {
    expect(
      feedBadgeOverridesEqual(
        { visibility: { "gh:repo": "show", view: "hide" } },
        { visibility: { view: "hide", "gh:repo": "show" } },
      ),
    ).toBe(true);
    expect(
      feedBadgeOverridesEqual(
        { visibility: { "gh:repo": "show" } },
        { visibility: { "gh:repo": "hide" } },
      ),
    ).toBe(false);
  });
});

describe("resolveFeedBadgeLayers 插件徽标", () => {
  const feed = { pluginBadges: ["gh:repo"] };

  it("插件目录未就绪时不渲染插件徽标（不暴露内部键）", () => {
    expect(resolveFeedBadgeLayers(feed, { t })).toEqual([]);
  });

  it("目录已加载但插件 / 徽标声明不存在时跳过（插件卸载后的残留键）", () => {
    expect(resolveFeedBadgeLayers(feed, { plugins: [], t })).toEqual([]);
    expect(
      resolveFeedBadgeLayers(feed, {
        plugins: [plugin([{ id: "release", label: "新版本", description: "有新版本" }])],
        t,
      }),
    ).toEqual([]);
  });

  it("找到声明时带出标题、解释与图标地址", () => {
    const layers = resolveFeedBadgeLayers(feed, {
      plugins: [
        plugin([
          {
            id: "repo",
            label: " GitHub 仓库 ",
            description: " 来自 GitHub 的仓库徽标 ",
            icon: "/api/plugin-icons/gh/badges/repo",
          },
        ]),
      ],
      t,
    });
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({
      key: "gh:repo",
      source: "plugin",
      label: "GitHub 仓库",
      description: "来自 GitHub 的仓库徽标",
      iconUrl: "/api/plugin-icons/gh/badges/repo",
    });
  });

  it("声明缺 description 时用插件名兜底，不留空说明", () => {
    const layers = resolveFeedBadgeLayers(feed, {
      plugins: [plugin([{ id: "repo", label: "GitHub 仓库" }])],
      t,
    });
    expect(layers[0]?.description).toBe("GitHub");
  });
});
