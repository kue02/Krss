import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AISettings } from "./AISettings";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/settings/tabs/MCPServersSection", () => ({
  MCPServersSection: () => null,
}));
vi.mock("@/components/settings/tabs/SpeechSettings", () => ({
  SpeechSettings: () => null,
}));

const {
  getReadingProfile,
  saveReadingProfile,
  rescoreDecisions,
  learnReadingProfile,
  clearReadingProfileLearned,
  getAISettings,
  updateAISettings,
  testAIConnection,
  listAIModels,
  scoreRecentQuality,
  getQualityHistory,
} = vi.hoisted(() => ({
  getReadingProfile: vi.fn(async () => ({
    interests: "AI",
    skip: "广告",
    learned: "",
    learnedAt: "",
  })),
  saveReadingProfile: vi.fn(async (p: { interests: string; skip: string }) => p),
  rescoreDecisions: vi.fn(async () => ({ queued: 12 })),
  learnReadingProfile: vi.fn(async () => ({
    learned: "常读：独立游戏、机械键盘",
    learnedAt: "2026-12-23T00:00:00Z",
    positive: 5,
    negative: 1,
  })),
  clearReadingProfileLearned: vi.fn(async () => ({ learned: "", learnedAt: "" })),
  getAISettings: vi.fn(async () => ({
    provider: "openai",
    apiKey: "",
    baseUrl: "",
    model: "gpt-4o-mini",
    requestOptions: {},
    summaryLanguage: "zh-CN",
    translateChannel: "google",
    translateChannels: ["google"],
    fallbackToModel: true,
    useProxy: false,
    autoTranslate: false,
    autoSummary: false,
    qualityRescoreOnFullText: true,
    rateLimit: 0,
    providers: [],
    activeProviderId: "",
  })),
  updateAISettings: vi.fn(async () => ({})),
  testAIConnection: vi.fn(async () => ({ success: true, message: "ok" })),
  listAIModels: vi.fn(async () => []),
  scoreRecentQuality: vi.fn(async () => ({})),
  getQualityHistory: vi.fn(async () => ({ items: [], total: 0 })),
}));

vi.mock("@/api", () => ({
  ApiError: class extends Error {},
  getReadingProfile,
  saveReadingProfile,
  rescoreDecisions,
  learnReadingProfile,
  clearReadingProfileLearned,
  getAISettings,
  updateAISettings,
  testAIConnection,
  listAIModels,
  scoreRecentQuality,
  getQualityHistory,
}));

function renderSettings() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AISettings />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  getReadingProfile.mockClear();
  saveReadingProfile.mockClear();
  rescoreDecisions.mockClear();
  learnReadingProfile.mockClear();
  clearReadingProfileLearned.mockClear();
});

describe("AISettings 阅读画像卡片", () => {
  it("挂载时回填两段画像文本", async () => {
    renderSettings();
    await waitFor(() => {
      expect(screen.getByDisplayValue("AI")).toBeTruthy();
    });
    expect(screen.getByDisplayValue("广告")).toBeTruthy();
  });

  it("改「想看什么」后保存，提交两段画像", async () => {
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));

    fireEvent.change(screen.getByDisplayValue("AI"), {
      target: { value: "独立游戏" },
    });
    fireEvent.click(screen.getByText("ai_settings.profile_save"));

    await waitFor(() => {
      expect(saveReadingProfile).toHaveBeenCalledWith({
        interests: "独立游戏",
        skip: "广告",
      });
    });
  });

  it("点「重新判定」后台排队并回传 queued 数", async () => {
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));

    fireEvent.click(screen.getByText("ai_settings.profile_rescore"));

    await waitFor(() => {
      expect(rescoreDecisions).toHaveBeenCalledWith(200);
    });
    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_rescore_queued")).toBeTruthy();
    });
  });

  it("点「从阅读记录学习」调用学习接口并回填学习所得", async () => {
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));

    fireEvent.click(screen.getByText("ai_settings.profile_learn"));

    await waitFor(() => {
      expect(learnReadingProfile).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByText("常读：独立游戏、机械键盘"),
      ).toBeTruthy();
    });
  });

  it("已有学习所得时，清空经二次确认后调用清空接口", async () => {
    getReadingProfile.mockResolvedValueOnce({
      interests: "AI",
      skip: "广告",
      learned: "常读：独立游戏",
      learnedAt: "2026-12-23T00:00:00Z",
    });
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));
    expect(screen.getByText("常读：独立游戏")).toBeTruthy();

    fireEvent.click(screen.getByText("ai_settings.profile_clear_learned"));
    // 二次确认弹窗里再点一次确认（toolbar 按钮与弹窗确认按钮文案相同，取后者）
    const confirmButtons = screen.getAllByText(
      "ai_settings.profile_clear_learned",
      { selector: "button" },
    );
    fireEvent.click(confirmButtons[1]!);

    await waitFor(() => {
      expect(clearReadingProfileLearned).toHaveBeenCalledTimes(1);
    });
  });
  it("学习失败时保留旧学习文本并显示错误", async () => {
    getReadingProfile.mockResolvedValueOnce({
      interests: "AI",
      skip: "广告",
      learned: "旧学习画像",
      learnedAt: "2026-12-20T00:00:00Z",
    });
    learnReadingProfile.mockRejectedValueOnce(new Error("model down"));
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));
    expect(screen.getByText("旧学习画像")).toBeTruthy();

    fireEvent.click(screen.getByText("ai_settings.profile_learn"));

    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_learn_failed")).toBeTruthy();
    });
    expect(screen.getByText("旧学习画像")).toBeTruthy();
  });

  it("清空失败时保留旧学习文本并显示错误", async () => {
    getReadingProfile.mockResolvedValueOnce({
      interests: "AI",
      skip: "广告",
      learned: "旧学习画像",
      learnedAt: "2026-12-20T00:00:00Z",
    });
    clearReadingProfileLearned.mockRejectedValueOnce(new Error("boom"));
    renderSettings();
    await waitFor(() => screen.getByDisplayValue("AI"));

    fireEvent.click(screen.getByText("ai_settings.profile_clear_learned"));
    const confirmButtons = screen.getAllByText(
      "ai_settings.profile_clear_learned",
      { selector: "button" },
    );
    fireEvent.click(confirmButtons[1]!);

    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_clear_failed")).toBeTruthy();
    });
    expect(screen.getByText("旧学习画像")).toBeTruthy();
  });
});

