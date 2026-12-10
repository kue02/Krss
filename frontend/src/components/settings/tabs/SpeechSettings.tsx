import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@heroui/react";
import { Select } from "@/components/ui/select";
import { setUISetting, useUISettingKey } from "@/hooks/useUISettings";
import {
  isSpeechSupported,
  listVoices,
} from "@/lib/speech/browser-speech-engine";
import { SPEECH_RATES as RATE_VALUES } from "@/lib/speech/rate";


/**
 * 56 / PART 3：文本朗读设置（引擎 + 语音 + 语速）。
 *
 * - 引擎落在 `useUISettings().ttsEngine`（browser = 浏览器 Web Speech；cloud = 后端 /api/tts）；
 * - 云端音色来源 `ttsVoiceSource`：ai = 跟随 AI（后端设置），custom = 自定义音色/模型；
 * - 语速落在 `ttsRate`，浏览器语音落在 `ttsVoiceURI`（设备级）；
 * - 浏览器不支持 Web Speech 且选的是 browser 引擎时给出说明。
 */
export function SpeechSettings() {
  const { t } = useTranslation();
  const ttsRate = useUISettingKey("ttsRate");
  const ttsVoiceURI = useUISettingKey("ttsVoiceURI");
  const ttsEngine = useUISettingKey("ttsEngine");
  const ttsVoiceSource = useUISettingKey("ttsVoiceSource");
  const ttsCloudVoice = useUISettingKey("ttsCloudVoice");
  const ttsCloudModel = useUISettingKey("ttsCloudModel");
  const supported = isSpeechSupported();
  const isCloud = ttsEngine === "cloud";

  const [voices, setVoices] = useState(() => listVoices());

  // 部分浏览器首次 getVoices() 为空，等 voiceschanged 再取一次。
  useEffect(() => {
    if (!supported) return;
    const refresh = () => setVoices(listVoices());
    refresh();
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    window.speechSynthesis.addEventListener?.("voiceschanged", refresh);
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", refresh);
    };
  }, [supported]);

  const engineOptions = useMemo(
    () => [
      { value: "browser", label: t("settings.tts_engine_browser") },
      { value: "cloud", label: t("settings.tts_engine_cloud") },
    ],
    [t],
  );

  const sourceOptions = useMemo(
    () => [
      { value: "ai", label: t("settings.tts_source_ai") },
      { value: "custom", label: t("settings.tts_source_custom") },
    ],
    [t],
  );

  const voiceOptions = useMemo(
    () => [
      { value: "", label: t("settings.tts_voice_default") },
      ...voices.map((voice) => ({
        value: voice.voiceURI,
        label: voice.name,
        hint: voice.lang,
      })),
    ],
    [voices, t],
  );

  const rateOptions = useMemo(
    () =>
      RATE_VALUES.map((value) => ({
        value: String(value),
        label: `${value}×`,
      })),
    [],
  );

  return (
    <div className="flex flex-col gap-4 px-1 py-2">
      {/* 引擎 */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t("settings.tts_engine")}</span>
          <Select
            className="w-56"
            ariaLabel={t("settings.tts_engine")}
            value={ttsEngine}
            onChange={(value) =>
              setUISetting("ttsEngine", value as "browser" | "cloud")
            }
            options={engineOptions}
          />
        </div>
        {isCloud ? (
          <span className="text-xs text-muted-foreground">
            {t("settings.tts_engine_cloud_hint")}
          </span>
        ) : null}
      </div>

      {isCloud ? (
        <>
          {/* 云端音色来源 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">
                {t("settings.tts_voice_source")}
              </span>
              <Select
                className="w-56"
                ariaLabel={t("settings.tts_voice_source")}
                value={ttsVoiceSource}
                onChange={(value) =>
                  setUISetting("ttsVoiceSource", value as "ai" | "custom")
                }
                options={sourceOptions}
              />
            </div>
          </div>

          {ttsVoiceSource === "custom" ? (
            <>
              {/* 自定义云端音色 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium">
                    {t("settings.tts_cloud_voice")}
                  </span>
                  <Input
                    className="w-56"
                    aria-label={t("settings.tts_cloud_voice")}
                    value={ttsCloudVoice}
                    placeholder="alloy"
                    onChange={(e) =>
                      setUISetting("ttsCloudVoice", e.target.value)
                    }
                  />
                </div>
                <span className="text-xs text-muted-foreground">
                  {t("settings.tts_cloud_voice_hint")}
                </span>
              </div>

              {/* 自定义云端模型 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium">
                    {t("settings.tts_cloud_model")}
                  </span>
                  <Input
                    className="w-56"
                    aria-label={t("settings.tts_cloud_model")}
                    value={ttsCloudModel}
                    placeholder="tts-1"
                    onChange={(e) =>
                      setUISetting("ttsCloudModel", e.target.value)
                    }
                  />
                </div>
                <span className="text-xs text-muted-foreground">
                  {t("settings.tts_cloud_model_hint")}
                </span>
              </div>
            </>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-medium">
              {t("settings.tts_voice")}
            </span>
            <Select
              className="w-56"
              ariaLabel={t("settings.tts_voice")}
              value={ttsVoiceURI}
              onChange={(value) => setUISetting("ttsVoiceURI", value)}
              options={voiceOptions}
              disabled={!supported}
            />
          </div>
          <span className="text-xs text-muted-foreground">
            {t("settings.tts_voice_hint")}
          </span>
        </div>
      )}

      {/* 语速（两种引擎通用） */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t("settings.tts_rate")}</span>
          <Select
            className="w-32"
            ariaLabel={t("settings.tts_rate")}
            value={String(ttsRate)}
            onChange={(value) => setUISetting("ttsRate", Number(value))}
            options={rateOptions}
            disabled={!isCloud && !supported}
          />
        </div>
      </div>

      {!isCloud && !supported ? (
        <span className="text-xs text-warning">
          {t("entry.tts_unsupported")}
        </span>
      ) : null}
    </div>
  );
}
