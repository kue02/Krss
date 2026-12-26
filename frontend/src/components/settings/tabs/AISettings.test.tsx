import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen, within } from "@testing-library/react";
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
    learned: "想看：\n- 独立游戏\n不想看：\n- 营销广告",
    learnedAt: "2026-12-23T00:00:00Z",
  })),
  rescoreDecisions: vi.fn(async () => ({ queued: 12 })),
  learnReadingProfile: vi.fn(async () => ({
    learned: "想看：\n- 独立游戏\n- 机械键盘\n不想看：\n- 营销广告",
    learnedAt: "2026-12-24T00:00:00Z",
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
  rescoreDecisions.mockClear();
  learnReadingProfile.mockClear();
  clearReadingProfileLearned.mockClear();
});

/** 切到「行为」子标签并等待核心行出现 */
async function gotoBehavior() {
  fireEvent.click(screen.getByRole("tab", { name: "ai_settings.tab_behavior" }));
  await waitFor(() =>
    expect(screen.getByText("ai_settings.summary_language")).toBeTruthy(),
  );
}

/** 切到「模型」子标签 */
async function gotoModels() {
  fireEvent.click(screen.getByRole("tab", { name: "ai_settings.tab_models" }));
  await waitFor(() =>
    expect(screen.getByText("ai_settings.providers")).toBeTruthy(),
  );
}

/** 展开指定折叠卡 */
function expandCollapsible(testId: string) {
  fireEvent.click(
    screen.getByTestId(testId).querySelector("button")!,
  );
}

/** 按标签文字找到整行 SettingRow（标签与控件是兄弟节点） */
function rowWithLabel(label: string): HTMLElement {
  let node: Element | null = screen.getByText(label);
  while (node && !(node instanceof HTMLElement && node.className.includes("justify-between"))) {
    node = node.parentElement;
  }
  return node!;
}

function collapsibleExpanded(testId: string) {
  return screen
    .getByTestId(testId)
    .querySelector("button")!
    .getAttribute("aria-expanded");
}

describe("AI 子标签结构", () => {
  it("默认「模型」：展示提供商 + 分场景模型，行为核心行不可见", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));

    expect(screen.getByText("ai_settings.scene_section")).toBeTruthy();
    expect(screen.queryByText("ai_settings.summary_language")).toBeNull();

    // 四个折叠卡都在行为页，模型页不出现
    expect(screen.queryByText("ai_settings.behavior_advanced")).toBeNull();
    expect(screen.queryByText("ai_settings.profile_section")).toBeNull();
  });

  it("切「行为」：核心 5 行可见，四个折叠头默认收起", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    [
      "ai_settings.summary_language",
      "ai_settings.translate_channel",
      "ai_settings.auto_translate",
      "ai_settings.auto_summary",
      "ai_settings.entry_brief",
    ].forEach((label) =>
      expect(screen.getByText(label)).toBeTruthy(),
    );

    // 四个折叠头标题
    expect(screen.getByText("ai_settings.behavior_advanced")).toBeTruthy();
    expect(screen.getByText("settings.tts_title")).toBeTruthy();
    expect(screen.getByText("ai_settings.profile_section")).toBeTruthy();
    expect(screen.getByText("ai_settings.quality_preview_title")).toBeTruthy();

    // 高级选项内的控件未展开前不可见
    expect(screen.queryByText("ai_settings.fallback_to_model")).toBeNull();

    expect(collapsibleExpanded("ai-advanced-collapsible")).toBe("false");
    expect(collapsibleExpanded("ai-translate-collapsible")).toBe("false");
    expect(collapsibleExpanded("ai-speech-collapsible")).toBe("false");
    expect(collapsibleExpanded("ai-profile-collapsible")).toBe("false");
    expect(collapsibleExpanded("ai-quality-collapsible")).toBe("false");

    // 折叠卡顺序按草图 B：高级选项 → 文本朗读 → 阅读画像 → 质量打分预览
    const order = [
      "ai-advanced-collapsible",
      "ai-speech-collapsible",
      "ai-profile-collapsible",
      "ai-quality-collapsible",
    ].map((testId) => screen.getByTestId(testId));
    for (let i = 0; i < order.length - 1; i++) {
      const current = order[i];
      const next = order[i + 1];
      if (!current || !next) throw new Error("折叠卡缺失");
      expect(
        current.compareDocumentPosition(next) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("展开高级选项可见原有 4 项控件", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    expandCollapsible("ai-advanced-collapsible");
    expect(collapsibleExpanded("ai-advanced-collapsible")).toBe("true");
    expect(screen.getByText("ai_settings.fallback_to_model")).toBeTruthy();
    expect(screen.getByText("ai_settings.ai_use_proxy")).toBeTruthy();
    expect(
      screen.getByText("ai_settings.quality_rescore_on_full_text"),
    ).toBeTruthy();
    expect(screen.getByText("ai_settings.rate_limit_label")).toBeTruthy();
  });

  it("往返切换子标签保留未保存的行为改动", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    const autoTranslateRow = rowWithLabel("ai_settings.auto_translate");
    const toggle = autoTranslateRow.querySelector('[role="switch"]')!;
    expect(toggle.getAttribute("data-state")).toBe("unchecked");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("data-state")).toBe("checked");

    // 切到模型再切回行为：改动不能丢
    await gotoModels();
    await gotoBehavior();
    const toggleBack = rowWithLabel("ai_settings.auto_translate").querySelector(
      '[role="switch"]',
    )!;
    expect(toggleBack.getAttribute("data-state")).toBe("checked");
  });

  it("往返切换子标签保留未保存的提供商草稿", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));

    // 打开内联新建提供商表单
    fireEvent.click(
      screen.getByRole("button", { name: "ai_settings.add_provider" }),
    );
    await waitFor(() =>
      expect(screen.getByText("ai_settings.creating_badge")).toBeTruthy(),
    );

    await gotoBehavior();
    await gotoModels();

    // 草稿表单仍在，未因子标签切换被卸载重置
    expect(screen.getByText("ai_settings.creating_badge")).toBeTruthy();
  });
});

