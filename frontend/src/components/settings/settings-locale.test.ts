import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function loadLocale(lang: "zh" | "en"): unknown {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), "public/locales", lang, "common.json"), "utf8"),
  );
}

function flatten(value: unknown, prefix = ""): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { [prefix]: value };
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    Object.assign(out, flatten(child, path));
  }
  return out;
}

const zhFlat = flatten(loadLocale("zh"));
const enFlat = flatten(loadLocale("en"));

describe("设置页第六批 i18n", () => {
  it("中英 key 集合完全一致", () => {
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort());
  });

  it("已清理不再使用的旧设置 key", () => {
    const removed = [
      "theme.import.button",
      "theme.import.button_hint",
      "appearance_shape.title",
      "appearance_shape.description",
      "ai_settings.behavior_section",
      "ai_settings.behavior_group_model",
      "ai_settings.behavior_group_quality",
    ];
    for (const key of removed) {
      expect(zhFlat).not.toHaveProperty(key);
      expect(enFlat).not.toHaveProperty(key);
    }
  });

  it("第六批新增文案中英成对存在", () => {
    const added = [
      "theme.files.label",
      "theme.files.import_label",
      "theme.files.import_hint",
      "theme.files.import_button",
      "settings.basic",
      "feeds.search_placeholder",
      "feeds.no_matches",
      "data_control.import_export_group",
      "about.group_title",
    ];
    for (const key of added) {
      expect(zhFlat[key]).toBeTruthy();
      expect(enFlat[key]).toBeTruthy();
    }
  });
});