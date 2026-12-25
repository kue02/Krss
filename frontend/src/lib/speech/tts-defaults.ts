/**
 * 云端朗读缺省值与路由判定的前端纯函数（issue #16）。
 *
 * 与后端 service.RouteTTS / DefaultTTSModel 保持同一口径：
 * - OpenAI 官方端点（api.openai.com）缺省走 Realtime API 的 gpt-realtime-2.1-mini；
 * - 其余 OpenAI 兼容 / 自建服务缺省沿用 /audio/speech 的 tts-1。
 *
 * 这里只做 host 判定与缺省值计算，不发请求、不读设置。
 */

export const REALTIME_DEFAULT_MODEL = "gpt-realtime-2.1-mini";
export const LEGACY_SPEECH_DEFAULT_MODEL = "tts-1";
export const DEFAULT_TTS_VOICE = "alloy";

/** Realtime API 内置可用音色（nova/onyx/fable 不在其中）。 */
export const REALTIME_VOICES = [
	"alloy",
	"ash",
	"ballad",
	"coral",
	"echo",
	"sage",
	"shimmer",
	"verse",
	"marin",
	"cedar",
] as const;

/** 判断 baseURL 是否指向 OpenAI 官方端点（api.openai.com，忽略端口与路径）。 */
export function isOpenAIOfficialHost(
	baseUrl: string | null | undefined,
): boolean {
	if (!baseUrl) return false;
	try {
		return new URL(baseUrl).hostname === "api.openai.com";
	} catch {
		return false;
	}
}

/** 按上游 baseURL 返回缺省 TTS 模型：官方端点 → Realtime 模型，其余 → tts-1。 */
export function defaultTTSModelForBaseUrl(
	baseUrl: string | null | undefined,
): string {
	return isOpenAIOfficialHost(baseUrl)
		? REALTIME_DEFAULT_MODEL
		: LEGACY_SPEECH_DEFAULT_MODEL;
}