describe("AISettings 自动阅读画像卡片", () => {
  async function openProfile() {
    const view = renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();
    expandCollapsible("ai-profile-collapsible");
    return view;
  }

  it("只读展示自动画像 learned；不渲染手写 textarea / 保存 / 重新判定按钮", async () => {
    const { container } = await openProfile();
    await waitFor(() => {
      expect(screen.getByTestId("reading-profile-learned")).toBeTruthy();
    });
    expect(
      screen.getByTestId("reading-profile-learned").textContent,
    ).toContain("想看：\n- 独立游戏\n不想看：\n- 营销广告");
    expect(screen.getByText("ai_settings.profile_updated_at", { exact: false })).toBeTruthy();
    // 旧的手写输入与保存 / 重新判定入口已删除
    expect(screen.queryByText("ai_settings.profile_interests")).toBeNull();
    expect(screen.queryByText("ai_settings.profile_skip")).toBeNull();
    expect(screen.queryByText("ai_settings.profile_save")).toBeNull();
    expect(screen.queryByText("ai_settings.profile_rescore")).toBeNull();
    expect(container.querySelector("[data-testid='reading-profile-learned'] textarea")).toBeNull();
  });

  it("画像为空时展示冷启动空态，清空按钮禁用", async () => {
    getReadingProfile.mockResolvedValueOnce({ learned: "", learnedAt: "" });
    await openProfile();
    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_learned_empty")).toBeTruthy();
    });
    const clearButton = screen.getByRole("button", {
      name: "ai_settings.profile_clear_learned",
    }) as HTMLButtonElement;
    expect(clearButton.disabled).toBe(true);
    const regenButton = screen.getByRole("button", {
      name: "ai_settings.profile_regenerate",
    }) as HTMLButtonElement;
    expect(regenButton.disabled).toBe(false);
  });

  it("点「重新生成」立即学习、回填画像并触发重判", async () => {
    await openProfile();
    await waitFor(() => screen.getByTestId("reading-profile-learned"));
    // 文案会随状态从「重新生成」变成「生成中…」，用当前可见的重新生成按钮触发
    fireEvent.click(
      screen.getByRole("button", { name: "ai_settings.profile_regenerate" }),
    );

    await waitFor(() => {
      expect(learnReadingProfile).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("reading-profile-learned").textContent,
      ).toContain("想看：\n- 独立游戏\n- 机械键盘\n不想看：\n- 营销广告");
      expect(rescoreDecisions).toHaveBeenCalledWith(200);
    });
  });

  it("已有画像时，清空经二次确认后调用清空接口并回到空态", async () => {
    await openProfile();
    await waitFor(() => screen.getByTestId("reading-profile-learned"));

    fireEvent.click(
      screen.getByRole("button", { name: "ai_settings.profile_clear_learned" }),
    );
    const confirmButtons = screen.getAllByText(
      "ai_settings.profile_clear_learned",
      { selector: "button" },
    );
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!);

    await waitFor(() => {
      expect(clearReadingProfileLearned).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_learned_empty")).toBeTruthy();
    });
  });

  it("重新生成失败时保留旧画像并显示错误", async () => {
    learnReadingProfile.mockRejectedValueOnce(new Error("model down"));
    await openProfile();
    await waitFor(() => screen.getByTestId("reading-profile-learned"));
    expect(
      screen.getByTestId("reading-profile-learned").textContent,
    ).toContain("想看：\n- 独立游戏\n不想看：\n- 营销广告");

    fireEvent.click(
      screen.getByRole("button", { name: "ai_settings.profile_regenerate" }),
    );

    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_learn_failed")).toBeTruthy();
    });
    expect(
      screen.getByTestId("reading-profile-learned").textContent,
    ).toContain("想看：\n- 独立游戏\n不想看：\n- 营销广告");
  });

  it("清空失败时保留旧画像并显示错误", async () => {
    clearReadingProfileLearned.mockRejectedValueOnce(new Error("boom"));
    await openProfile();
    await waitFor(() => screen.getByTestId("reading-profile-learned"));

    fireEvent.click(
      screen.getByRole("button", { name: "ai_settings.profile_clear_learned" }),
    );
    const confirmButtons = screen.getAllByText(
      "ai_settings.profile_clear_learned",
      { selector: "button" },
    );
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!);

    await waitFor(() => {
      expect(screen.getByText("ai_settings.profile_clear_failed")).toBeTruthy();
    });
    expect(
      screen.getByTestId("reading-profile-learned").textContent,
    ).toContain("想看：\n- 独立游戏\n不想看：\n- 营销广告");
  });
});

