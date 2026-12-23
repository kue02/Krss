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
  getAISettings,
  updateAISettings,
  testAIConnection,
  listAIModels,
  scoreRecentQuality,
  getQualityHistory,
} = vi.hoisted(() => ({
  getReadingProfile: vi.fn(async () => ({ interests: "AI", skip: "广告" })),
  saveReadingProfile: vi.fn(async (p: { interests: string; skip: string }) => p),
  rescoreDecisions: vi.fn(async () => ({ queued: 12 })),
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
});
