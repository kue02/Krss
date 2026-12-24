import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUISettings: vi.fn(),
}));

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return { ...actual, getUISettings: mocks.getUISettings };
});

import { LS_KEYS, writeLocalValue } from "@/lib/settings-storage";
import { pullSettingsFromServer } from "@/lib/settings-sync";
import {
  IMPORTED_THEMES_CHANGED_EVENT,
  importedThemeSources,
  listImportedThemes,
  upsertImportedTheme,
  type ImportedTheme,
} from "./imported-themes";
import { isThemeWritten } from "./theme-write-effect";

const theme = (id: string, source: string, over: Partial<ImportedTheme> = {}): ImportedTheme => ({
  id,
  name: id,
  mode: "dark",
  source,
  tokens: { "--background": "#101010", "--foreground": "#eeeeee" },
  importedAt: 1,
  ...over,
});

/** 记下本窗口收到几次「主题库变了」广播（行态 / 外观页主题列表都靠它刷新）。 */
function countBroadcasts(): { count: () => number; stop: () => void } {
  let count = 0;
  const bump = () => {
    count += 1;
  };
  window.addEventListener(IMPORTED_THEMES_CHANGED_EVENT, bump);
  return { count: () => count, stop: () => window.removeEventListener(IMPORTED_THEMES_CHANGED_EVENT, bump) };
}

/** 模拟另一个标签页写库 / 清库：值先落地（浏览器语义），再把 `storage` 事件发进本窗口。 */
function storageEventFromOtherTab(key: string | null): void {
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.getUISettings.mockReset();
});

describe("跨标签页：别的标签页改了主题库", () => {
  it("另一个标签页导入主题 → 本窗口缓存失效 + 行态自愈 + 补发广播", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));
    // 预热：B 页先推导过一次行态（缓存已建）
    expect(importedThemeSources().has("acme.a")).toBe(true);
    expect(isThemeWritten("acme.a")).toBe(true);
    expect(isThemeWritten("acme.b")).toBe(false);

    const broadcasts = countBroadcasts();
    try {
      // A 页导入了一个新主题（库键还在、内容被换）
      writeLocalValue(LS_KEYS.importedThemes, JSON.stringify([theme("vsc-a", "acme.a"), theme("vsc-b", "acme.b")]));
      storageEventFromOtherTab(LS_KEYS.importedThemes.key);

      expect(broadcasts.count()).toBe(1);
      expect(importedThemeSources().has("acme.b")).toBe(true);
      expect(isThemeWritten("acme.b")).toBe(true);
      // 注入的样式也要跟齐（否则 B 页选中该主题时配色还是旧的）
      expect(document.getElementById("krss-imported-theme-styles")?.textContent ?? "").toContain(
        '[data-theme="vsc-b"]',
      );
    } finally {
      broadcasts.stop();
    }
  });

  it("另一个标签页删除主题（键仍在、内容被换）→ 本窗口不再显示「已完成」", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));
    expect(isThemeWritten("acme.a")).toBe(true);

    writeLocalValue(LS_KEYS.importedThemes, JSON.stringify([]));
    storageEventFromOtherTab(LS_KEYS.importedThemes.key);

    expect(listImportedThemes()).toEqual([]);
    expect(importedThemeSources().has("acme.a")).toBe(false);
    expect(isThemeWritten("acme.a")).toBe(false);
  });

  it("另一个标签页清空整库（`event.key === null`）→ 本窗口缓存失效", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));
    expect(importedThemeSources().has("acme.a")).toBe(true);

    const broadcasts = countBroadcasts();
    try {
      window.localStorage.clear();
      storageEventFromOtherTab(null);

      expect(broadcasts.count()).toBe(1);
      expect(importedThemeSources().size).toBe(0);
      expect(isThemeWritten("acme.a")).toBe(false);
    } finally {
      broadcasts.stop();
    }
  });

  it("与主题库无关的键 → 不补发广播、不惊动缓存", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));
    expect(importedThemeSources().has("acme.a")).toBe(true);

    const broadcasts = countBroadcasts();
    try {
      storageEventFromOtherTab(LS_KEYS.autoRefreshHistory.key);
      expect(broadcasts.count()).toBe(0);
      expect(importedThemeSources().has("acme.a")).toBe(true);
    } finally {
      broadcasts.stop();
    }
  });

  it("本窗口自己写库只广播一次（自己写不会触发 `storage`，不会重复派发）", () => {
    const broadcasts = countBroadcasts();
    try {
      upsertImportedTheme(theme("vsc-a", "acme.a"));
      expect(broadcasts.count()).toBe(1);
      expect(importedThemeSources().has("acme.a")).toBe(true);
    } finally {
      broadcasts.stop();
    }
  });
});

