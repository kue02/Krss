import type { Feed, ProxyMode } from "@/types/api";

export type AiChoice = "keep" | "global" | "on" | "off";
export type R18Choice = "keep" | "on" | "off";
export type ProxyChoice = "keep" | "inherit" | "proxy" | "direct";

export interface FolderOverrideSelection {
  autoTranslate: AiChoice;
  autoSummary: AiChoice;
  qualityAutoScore: AiChoice;
  readerMode: AiChoice;
  /** undefined = 不修改；true = 开；false = 关 */
  isR18: boolean | undefined;
  /** undefined = 不修改 */
  proxyMode: "inherit" | "proxy" | "direct" | undefined;
}

export type OverrideFieldKey =
  | "autoTranslate"
  | "autoSummary"
  | "qualityAutoScore"
  | "readerMode"
  | "isR18"
  | "proxyMode";

export interface OverrideFieldDiff {
  field: OverrideFieldKey;
  /** i18n key：字段名 */
  labelKey: string;
  /** i18n key：旧值/新值文案 */
  beforeKey: string;
  afterKey: string;
}

export interface ChangedFeed {
  feed: Feed;
  diffs: OverrideFieldDiff[];
  /** 被改变的字段里至少有一个当前值不是默认（跟随全局 / 关 / 跟随上级） */
  hasCustom: boolean;
}

export interface FolderOverridesDiff {
  changed: ChangedFeed[];
  hasCustom: ChangedFeed[];
  other: ChangedFeed[];
  changedIds: string[];
}

const FIELD_LABEL_KEYS: Record<OverrideFieldKey, string> = {
  autoTranslate: "feeds.auto_translate",
  autoSummary: "feeds.auto_summary",
  qualityAutoScore: "feeds.quality_auto_score",
  readerMode: "feeds.reader_mode",
  isR18: "feeds.r18_content",
  proxyMode: "proxy.override_label",
};

const AI_VALUE_KEYS: Record<"global" | "on" | "off", string> = {
  global: "feeds.follow_global",
  on: "feeds.on",
  off: "feeds.off",
};

const READER_VALUE_KEYS: Record<"global" | "on" | "off", string> = {
  global: "feeds.follow_global",
  on: "feeds.reader_mode_on",
  off: "feeds.reader_mode_off",
};

const R18_VALUE_KEYS: Record<"on" | "off", string> = {
  on: "feeds.on",
  off: "feeds.off",
};

const PROXY_VALUE_KEYS: Record<ProxyMode, string> = {
  inherit: "proxy.follow_parent",
  proxy: "proxy.use_proxy",
  direct: "proxy.direct",
  smart: "proxy.smart",
};

export function hasOverrideSelection(selection: FolderOverrideSelection): boolean {
  return (
    selection.autoTranslate !== "keep" ||
    selection.autoSummary !== "keep" ||
    selection.qualityAutoScore !== "keep" ||
    selection.readerMode !== "keep" ||
    selection.isR18 !== undefined ||
    selection.proxyMode !== undefined
  );
}

/** true/false/null 是否一致（null 与 undefined 都表示跟随全局） */
function sameTriState(
  current: boolean | null | undefined,
  target: boolean | null,
): boolean {
  return (current ?? null) === target;
}

function triStateKey(value: boolean | null): "global" | "on" | "off" {
  if (value === null) return "global";
  return value ? "on" : "off";
}

function aiDiff(
  field: "autoTranslate" | "autoSummary" | "qualityAutoScore" | "readerMode",
  labelKey: string,
  current: boolean | null | undefined,
  choice: AiChoice,
): { diff: OverrideFieldDiff; custom: boolean } | null {
  if (choice === "keep") return null;
  const target: boolean | null =
    choice === "global" ? null : choice === "on";
  const normalized = current ?? null;
  if (sameTriState(normalized, target)) return null;
  const keys = field === "readerMode" ? READER_VALUE_KEYS : AI_VALUE_KEYS;
  return {
    diff: {
      field,
      labelKey,
      beforeKey: keys[triStateKey(normalized)],
      afterKey: keys[triStateKey(target)],
    },
    // 当前值是显式开/关才算已有自定义；null/undefined 是默认的跟随全局
    custom: normalized !== null,
  };
}

/** 计算本目录下每个订阅在所选字段上的实际变化；只返回真正会变化的订阅与字段 */
export function computeFolderOverridesDiff(
  feeds: Feed[],
  selection: FolderOverrideSelection,
): FolderOverridesDiff {
  const changed: ChangedFeed[] = [];

  for (const feed of feeds) {
    const diffs: OverrideFieldDiff[] = [];
    let hasCustom = false;

    const push = (
      result: { diff: OverrideFieldDiff; custom: boolean } | null,
    ) => {
      if (!result) return;
      diffs.push(result.diff);
      if (result.custom) hasCustom = true;
    };

    push(
      aiDiff(
        "autoTranslate",
        FIELD_LABEL_KEYS.autoTranslate,
        feed.autoTranslate,
        selection.autoTranslate,
      ),
    );
    push(
      aiDiff(
        "autoSummary",
        FIELD_LABEL_KEYS.autoSummary,
        feed.autoSummary,
        selection.autoSummary,
      ),
    );
    push(
      aiDiff(
        "qualityAutoScore",
        FIELD_LABEL_KEYS.qualityAutoScore,
        feed.qualityAutoScore,
        selection.qualityAutoScore,
      ),
    );
    push(
      aiDiff(
        "readerMode",
        FIELD_LABEL_KEYS.readerMode,
        feed.readerMode,
        selection.readerMode,
      ),
    );

    if (selection.isR18 !== undefined) {
      // R18 的 undefined 与 false 都算「关」
      const current = feed.isR18 === true;
      if (current !== selection.isR18) {
        diffs.push({
          field: "isR18",
          labelKey: FIELD_LABEL_KEYS.isR18,
          beforeKey: R18_VALUE_KEYS[current ? "on" : "off"],
          afterKey: R18_VALUE_KEYS[selection.isR18 ? "on" : "off"],
        });
        // R18 默认「关」；只有原本开着才算已有自定义
        if (current) hasCustom = true;
      }
    }

    if (selection.proxyMode !== undefined) {
      // 代理 undefined 与 inherit 都算「跟随上级」
      const current: ProxyMode = feed.proxyMode ?? "inherit";
      if (current !== selection.proxyMode) {
        diffs.push({
          field: "proxyMode",
          labelKey: FIELD_LABEL_KEYS.proxyMode,
          beforeKey: PROXY_VALUE_KEYS[current],
          afterKey: PROXY_VALUE_KEYS[selection.proxyMode],
        });
        // 代理默认「跟随上级」；proxy / direct / smart 都算已有自定义
        if (current !== "inherit") hasCustom = true;
      }
    }

    if (diffs.length > 0) {
      changed.push({ feed, diffs, hasCustom });
    }
  }

  return {
    changed,
    hasCustom: changed.filter((item) => item.hasCustom),
    other: changed.filter((item) => !item.hasCustom),
    changedIds: changed.map((item) => item.feed.id),
  };
}
