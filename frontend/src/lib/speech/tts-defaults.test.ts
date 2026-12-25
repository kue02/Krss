import { describe, it, expect } from "vitest";

import {
	isOpenAIOfficialHost,
	defaultTTSModelForBaseUrl,
	REALTIME_DEFAULT_MODEL,
	LEGACY_SPEECH_DEFAULT_MODEL,
} from "@/lib/speech/tts-defaults";

describe("isOpenAIOfficialHost", () => {
	it("识别 api.openai.com（含路径/端口）", () => {
		expect(isOpenAIOfficialHost("https://api.openai.com/v1")).toBe(true);
		expect(isOpenAIOfficialHost("https://api.openai.com")).toBe(true);
		expect(isOpenAIOfficialHost("http://api.openai.com/v1")).toBe(true);
	});

	it("兼容服务与空值不算官方端点", () => {
		expect(isOpenAIOfficialHost("https://api.example.com/v1")).toBe(false);
		expect(isOpenAIOfficialHost("https://openai.example.com")).toBe(false);
		expect(isOpenAIOfficialHost("")).toBe(false);
		expect(isOpenAIOfficialHost(null)).toBe(false);
		expect(isOpenAIOfficialHost(undefined)).toBe(false);
		expect(isOpenAIOfficialHost("not-a-url")).toBe(false);
	});
});

describe("defaultTTSModelForBaseUrl", () => {
	it("官方端点缺省 Realtime 模型", () => {
		expect(defaultTTSModelForBaseUrl("https://api.openai.com/v1")).toBe(
			REALTIME_DEFAULT_MODEL,
		);
	});

	it("兼容服务缺省 tts-1", () => {
		expect(defaultTTSModelForBaseUrl("https://api.example.com/v1")).toBe(
			LEGACY_SPEECH_DEFAULT_MODEL,
		);
	});

	it("空值回落 tts-1", () => {
		expect(defaultTTSModelForBaseUrl("")).toBe(LEGACY_SPEECH_DEFAULT_MODEL);
		expect(defaultTTSModelForBaseUrl(null)).toBe(LEGACY_SPEECH_DEFAULT_MODEL);
	});
});
