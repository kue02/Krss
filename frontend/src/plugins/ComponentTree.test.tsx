import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ComponentTree, ListItemView } from "./ComponentTree";
import type { ComponentNode, TextContext } from "./areas";
import type { ResolvedRowAction } from "./ComponentTree";

/** react-aria 的 `onPress` 认「按下 → 松开 → click」这一串，单发 click 不算。 */
function press(element: Element) {
  fireEvent.mouseDown(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

const ctx: TextContext = {
  dictionaries: { demo: { zh: { title: "标题", sub: "副标题" } } },
  plugin: "demo",
  lang: "zh",
};

const node = (
  type: string,
  props: Record<string, unknown> = {},
  children?: ComponentNode[],
): ComponentNode => ({ type, props, ...(children ? { children } : {}) });

describe("ComponentTree", () => {
  it("list / list-item：标题、副标题、徽标都走插件字典", () => {
    render(
      <ComponentTree
        ctx={ctx}
        nodes={[
          node("list", {}, [
            node("list-item", {
              title: { $t: "title" },
              subtitle: { $t: "sub" },
              badge: "正常",
              badgeTone: "success",
            }),
          ]),
        ]}
      />,
    );

    expect(screen.getByText("标题")).toBeTruthy();
    expect(screen.getByText("副标题")).toBeTruthy();
    expect(screen.getByText("正常")).toBeTruthy();
  });

  it("插件传 HTML 一律不渲染：标签当字面文本，也不会生成对应元素", () => {
    const { container } = render(
      <ComponentTree
        ctx={ctx}
        nodes={[node("list-item", { title: "<b>粗体</b>", subtitle: "<img src=x onerror=alert(1)>" })]}
      />,
    );

    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<b>粗体</b>")).toBeTruthy();
  });

  it("白名单之外的节点类型不渲染任何东西", () => {
    const { container } = render(
      <ComponentTree
        ctx={ctx}
        nodes={[node("html", { content: "<p>插件想直接塞 HTML</p>" }), node("script", {})]}
      />,
    );

    expect(container.textContent).toBe("");
    expect(container.querySelector("p, b, img, ul, span, svg")).toBeNull();
  });

  it("image：只画安全来源；http 外链与脚本协议整块不渲染", () => {
    const { container, rerender } = render(
      <ComponentTree ctx={ctx} nodes={[node("image", { src: "/api/plugins/demo/assets/a.png", alt: "图" })]} />,
    );
    expect(container.querySelector('img[data-slot="plugin-image"]')).not.toBeNull();

    rerender(<ComponentTree ctx={ctx} nodes={[node("image", { src: "http://example.com/a.png" })]} />);
    expect(container.querySelector("img")).toBeNull();

    rerender(<ComponentTree ctx={ctx} nodes={[node("image", { src: "javascript:alert(1)" })]} />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("skeleton：行数按插件给的值，并封顶", () => {
    const { container } = render(<ComponentTree ctx={ctx} nodes={[node("skeleton", { rows: 4 })]} />);
    const root = container.querySelector('[data-slot="plugin-skeleton"]');
    expect(root?.childElementCount).toBe(4);

    const capped = render(<ComponentTree ctx={ctx} nodes={[node("skeleton", { rows: 999 })]} />);
    expect(
      capped.container.querySelector('[data-slot="plugin-skeleton"]')?.childElementCount,
    ).toBe(10);
  });

  it("empty / alert / spinner / chip 各画各的", () => {
    render(
      <ComponentTree
        ctx={ctx}
        nodes={[
          node("empty", { title: "没有结果", description: "换个词试试", icon: "inbox" }),
          node("alert", { tone: "warning", title: "注意", description: "有 1 个订阅源超时" }),
          node("spinner", { label: "加载中" }),
          node("chip", { text: "新", tone: "info" }),
        ]}
      />,
    );

    expect(screen.getByText("没有结果")).toBeTruthy();
    expect(screen.getByText("有 1 个订阅源超时")).toBeTruthy();
    expect(document.querySelector('[data-slot="plugin-spinner"]')).not.toBeNull();
    expect(screen.getByText("加载中")).toBeTruthy();
    expect(screen.getByText("新")).toBeTruthy();
  });

  it("search：输入值交给宿主（受控），同树的 list 按它本地过滤", async () => {
    function Host() {
      const [values, setValues] = useState<Record<string, string>>({});
      return (
        <ComponentTree
          ctx={ctx}
          nodes={[
            node("search", { key: "q", placeholder: "搜索" }),
            node("list", {}, [
              node("list-item", { title: "订阅源 A" }),
              node("list-item", { title: "订阅源 B" }),
            ]),
          ]}
          values={values}
          onFieldChange={(key, value) => setValues({ [key]: value })}
        />
      );
    }

    render(<Host />);
    expect(screen.getAllByText(/订阅源/)).toHaveLength(2);

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "B" } });
    expect(screen.getAllByText(/订阅源/)).toHaveLength(1);
    expect(screen.getByText("订阅源 B")).toBeTruthy();
  });

  it("规模上限：超深 / 超多的节点不渲染", () => {
    let deep: ComponentNode = node("list-item", { title: "最底层" });
    for (let i = 0; i < 12; i += 1) deep = node("list", {}, [deep]);
    const { container } = render(<ComponentTree ctx={ctx} nodes={[deep]} />);
    expect(screen.queryByText("最底层")).toBeNull();
    expect(container.querySelector('[data-slot="plugin-list"]')).toBeNull();
  });
});

describe("ListItemView", () => {
  const actions: ResolvedRowAction[] = [
    { id: "probe", label: "探测", icon: "refresh", style: "default" },
    { id: "details", label: "详情", style: "primary", disabled: true },
  ];

  it("行内按钮：点了把动作交给宿主；禁用的点不动", async () => {
    const onAction = vi.fn();
    render(<ListItemView title="订阅源 A" actions={actions} onAction={onAction} />);

    press(screen.getByRole("button", { name: "探测" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith(actions[0]);

    press(screen.getByRole("button", { name: "详情" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("头像来源不安全时不画头像（不让插件借浏览器发请求）", () => {
    const { container } = render(<ListItemView title="订阅源 A" avatar="http://example.com/a.png" />);
    expect(container.querySelector("img")).toBeNull();
  });
});
