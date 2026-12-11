import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ActionResultView } from "./action-result";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("@/stores/toast-store", () => ({ showToast: vi.fn() }));

afterEach(cleanup);

describe("PreviewResult 渲染（§4.2）", () => {
  it("第二列在没有 before/after/value 时回退到 detail，且不丢", () => {
    render(
      <ActionResultView
        plugin="rsshub"
        response={{
          kind: "preview",
          title: "预览",
          rows: [
            {
              label: "订阅",
              detail: "https://rsshub.example.com/a → https://rsshub2.example.com/a",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByText("https://rsshub.example.com/a → https://rsshub2.example.com/a"),
    ).toBeTruthy();
  });
});
