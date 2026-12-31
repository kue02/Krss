import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RecommendSettings } from "./RecommendSettings";
import {
  EntryDiagnosisSection,
  MemoryProviderSection,
} from "./RecommendAdvancedSections";
import type { MemoryStatus } from "@/types/api";

const hoisted = vi.hoisted(() => ({
  getRecommendPreferences: vi.fn(async () => ({ explorationLevel: "standard" })),
  updateRecommendPreferences: vi.fn(async (p: { explorationLevel: string }) => p),
  getReadingProfile: vi.fn(async () => ({
    learned: "想看：\n- AI 编程",
    learnedAt: "2026-12-31T00:00:00Z",
    shortTerm: "最近多读了播客",
    shortTermAt: "2026-12-31T01:00:00Z",
  })),
  learnReadingProfile: vi.fn(async () => ({
    learned: "重建后的画像",
    learnedAt: "2026-12-31T02:00:00Z",
  })),
  clearReadingProfileLearned: vi.fn(async () => undefined),
  listRecommendConstraints: vi.fn(async () => ({
    items: [
      { id: 1, dimension: "author", value: "author-key", label: "某作者" },
      { id: "c2", dimension: "tag", value: "12", label: "营销推广" },
    ],
  })),
  deleteRecommendConstraint: vi.fn(async () => ({ revoked: true })),
  diagnoseRecommendEntry: vi.fn(async () => ({
    entryId: "e1",
    entryTitle: "某篇文章",
    entryAuthor: "某作者",
    entryTags: ["独立游戏", "测评"],
    recommended: false,
    position: undefined,
    score: 0.42,
    reasons: [{ type: "interest", label: "兴趣匹配", impact: "+" }],
    trace: [{ key: "interest", label: "兴趣分", delta: 0.4 }],
    skipReasons: ["low_score"],
    constraintHits: [
      { dimension: "tag", value: "12", label: "营销推广" },
    ],
    constraintMultiplier: 0.5,
    externalMemory: [{ id: "m1", title: "外部记忆片段", bonus: 0.08 }],
    memoryBonus: 0.08,
  })),
  getRecommendMemoryStatus: vi.fn(async (): Promise<MemoryStatus> => ({
    configured: true,
    provider: { kind: "memory", pluginId: "mem", id: "default", label: "本地记忆", selected: true },
    connected: true,
    lastRecallAt: "2026-12-31T03:00:00Z",
    cacheExpiresAt: "2026-12-31T03:05:00Z",
    itemCount: 9,
    lastError: "",
  })),
  refreshRecommendMemory: vi.fn(async () => undefined),
  fetchProviders: vi.fn(async () => [
    {
      kind: "memory",
      pluginId: "mem-plugin",
      id: "local",
      label: "本地记忆",
      order: 0,
      selected: true,
    },
  ]),
  selectProvider: vi.fn(async () => undefined),
  clearPluginProvider: vi.fn(async () => ({ cleared: true })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}|${JSON.stringify(options)}` : key,
  }),
}));

vi.mock("@/api", () => ({
  getRecommendPreferences: hoisted.getRecommendPreferences,
  updateRecommendPreferences: hoisted.updateRecommendPreferences,
  getReadingProfile: hoisted.getReadingProfile,
  learnReadingProfile: hoisted.learnReadingProfile,
  clearReadingProfileLearned: hoisted.clearReadingProfileLearned,
  listRecommendConstraints: hoisted.listRecommendConstraints,
  deleteRecommendConstraint: hoisted.deleteRecommendConstraint,
  diagnoseRecommendEntry: hoisted.diagnoseRecommendEntry,
  getRecommendMemoryStatus: hoisted.getRecommendMemoryStatus,
  refreshRecommendMemory: hoisted.refreshRecommendMemory,
}));

vi.mock("@/plugins/api", () => ({
  fetchProviders: hoisted.fetchProviders,
  selectProvider: hoisted.selectProvider,
  clearPluginProvider: hoisted.clearPluginProvider,
  MEMORY_PROVIDER_KIND: "memory",
}));

vi.mock("@/stores/toast-store", () => ({
  showToast: vi.fn(),
  showKeyedToast: vi.fn(),
  copyToClipboard: vi.fn(async () => true),
}));

function renderWithProvider(node: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RecommendSettings 推荐设置页", () => {
  it("只读展示长期画像与短期变化，并列出已减少的约束", async () => {
    renderWithProvider(<RecommendSettings />);
    await waitFor(() =>
      expect(screen.getByTestId("reading-profile-learned")).toBeTruthy(),
    );
    expect(screen.getByText("最近多读了播客")).toBeTruthy();
    expect(screen.getByText("某作者")).toBeTruthy();
    expect(screen.getByText("营销推广")).toBeTruthy();
  });

  it("撤销约束调用 deleteRecommendConstraint 并移除该行（数字 id 原样透传）", async () => {
    renderWithProvider(<RecommendSettings />);
    await waitFor(() => screen.getByText("某作者"));
    const undoButtons = screen.getAllByText("recommend_settings.constraint_undo");
    fireEvent.click(undoButtons[0]!);
    await waitFor(() =>
      expect(hoisted.deleteRecommendConstraint).toHaveBeenCalledWith(1),
    );
  });

  it("点重建画像调用 learnReadingProfile", async () => {
    renderWithProvider(<RecommendSettings />);
    await waitFor(() => screen.getByTestId("reading-profile-learned"));
    fireEvent.click(screen.getByText("recommend_settings.profile_rebuild"));
    await waitFor(() => expect(hoisted.learnReadingProfile).toHaveBeenCalledTimes(1));
  });

  it("约束为空时展示空态", async () => {
    hoisted.listRecommendConstraints.mockResolvedValueOnce({ items: [] });
    renderWithProvider(<RecommendSettings />);
    await waitFor(() =>
      expect(screen.getByText("recommend_settings.constraints_empty")).toBeTruthy(),
    );
  });
});

describe("EntryDiagnosisSection 条目诊断", () => {
  it("输入条目 ID 后调诊断接口并展示作者/标签/拆解/未进入/跳过原因", async () => {
    renderWithProvider(<EntryDiagnosisSection />);
    fireEvent.change(
      screen.getByLabelText("recommend_settings.diagnosis_placeholder"),
      { target: { value: "e1" } },
    );
    fireEvent.click(screen.getByText("recommend_settings.diagnosis_run"));
    await waitFor(() => expect(hoisted.diagnoseRecommendEntry).toHaveBeenCalledWith("e1"));

    await waitFor(() => expect(screen.getByText("某篇文章")).toBeTruthy());
    // 作者行（带插值参数）
    expect(
      screen.getByText((content) => content.includes("某作者")),
    ).toBeTruthy();
    // 标签 chips
    expect(screen.getByText("独立游戏")).toBeTruthy();
    expect(screen.getByText("测评")).toBeTruthy();
    // trace 拆解项
    expect(screen.getByText("兴趣分")).toBeTruthy();
    // recommended=false → 未进入
    expect(screen.getByText("recommend_settings.diagnosis_out")).toBeTruthy();
    // 跳过原因
    expect(screen.getByText("low_score")).toBeTruthy();
    // 命中约束标签 + 外部记忆片段
    expect(screen.getByText("营销推广")).toBeTruthy();
    expect(screen.getByText("外部记忆片段")).toBeTruthy();
  });
});

describe("MemoryProviderSection 外部记忆", () => {
  it("拉取提供方与状态并展示已连接", async () => {
    renderWithProvider(<MemoryProviderSection />);
    await waitFor(() => expect(hoisted.fetchProviders).toHaveBeenCalledWith("memory"));
    await waitFor(() =>
      expect(screen.getByText("recommend_settings.memory_connected")).toBeTruthy(),
    );
  });

  it("清除已选提供方后回到未配置态（不再显示已连接/清除按钮）", async () => {
    renderWithProvider(<MemoryProviderSection />);
    await waitFor(() =>
      expect(screen.getByText("recommend_settings.memory_connected")).toBeTruthy(),
    );
    hoisted.getRecommendMemoryStatus.mockResolvedValue({
      configured: false,
      provider: null,
      connected: false,
      lastRecallAt: "",
      cacheExpiresAt: "",
      itemCount: 0,
      lastError: "",
    });
    fireEvent.click(screen.getByText("recommend_settings.memory_clear"));
    await waitFor(() =>
      expect(hoisted.clearPluginProvider).toHaveBeenCalledWith("memory"),
    );
    await waitFor(() =>
      expect(screen.getByText("recommend_settings.memory_not_configured")).toBeTruthy(),
    );
    expect(screen.queryByText("recommend_settings.memory_connected")).toBeNull();
    expect(screen.queryByText("recommend_settings.memory_clear")).toBeNull();
  });

  it("provider 为 null / 未配置时不崩溃，展示「未配置」", async () => {
    hoisted.getRecommendMemoryStatus.mockResolvedValueOnce({
      configured: false,
      provider: null,
      connected: false,
      lastRecallAt: "",
      cacheExpiresAt: "",
      itemCount: 0,
      lastError: "",
    });
    renderWithProvider(<MemoryProviderSection />);
    await waitFor(() =>
      expect(screen.getByText("recommend_settings.memory_not_configured")).toBeTruthy(),
    );
    // 不应出现已连接 / 错误文案
    expect(screen.queryByText("recommend_settings.memory_connected")).toBeNull();
  });
});
