import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AISettings } from "./AISettings";
import type { AISettings as AISettingsType } from "@/types/settings";

/**
 * 「参与自动打分的内容类型」（issue #12）：从平铺 Checkbox 改成多选下拉。
 *
 * 这一层用真 Select（不 mock 掉 HeroUI）：多选的勾选回写、清空回落默认值、触发器摘要文案
 * 只有真组件才会出错。下拉的打开方式照抄 `src/components/ui/select.test.tsx`
 * （react-aria 在 jsdom 里对 pointerdown 才开弹层）；多选的回写走 `onChange`（见 select.tsx 注释）。
 * i18n 用 key 原样回显，断言直接打 key 与 payload，不依赖具体文案。
 */

const { getAISettings, updateAISettings } = vi.hoisted(() => ({
  getAISettings: vi.fn(),
  updateAISettings: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.count !== undefined ? `${key}:${String(options.count)}` : key,
  }),
}));

vi.mock("@/api", () => ({
  ApiError: class extends Error {},
  getAISettings,
  updateAISettings,
  testAIConnection: vi.fn(),
  listAIModels: vi.fn(async () => []),
  scoreRecentQuality: vi.fn(),
}));

vi.mock("@/components/settings/tabs/MCPServersSection", () => ({
  MCPServersSection: () => <div>mcp-servers</div>,
}));

const BASE_SETTINGS: AISettingsType = {
  provider: "typesafe",
  apiKey: "k",
  baseUrl: "https://api.typesafe.ai",
  model: "jev-latest",
  requestOptions: {},
  summaryLanguage: "auto",
  translateChannel: "",
  translateChannels: [],
  fallbackToModel: true,
  useProxy: false,
  autoTranslate: false,
  autoSummary: false,
  qualityAutoScore: true,
  qualityAutoScoreTypes: ["article"],
  qualityRescoreOnFullText: true,
  rateLimit: 10,
  providers: [
    {
      id: "p1",
      name: "TypeSafe",
      provider: "typesafe",
      baseUrl: "https://api.typesafe.ai",
      apiKey: "k",
      model: "jev-latest",
      requestOptions: {},
    },
  ],
  activeProviderId: "p1",
};

beforeEach(() => {
  cleanup();
  getAISettings.mockReset();
  updateAISettings.mockReset();
  getAISettings.mockResolvedValue(structuredClone(BASE_SETTINGS));
  // 即时保存会把回复原样写回 settings；回显最新一份，避免回滚到旧值
  updateAISettings.mockImplementation(async (next: AISettingsType) =>
    structuredClone(next),
  );
});

/** 页面里有多个 Select，按「触发器文本含 content_type.」认出内容类型这一个 */
function typesTrigger(): HTMLButtonElement {
  // 下拉展开时整棵树会被 aria-hidden，role 查询拿不到；直接按 data-slot 找（与可访问性无关）
  const trigger = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="select-trigger"]')].find(
    (node) => (node.textContent ?? "").includes("content_type."),
  );
  if (!trigger) throw new Error("没找到「参与自动打分的内容类型」的下拉触发器");
  return trigger;
}

async function openTypesSelect() {
  // 设置页先渲染骨架屏，等真表单出来再找下拉
  await waitFor(() => expect(typesTrigger()).toBeTruthy(), { timeout: 3000 });
  const trigger = typesTrigger();
  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.click(trigger);
  return trigger;
}

async function toggleType(label: string) {
  const listbox = await screen.findByRole("listbox");
  const option = within(listbox).getByRole("option", { name: label });
  fireEvent.click(option);
}

function lastPayload(): AISettingsType | undefined {
  return updateAISettings.mock.calls.at(-1)?.[0] as AISettingsType | undefined;
}

describe("AISettings · 参与自动打分的内容类型（多选下拉）", () => {
  it("默认展示「文章」；勾选社交媒体 → 文章 + 社交媒体；取消文章 → 只剩社交媒体；最后一项也取消 → 回落文章", async () => {
    render(<AISettings />);

    const trigger = await openTypesSelect();
    // 不再是平铺的 5 个复选框
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    // 默认值展示在触发器上：已选类型 + 数量
    expect(trigger.textContent).toContain("content_type.article");
    expect(trigger.textContent).toContain(
      "ai_settings.quality_auto_score_types_count:1",
    );

    // 勾选「社交媒体」→ payload 同含 article / social
    await toggleType("content_type.social");
    expect(typesTrigger().textContent).toContain(
      "content_type.article、content_type.social",
    );
    expect(typesTrigger().textContent).toContain(
      "ai_settings.quality_auto_score_types_count:2",
    );
    // 即时保存（防抖 800ms）后 payload 同时含两项
    await waitFor(
      () => expect(lastPayload()?.qualityAutoScoreTypes).toEqual(["article", "social"]),
      { timeout: 3000 },
    );

    // 再取消「文章」→ 只剩 social（顺序按 QUALITY_AUTO_SCORE_TYPES 的界面顺序）
    await toggleType("content_type.article");
    expect(typesTrigger().textContent).toContain("content_type.social");
    expect(typesTrigger().textContent).not.toContain("content_type.article");
    await waitFor(
      () => expect(lastPayload()?.qualityAutoScoreTypes).toEqual(["social"]),
      { timeout: 3000 },
    );

    // 最后一项也取消 → 不允许空选，回落默认的「文章」
    await toggleType("content_type.social");
    expect(typesTrigger().textContent).toContain("content_type.article");
    await waitFor(
      () => expect(lastPayload()?.qualityAutoScoreTypes).toEqual(["article"]),
      { timeout: 3000 },
    );
  });
});
