import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { pluginIcon } from "./plugin-icon";
import { PLUGIN_ICONS, isPluginIconName } from "./icon-names";

describe("pluginIcon 图标映射", () => {
  it("PLUGIN_ICONS 全量白名单名字都能解析出组件", () => {
    for (const name of Object.keys(PLUGIN_ICONS)) {
      const Icon = pluginIcon(name);
      expect(Icon).toBe(PLUGIN_ICONS[name as keyof typeof PLUGIN_ICONS]);
      const { container, unmount } = render(<Icon />);
      expect(container.querySelector("svg")).not.toBeNull();
      unmount();
    }
  });

  it("network / globe / server 命中白名单对应图标，而不是回落 Puzzle", () => {
    for (const name of ["network", "globe", "server"]) {
      expect(isPluginIconName(name)).toBe(true);
      expect(pluginIcon(name)).toBe(PLUGIN_ICONS[name as keyof typeof PLUGIN_ICONS]);
      expect(pluginIcon(name)).not.toBe(PLUGIN_ICONS.puzzle);
    }
  });

  it("历史别名 rss-icon / youtube 走回退链命中规范图标", () => {
    expect(pluginIcon("rss-icon")).toBe(PLUGIN_ICONS.rss);
    expect(pluginIcon("youtube")).toBe(PLUGIN_ICONS["monitor-play"]);
  });

  it("未知名字与空值回落 Puzzle", () => {
    expect(pluginIcon("does-not-exist")).toBe(PLUGIN_ICONS.puzzle);
    expect(pluginIcon(undefined)).toBe(PLUGIN_ICONS.puzzle);
    expect(pluginIcon("")).toBe(PLUGIN_ICONS.puzzle);
  });

  it("历史别名不与白名单规范名冲突（别名本身不在白名单里）", () => {
    expect(isPluginIconName("rss-icon")).toBe(false);
    expect(isPluginIconName("youtube")).toBe(false);
  });
});
