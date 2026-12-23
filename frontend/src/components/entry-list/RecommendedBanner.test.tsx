import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RecommendedBanner } from "./RecommendedBanner";
import { rescoreDecisions } from "@/api";

vi.mock("@/api", () => ({
  rescoreDecisions: vi.fn(async () => ({ queued: 0 })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const openWithTab = vi.fn();
vi.mock("@/stores/settings-modal-store", () => ({
  useSettingsModalStore: (selector: (state: unknown) => unknown) =>
    selector({ openWithTab }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  try {
    sessionStorage.clear();
  } catch {
    // 隐私模式下 sessionStorage 不可用，忽略。
  }
});

describe("RecommendedBanner", () => {
  it("画像为空：冷启动引导 + 基础排序标注，链接打开 AI 设置页", () => {
    render(
      <RecommendedBanner
        recommendation={{
          decided: 0,
          candidateTotal: 0,
          total: 0,
          profileEmpty: true,
          basic: true,
        }}
      />,
    );
    expect(screen.getByText("recommended.banner_coldstart")).toBeTruthy();
    expect(screen.getByText("recommended.banner_basic")).toBeTruthy();

    fireEvent.click(screen.getByText("recommended.banner_profile_link"));
    expect(openWithTab).toHaveBeenCalledWith("ai");
  });

  it("画像已配但尚未判定：显示正在判定，且本会话只自动重判一次", () => {
    render(
      <RecommendedBanner
        recommendation={{
          decided: 0,
          candidateTotal: 10,
          total: 10,
          profileEmpty: false,
          basic: false,
        }}
      />,
    );
    expect(screen.getByText("recommended.banner_judging")).toBeTruthy();
    waitFor(() => expect(rescoreDecisions).toHaveBeenCalledTimes(1));
  });

  it("已判定：展示已判定 decided/total，链接打开 AI 设置页", () => {
    render(
      <RecommendedBanner
        recommendation={{
          decided: 5,
          candidateTotal: 10,
          total: 10,
          profileEmpty: false,
          basic: false,
        }}
      />,
    );
    expect(
      screen.getByText(
        "recommended.banner_ranked",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("recommended.banner_profile_link"));
    expect(openWithTab).toHaveBeenCalledWith("ai");
  });
});
