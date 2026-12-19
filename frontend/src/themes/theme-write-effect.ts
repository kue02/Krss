/**
 * K1 · 宿主效果 `theme.write`：把插件交来的 VS Code 配色**原文**写进宿主主题库。
 *
 * 这是**宿主文件**（不是插件代码）：插件只交数据（扩展 id + 每个主题的名称 / 原文 / 是否
 * 依赖 `include`），映射（JSONC 解析 → HeroUI token → 主题库落盘）全在这里。
 *
 * 与主树 1:1 的口径（`AppearanceSettings.tsx` 的导入实现）：
 *   - `hasInclude` 的主题**跳过**并计 `skipped`（主树 `skipped_include`）；
 *   - 解析 / 转换抛错的主题计 `failed`，不影响其它主题；
 *   - 主题 id = `vscodeThemeSlug(\`${extensionId}-${name}\`)`（含 48 字符截断，**不许改**）；
 *   - 写成功后把「本次第一个 light / 第一个 dark」交给宿主统一选中（主树 308-309）；
 *   - **不做删除**：删除导入主题是宿主外观页既有能力，插件不提供入口。
 */
import {
  notifyHostEffectChanged,
  registerHostEffect,
  registerHostEffectPreference,
  type HostEffectMessage,
  type HostEffectResult,
  type HostEffectSelection,
} from "@/plugins/host-effects";
import { setDarkTheme, setLightTheme } from "@/hooks/useTheme";
import {
  IMPORTED_THEMES_CHANGED_EVENT,
  listImportedThemes,
  upsertImportedTheme,
} from "./imported-themes";
import { convertVscodeTheme, parseVscodeThemeJson, vscodeThemeSlug } from "./vscode-theme";

/** 插件交来的一条主题（VS Code 配色原文 + 名称 / 明暗 / 是否依赖 include）。 */
export interface ThemeWriteTheme {
  name: string;
  /** VS Code 主题 JSON 原文（可能带 JSONC 注释） */
  colors: string;
  /** uiTheme 原文（仅参考；明暗以宿主转换结果为准） */
  mode?: string;
  hasInclude?: boolean;
}

export interface ThemeWriteInput {
  extensionId: string;
  themes: ThemeWriteTheme[];
}

/** 宿主偏好键：写成功后要落地的「当前浅色 / 深色主题」。 */
export const THEME_LIGHT_PREFERENCE = "ui.theme_light";
export const THEME_DARK_PREFERENCE = "ui.theme_dark";

/** 提示文案键（查**插件字典**；由插件 `i18n.zh/en` 提供）。 */
export const THEME_WRITE_MESSAGE_KEYS = {
  success: "theme.import.success",
  skipped: "theme.import.skipped_include",
  failed: "theme.import.failed",
  empty: "theme.import.empty",
} as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** 把插件交来的 `input` 收成 {@link ThemeWriteInput}；形状不对就整条不执行。 */
export function parseThemeWriteInput(value: unknown): ThemeWriteInput | null {
  const record = asRecord(value);
  if (!record) return null;
  const extensionId = typeof record.extensionId === "string" ? record.extensionId : "";
  if (extensionId === "") return null;
  if (!Array.isArray(record.themes)) return null;
  const themes: ThemeWriteTheme[] = [];
  for (const raw of record.themes) {
    const item = asRecord(raw);
    if (!item) continue;
    if (typeof item.colors !== "string") continue;
    themes.push({
      name: typeof item.name === "string" ? item.name : "",
      colors: item.colors,
      mode: typeof item.mode === "string" ? item.mode : undefined,
      hasInclude: item.hasInclude === true,
    });
  }
  return { extensionId, themes };
}

/** 写主题库：逐条转换 + 落盘，回三个计数与提示 / 选中项。 */
export async function applyThemeWrite(input: ThemeWriteInput): Promise<HostEffectResult> {
  let applied = 0;
  let skipped = 0;
  let failed = 0;
  let firstLightId: string | null = null;
  let firstDarkId: string | null = null;

  for (const theme of input.themes) {
    if (theme.hasInclude) {
      skipped += 1;
      continue;
    }
    try {
      const raw = parseVscodeThemeJson(theme.colors);
      const converted = convertVscodeTheme(raw);
      const rawName = typeof raw.name === "string" ? raw.name : "";
      const name = theme.name.trim() || rawName.trim() || input.extensionId;
      // id 纳入扩展标识：不同扩展可能有同名主题（如多个 "One Dark Pro"），
      // 只用 name 生成会在 upsert 时静默覆盖、丢掉配色。
      const id = vscodeThemeSlug(`${input.extensionId}-${name}`);
      upsertImportedTheme({
        id,
        name,
        mode: converted.mode,
        source: input.extensionId,
        tokens: converted.tokens,
        importedAt: Date.now(),
      });
      // 同一 mode 只自动选「第一个」变体（通常是最主推那套），
      // 避免多个变体按循环顺序把选中项改成最后一个。
      if (converted.mode === "light") {
        if (!firstLightId) firstLightId = id;
      } else if (!firstDarkId) {
        firstDarkId = id;
      }
      applied += 1;
    } catch {
      failed += 1;
    }
  }

  const messages: HostEffectMessage[] = [];
  if (applied > 0) messages.push({ key: THEME_WRITE_MESSAGE_KEYS.success, args: { n: applied } });
  if (skipped > 0) messages.push({ key: THEME_WRITE_MESSAGE_KEYS.skipped, args: { n: skipped } });
  if (failed > 0) messages.push({ key: THEME_WRITE_MESSAGE_KEYS.failed, args: { n: failed } });
  if (applied === 0 && skipped === 0 && failed === 0) {
    messages.push({ key: THEME_WRITE_MESSAGE_KEYS.empty });
  }

  const selections: HostEffectSelection[] = [];
  if (firstLightId) selections.push({ key: THEME_LIGHT_PREFERENCE, value: firstLightId });
  if (firstDarkId) selections.push({ key: THEME_DARK_PREFERENCE, value: firstDarkId });

  return { applied, skipped, failed, messages, selections };
}

/**
 * 「已导入」= 宿主主题库里有来源是这个扩展的主题（`ImportedTheme.source`，零新字段）。
 *
 * 入参两种都认：完整入参 `{ extensionId, themes }`，或行 props 里取出来的扩展 id 字符串
 * （`rowState.keyProp` 指向的那个值）。
 */
export function isThemeWritten(input: unknown): boolean {
  const extensionId =
    typeof input === "string" && input !== ""
      ? input
      : parseThemeWriteInput(input)?.extensionId ?? "";
  if (extensionId === "") return false;
  return listImportedThemes().some((theme) => theme.source === extensionId);
}

registerHostEffectPreference(THEME_LIGHT_PREFERENCE, (value) => setLightTheme(value));
registerHostEffectPreference(THEME_DARK_PREFERENCE, (value) => setDarkTheme(value));

// 宿主主题库被别处改动（外观页删掉一个导入主题）时，也通知订阅者重算「已完成」行态
if (typeof window !== "undefined") {
  window.addEventListener(IMPORTED_THEMES_CHANGED_EVENT, notifyHostEffectChanged);
}

registerHostEffect<ThemeWriteInput>({
  effect: "theme.write",
  capability: "theme.write",
  async apply(input) {
    const parsed = parseThemeWriteInput(input);
    if (!parsed) return { applied: 0, skipped: 0, failed: 0, messages: [{ key: THEME_WRITE_MESSAGE_KEYS.empty }] };
    return applyThemeWrite(parsed);
  },
  isApplied: isThemeWritten,
});
