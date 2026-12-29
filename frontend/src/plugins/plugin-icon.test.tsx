import { describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { PluginLogo, isPluginIconURL } from "./plugin-icon";

describe("PluginLogo 插件图标", () => {
  it("有插件自带图标地址时渲染 img", () => {
    expect(isPluginIconURL("/api/plugin-icons/githubavatar")).toBe(true);
    const { container } = render(
      <PluginLogo icon="/api/plugin-icons/githubavatar" className="size-4" />,
    );
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("/api/plugin-icons/githubavatar");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("没有图标、空值或旧图标名一律渲染统一默认图标", () => {
    for (const icon of [undefined, "", "does-not-exist", "youtube", "rss"]) {
      const { container, unmount } = render(<PluginLogo icon={icon} className="size-4" />);
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector("svg")).not.toBeNull();
      unmount();
    }
  });

  it("图片加载失败时回退统一默认图标", () => {
    const { container } = render(<PluginLogo icon="/api/plugin-icons/broken" />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
