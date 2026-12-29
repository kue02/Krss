import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CommentAuthor } from "./CommentAuthor";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function renderAuthor(author: Parameters<typeof CommentAuthor>[0]["author"]) {
  return render(
    <TooltipProvider>
      <CommentAuthor author={author} />
    </TooltipProvider>,
  );
}

describe("CommentAuthor 作者链接", () => {
  it("profileUrl 合法时头像与名字包成新标签外链", () => {
    renderAuthor({
      name: "Alice",
      profileUrl: "https://example.com/u/alice",
      avatarUrl: "https://example.com/a.png",
    });
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("https://example.com/u/alice");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("Alice");
    const img = link.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(img?.getAttribute("loading")).toBe("lazy");
  });

  it("无 profileUrl 时不可点（静态 span，无链接）", () => {
    renderAuthor({ name: "Bob" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Bob")).not.toBeNull();
  });

  it("javascript: 协议 profileUrl 被拒绝，不渲染链接", () => {
    renderAuthor({ name: "Eve", profileUrl: "javascript:alert(1)" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Eve")).not.toBeNull();
  });

  it("data: 协议头像 URL 被拒绝，不塞进 img", () => {
    const { container } = renderAuthor({
      name: "Mallory",
      avatarUrl: "data:text/html,<script>x</script>",
    });
    expect(container.querySelector("img")).toBeNull();
  });
});
