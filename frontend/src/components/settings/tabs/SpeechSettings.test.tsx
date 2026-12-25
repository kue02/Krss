import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";

import { SpeechSettings } from "./SpeechSettings";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { getAISettings } = vi.hoisted(() => ({
  getAISettings: vi.fn(
    async (): Promise<{ providers: unknown[]; baseUrl?: string }> => ({
      providers: [],
    }),
  ),
}));

vi.mock("@/api", () => ({
  getAISettings,
}));

const uiMocks = vi.hoisted(() => ({ setUISetting: vi.fn() }));

/** 当前生效的 UI 设置值；每个用例可在渲染前覆盖对应键 */
const uiValues = vi.hoisted(() => ({
  ttsEngine: "browser" as "browser" | "cloud",
  ttsRate: 1,
  ttsVoiceURI: "",
  ttsCloudModel: "",
  ttsCloudVoice: "",
  ttsProviderId: "",
}));

vi.mock("@/hooks/useUISettings", () => ({
  setUISetting: uiMocks.setUISetting,
  useUISettingKey: (key: keyof typeof uiValues) => uiValues[key],
}));

vi.mock("@/lib/speech/browser-speech-engine", () => ({
  isSpeechSupported: () => true,
  listVoices: () => [],
}));

/** 取某一行的容器（标签 span 与控件同为父节点子元素） */
function rowOf(labelKey: string): HTMLElement {
  const label = screen.getByText(labelKey);
  if (!label.parentElement) throw new Error(`row not found: ${labelKey}`);
  return label.parentElement;
}

/** 行内承载说明的小问号触发器（桌面分支 role=button，aria-label 为 common.more_info） */
function hintTrigger(row: HTMLElement) {
  return within(row).getByRole("button", { name: "common.more_info" });
}

beforeEach(() => {
  cleanup();
  getAISettings.mockClear();
  uiMocks.setUISetting.mockClear();
  uiValues.ttsEngine = "browser";
  uiValues.ttsVoiceURI = "";
  uiValues.ttsCloudModel = "";
  uiValues.ttsCloudVoice = "";
  uiValues.ttsProviderId = "";
});

describe("SpeechSettings 说明文字收进问号", () => {
  it("云端引擎：引擎 / 服务商 / 模型 / 云端音色 4 个字段各挂一个问号，内联说明不再铺开", async () => {
    uiValues.ttsEngine = "cloud";
    render(<SpeechSettings />);
    await waitFor(() => expect(getAISettings).toHaveBeenCalled());

    // 云端四行标签都在
    const engineRow = rowOf("settings.tts_engine");
    const providerRow = rowOf("settings.tts_provider");
    const modelRow = rowOf("settings.tts_cloud_model");
    const voiceRow = rowOf("settings.tts_cloud_voice");

    expect(hintTrigger(engineRow)).toBeTruthy();
    expect(hintTrigger(providerRow)).toBeTruthy();
    expect(hintTrigger(modelRow)).toBeTruthy();
    expect(hintTrigger(voiceRow)).toBeTruthy();

    // 全页问号共 4 个；浏览器语音行不出现
    expect(screen.getAllByRole("button", { name: "common.more_info" })).toHaveLength(
      4,
    );
    expect(screen.queryByText("settings.tts_voice")).toBeNull();

    // 说明文案不作为内联文本直接展示（只由问号触发器承载）
    for (const hintKey of [
      "settings.tts_engine_cloud_hint",
      "settings.tts_provider_hint",
      "settings.tts_cloud_model_hint",
      "settings.tts_cloud_voice_hint",
    ]) {
      expect(screen.queryByText(hintKey)).toBeNull();
    }
  });

  it("浏览器引擎：仅「语音」字段挂一个问号，其余云端字段不渲染", async () => {
    render(<SpeechSettings />);
    await waitFor(() => expect(getAISettings).toHaveBeenCalled());

    const voiceRow = rowOf("settings.tts_voice");
    expect(hintTrigger(voiceRow)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "common.more_info" })).toHaveLength(
      1,
    );

    // 云端三行标签不出现
    expect(screen.queryByText("settings.tts_provider")).toBeNull();
    expect(screen.queryByText("settings.tts_cloud_model")).toBeNull();
    expect(screen.queryByText("settings.tts_cloud_voice")).toBeNull();

    // 浏览器语音说明不内联铺开；引擎云端提示也不出现
    expect(screen.queryByText("settings.tts_voice_hint")).toBeNull();
    expect(screen.queryByText("settings.tts_engine_cloud_hint")).toBeNull();
  });

  it("云端走 OpenAI Realtime 时：语速字段挂问号（说明走 tooltip），不内联铺开", async () => {
    uiValues.ttsEngine = "cloud";
    getAISettings.mockResolvedValueOnce({
      providers: [],
      baseUrl: "https://api.openai.com/v1",
    });
    render(<SpeechSettings />);

    const rateRow = rowOf("settings.tts_rate");
    await waitFor(() => expect(hintTrigger(rateRow)).toBeTruthy());
    expect(screen.getAllByRole("button", { name: "common.more_info" })).toHaveLength(
      5,
    );
    expect(screen.queryByText("settings.tts_cloud_realtime_rate_hint")).toBeNull();
  });
});