describe("AISettings 质量打分预览折叠卡", () => {
  it("展开后可见打分按钮与历史记录区", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    expandCollapsible("ai-quality-collapsible");
    expect(collapsibleExpanded("ai-quality-collapsible")).toBe("true");
    expect(
      screen.getByRole("button", { name: "ai_settings.quality_score_recent" }),
    ).toBeTruthy();
  });
});

describe("AISettings 翻译通道 / 文本朗读说明收进问号", () => {
  it("「免费翻译通道」默认折叠：折叠头保留标题、问号与摘要，说明不内联", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();
    await waitFor(() => screen.getByText("ai_settings.translate_channel"));

    const section = screen.getByTestId("ai-translate-collapsible");
    expect(
      within(section).getByText("ai_settings.translate_channel"),
    ).toBeTruthy();
    expect(
      within(section).getByRole("button", { name: "common.more_info" }),
    ).toBeTruthy();
    // 折叠摘要显示当前已选通道名
    expect(
      within(section).getByText("ai_settings.translate_channel_google"),
    ).toBeTruthy();
    expect(collapsibleExpanded("ai-translate-collapsible")).toBe("false");

    // 默认折叠时列表内容不渲染；说明文案只由问号承载，不做内联文本
    expect(screen.queryByText("ai_settings.translate_channel_remove")).toBeNull();
    expect(screen.queryByText("ai_settings.translate_channel_hint")).toBeNull();
    // 旧「管理通道」入口已移除
    expect(screen.queryByText("ai_settings.translate_channel_manage")).toBeNull();
  });

  it("「文本朗读」折叠卡展开后标题可见，说明不内联", async () => {
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    expandCollapsible("ai-speech-collapsible");
    await waitFor(() => screen.getByText("settings.tts_title"));
    expect(screen.queryByText("settings.tts_description")).toBeNull();
  });

  it("未启用免费通道时摘要显示「未启用」，展开后空态与添加按钮可见", async () => {
    getAISettings.mockResolvedValueOnce({
      provider: "openai",
      apiKey: "",
      baseUrl: "",
      model: "gpt-4o-mini",
      requestOptions: {},
      summaryLanguage: "zh-CN",
      translateChannel: "",
      translateChannels: [],
      fallbackToModel: true,
      useProxy: false,
      autoTranslate: false,
      autoSummary: false,
      qualityRescoreOnFullText: true,
      rateLimit: 0,
      providers: [],
      activeProviderId: "",
    });
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();

    const section = screen.getByTestId("ai-translate-collapsible");
    // 折叠头摘要显示未启用，空态内容在展开前不渲染
    expect(
      within(section).getByText("ai_settings.translate_channels_summary_none"),
    ).toBeTruthy();
    expect(collapsibleExpanded("ai-translate-collapsible")).toBe("false");
    expect(screen.queryByText("ai_settings.translate_channels_empty")).toBeNull();
    expect(screen.queryByText("ai_settings.translate_channel_hint")).toBeNull();

    expandCollapsible("ai-translate-collapsible");
    expect(
      screen.getByText("ai_settings.translate_channels_empty"),
    ).toBeTruthy();
    // 未选通道全部以添加按钮形式出现
    for (const key of [
      "ai_settings.translate_channel_google",
      "ai_settings.translate_channel_youdao",
      "ai_settings.translate_channel_microsoft",
      "ai_settings.translate_channel_bilibili",
    ]) {
      expect(screen.getByText(key)).toBeTruthy();
    }
  });

  it("展开后恢复列表行：拖拽手柄替代上下箭头，保留删除与未选通道添加按钮", async () => {
    getAISettings.mockResolvedValueOnce({
      provider: "openai",
      apiKey: "",
      baseUrl: "",
      model: "gpt-4o-mini",
      requestOptions: {},
      summaryLanguage: "zh-CN",
      translateChannel: "google",
      translateChannels: ["google", "youdao"],
      fallbackToModel: true,
      useProxy: false,
      autoTranslate: false,
      autoSummary: false,
      qualityRescoreOnFullText: true,
      rateLimit: 0,
      providers: [],
      activeProviderId: "",
    });
    renderSettings();
    await waitFor(() => screen.getByText("ai_settings.providers"));
    await gotoBehavior();
    expandCollapsible("ai-translate-collapsible");

    expect(screen.getByText("ai_settings.translate_channel_google")).toBeTruthy();
    expect(screen.getByText("ai_settings.translate_channel_youdao")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "ai_settings.translate_channel_drag" }),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "ai_settings.translate_channel_remove" }),
    ).toHaveLength(2);
    // 未选通道保留添加按钮
    expect(screen.getByText("ai_settings.translate_channel_microsoft")).toBeTruthy();
    expect(screen.getByText("ai_settings.translate_channel_bilibili")).toBeTruthy();
    // 上下箭头与旧管理弹层均已移除
    expect(screen.queryByTitle("ai_settings.translate_channel_up")).toBeNull();
    expect(screen.queryByTitle("ai_settings.translate_channel_down")).toBeNull();
  });
});