describe("远端覆盖整库", () => {
  it("服务端拉回的主题库覆盖本地后，派生缓存失效、行态跟齐", async () => {
    upsertImportedTheme(theme("vsc-local", "acme.local"));
    expect(importedThemeSources().has("acme.local")).toBe(true);
    expect(isThemeWritten("acme.local")).toBe(true);

    mocks.getUISettings.mockResolvedValue({
      ui: {},
      theme: {},
      lang: "",
      sidebarState: {},
      themeLibrary: { themes: [theme("vsc-remote", "acme.remote")] },
      empty: false,
    });

    const broadcasts = countBroadcasts();
    try {
      await pullSettingsFromServer();

      expect(broadcasts.count()).toBe(1);
      expect(listImportedThemes().map((item) => item.id)).toEqual(["vsc-remote"]);
      expect(importedThemeSources().has("acme.local")).toBe(false);
      expect(importedThemeSources().has("acme.remote")).toBe(true);
      expect(isThemeWritten("acme.remote")).toBe(true);
      expect(isThemeWritten("acme.local")).toBe(false);
      expect(document.getElementById("krss-imported-theme-styles")?.textContent ?? "").toContain(
        '[data-theme="vsc-remote"]',
      );
    } finally {
      broadcasts.stop();
    }
  });
});

describe("跨标签页：storageArea 过滤（同源 iframe 的 sessionStorage 与本库无关）", () => {
  it("同源 iframe 写 sessionStorage（同名键）→ 不读整库、不广播", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));
    expect(importedThemeSources().has("acme.a")).toBe(true);

    const broadcasts = countBroadcasts();
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    try {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: LS_KEYS.importedThemes.key,
          storageArea: window.sessionStorage,
        }),
      );

      expect(broadcasts.count()).toBe(0);
      // 整库一次都没读（过滤发生在读库之前）
      expect(
        getItem.mock.calls.filter(([key]) => key === LS_KEYS.importedThemes.key),
      ).toHaveLength(0);
      expect(importedThemeSources().has("acme.a")).toBe(true);
    } finally {
      getItem.mockRestore();
      broadcasts.stop();
    }
  });

  it("同源 iframe 清空 sessionStorage（`event.key === null`）→ 同样不广播", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));

    const broadcasts = countBroadcasts();
    try {
      window.dispatchEvent(
        new StorageEvent("storage", { key: null, storageArea: window.sessionStorage }),
      );
      expect(broadcasts.count()).toBe(0);
      expect(importedThemeSources().has("acme.a")).toBe(true);
    } finally {
      broadcasts.stop();
    }
  });

  it("storageArea 为 null（手工构造的事件）→ 照旧广播", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));

    const broadcasts = countBroadcasts();
    try {
      storageEventFromOtherTab(LS_KEYS.importedThemes.key);
      expect(broadcasts.count()).toBe(1);
    } finally {
      broadcasts.stop();
    }
  });

  it("storageArea 是 localStorage → 照旧广播（不能误伤真跨标签页）", () => {
    upsertImportedTheme(theme("vsc-a", "acme.a"));

    const broadcasts = countBroadcasts();
    try {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: LS_KEYS.importedThemes.key,
          storageArea: window.localStorage,
        }),
      );
      expect(broadcasts.count()).toBe(1);
    } finally {
      broadcasts.stop();
    }
  });
});
