/**
 * 朗读引擎（56 批 · 文本朗读）。
 *
 * 只包一层浏览器 Web Speech API（`window.speechSynthesis`），把「读一段」
 * 收敛成与具体实现无关的接口，方便后续替换成远程 TTS 而不动上层 Hook。
 */

export interface SpeechSpeakOptions {
  rate: number;
  voiceURI?: string;
}

export interface SpeechHandlers {
  onStart: () => void;
  /** 朗读到片段内的某字符位置（用于估算进度）。 */
  onBoundary: (charIndex: number, charLength: number) => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

export interface SpeechEngine {
  speak(text: string, options: SpeechSpeakOptions, handlers: SpeechHandlers): void;
  pause(): void;
  resume(): void;
  stop(): void;
}

/** 当前可用的系统语音列表（部分浏览器需要等 `voiceschanged` 后才齐全）。 */
export function listVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices();
}

/** 浏览器是否支持 Web Speech 朗读。 */
export function isSpeechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
  );
}

export function createBrowserSpeechEngine(): SpeechEngine {
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis
      : undefined;

  return {
    speak(text, options, handlers) {
      if (!synth) {
        handlers.onError("speechSynthesis unavailable");
        return;
      }
      // 取消上一句（speechSynthesis 不支持重叠朗读）。
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = options.rate;
      if (options.voiceURI) {
        const voice = synth.getVoices().find((v) => v.voiceURI === options.voiceURI);
        if (voice) utterance.voice = voice;
      }
      utterance.onstart = () => handlers.onStart();
      utterance.onboundary = (event) => {
        const charIndex = event.charIndex ?? 0;
        const charLength = (event as SpeechSynthesisEvent).charLength ?? 0;
        handlers.onBoundary(charIndex, charLength);
      };
      utterance.onend = () => {
        handlers.onEnd();
      };
      utterance.onerror = (event) => {
        // `canceled` / `interrupted` 是主动 stop 触发的，不算错误。
        const error = (event as SpeechSynthesisErrorEvent).error;
        if (error === "canceled" || error === "interrupted") return;
        handlers.onError(error ?? "speech error");
      };
      synth.speak(utterance);
    },
    pause() {
      synth?.pause();
    },
    resume() {
      synth?.resume();
    },
    stop() {      synth?.cancel();
    },
  };
}
