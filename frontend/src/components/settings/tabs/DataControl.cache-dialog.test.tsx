import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataControl } from "./DataControl";

const cacheApi = vi.hoisted(() => ({
  getCacheSettings: vi.fn(),
  updateCacheSettings: vi.fn(),
  clearEntryCache: vi.fn(),
  clearReadabilityCache: vi.fn(),
  clearIconCache: vi.fn(),
  clearAICache: vi.fn(),
  clearAnubisCookies: vi.fn(),
}));

const queryClientMock = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
}));

const cacheData = vi.hoisted(() => ({
  entryRetentionDays: 30,
  tombstoneRetentionDays: 180,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: cacheData }),
  useQueryClient: () => queryClientMock,
}));

vi.mock("@/components/settings/tabs/MCPOutboundSection", () => ({
  MCPOutboundSection: () => null,
}));

vi.mock("@/lib/settings-sync", () => ({
  pullSettingsFromServer: vi.fn(),
}));

vi.mock("@/api", () => ({
  startImportOPML: vi.fn(),
  watchImportStatus: vi.fn(() => vi.fn()),
  cancelImportOPML: vi.fn(),
  exportOPML: vi.fn(),
  exportSettings: vi.fn(),
  importSettings: vi.fn(),
  exportFullBackup: vi.fn(),
  importFullBackup: vi.fn(),
  getCacheSettings: cacheApi.getCacheSettings,
  updateCacheSettings: cacheApi.updateCacheSettings,
  clearEntryCache: cacheApi.clearEntryCache,
  clearReadabilityCache: cacheApi.clearReadabilityCache,
  clearIconCache: cacheApi.clearIconCache,
  clearAICache: cacheApi.clearAICache,
  clearAnubisCookies: cacheApi.clearAnubisCookies,
}));

const ITEM_KEYS = [
  "entry",
  "readability",
  "icon",
  "ai",
  "anubis",
] as const;

type CacheKey = (typeof ITEM_KEYS)[number];

const API_BY_KEY: Record<CacheKey, keyof typeof cacheApi> = {
  entry: "clearEntryCache",
  readability: "clearReadabilityCache",
  icon: "clearIconCache",
  ai: "clearAICache",
  anubis: "clearAnubisCookies",
};

function itemLabel(key: CacheKey) {
  return `data_control.cache_item_${key}_title`;
}

function checkboxInput(label: string) {
  const root = screen.getByText(label).closest("[data-slot='checkbox']");
  expect(root, `找不到复选框：${label}`).not.toBeNull();
  return root!.querySelector('input[type="checkbox"]') as HTMLInputElement;
}

async function openDialog() {
  fireEvent.click(screen.getByText("data_control.cache_open_dialog"));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toBeTruthy();
  return dialog;
}

function footerButtons() {
  const dialog = screen.getByRole("alertdialog");
  return [...dialog.querySelectorAll("button")] as HTMLButtonElement[];
}

function confirmButton() {
  // 执行中确认键文案切成「清理中…」，两种文案都要能命中
  return footerButtons().find((button) =>
    button.textContent?.includes("data_control.cache_confirm") ||
    button.textContent?.includes("data_control.clearing"),
  ) as HTMLButtonElement;
}

function cancelButton() {
  return footerButtons().find((button) =>
    button.textContent?.includes("actions.cancel"),
  ) as HTMLButtonElement;
}

describe("DataControl 清理缓存弹层", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheApi.updateCacheSettings.mockImplementation(
      async (value: { entryRetentionDays: number; tombstoneRetentionDays: number }) =>
        value,
    );
    cacheApi.clearEntryCache.mockResolvedValue({ deleted: 3 });
    cacheApi.clearReadabilityCache.mockResolvedValue({ deleted: 5 });
    cacheApi.clearIconCache.mockResolvedValue({ deleted: 7 });
    cacheApi.clearAICache.mockResolvedValue({
      summaries: 2,
      translations: 1,
      listTranslations: 1,
    });
    cacheApi.clearAnubisCookies.mockResolvedValue({ deleted: 4 });
  });

  it("打开弹层渲染 5 项，未选任何项时确认禁用", async () => {
    render(<DataControl />);
    const dialog = await openDialog();

    const inputs = dialog.querySelectorAll('input[type="checkbox"]');
    // 全选 + 5 个单项
    expect(inputs).toHaveLength(6);
    expect(confirmButton().disabled).toBe(true);
  });

  it("勾选部分项后确认，只调用对应接口并展示成功结果", async () => {
    render(<DataControl />);
    await openDialog();

    fireEvent.click(checkboxInput(itemLabel("entry")));
    fireEvent.click(checkboxInput(itemLabel("ai")));

    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(cacheApi.clearEntryCache).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(cacheApi.clearAICache).toHaveBeenCalledTimes(1));
    expect(cacheApi.clearReadabilityCache).not.toHaveBeenCalled();
    expect(cacheApi.clearIconCache).not.toHaveBeenCalled();
    expect(cacheApi.clearAnubisCookies).not.toHaveBeenCalled();

    expect(screen.getByText(/data_control\.cleared_count/)).toBeTruthy();
    expect(screen.getByText(/data_control\.cleared_ai_items/)).toBeTruthy();
  });

  it("全选后确认调用全部 5 个接口", async () => {
    render(<DataControl />);
    await openDialog();

    fireEvent.click(checkboxInput("data_control.cache_select_all"));
    fireEvent.click(confirmButton());

    for (const key of ITEM_KEYS) {
      await waitFor(() =>
        expect(cacheApi[API_BY_KEY[key]]).toHaveBeenCalledTimes(1),
      );
    }
  });

  it("点击取消关闭弹层，不调用清理接口", async () => {
    render(<DataControl />);
    await openDialog();
    fireEvent.click(checkboxInput(itemLabel("entry")));

    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(cacheApi.clearEntryCache).not.toHaveBeenCalled();
  });

  it("按 Esc 关闭弹层，不调用清理接口", async () => {
    render(<DataControl />);
    await openDialog();
    fireEvent.click(checkboxInput(itemLabel("icon")));

    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(cacheApi.clearIconCache).not.toHaveBeenCalled();
  });

  it("单项失败不影响其它项，错误与成功分别展示", async () => {
    cacheApi.clearIconCache.mockRejectedValue(new Error("boom"));
    render(<DataControl />);
    await openDialog();

    fireEvent.click(checkboxInput("data_control.cache_select_all"));
    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(cacheApi.clearIconCache).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(cacheApi.clearEntryCache).toHaveBeenCalledTimes(1),
    );
    expect(cacheApi.clearReadabilityCache).toHaveBeenCalledTimes(1);
    expect(cacheApi.clearAICache).toHaveBeenCalledTimes(1);
    expect(cacheApi.clearAnubisCookies).toHaveBeenCalledTimes(1);

    expect(screen.getByText("boom")).toBeTruthy();
    expect(
      screen.getAllByText(/data_control\.cleared_count/).length,
    ).toBeGreaterThan(0);
  });

  it("执行期间确认、取消与复选框均禁用", async () => {
    let resolveEntry: (value: { deleted: number }) => void = () => {};
    cacheApi.clearEntryCache.mockImplementation(
      () =>
        new Promise<{ deleted: number }>((resolve) => {
          resolveEntry = resolve;
        }),
    );

    render(<DataControl />);
    await openDialog();
    fireEvent.click(checkboxInput(itemLabel("entry")));
    fireEvent.click(confirmButton());

    await waitFor(() => expect(confirmButton().disabled).toBe(true));
    expect(cancelButton().disabled).toBe(true);
    const dialog = screen.getByRole("alertdialog");
    dialog
      .querySelectorAll('input[type="checkbox"]')
      .forEach((input) =>
        expect((input as HTMLInputElement).disabled).toBe(true),
      );

    resolveEntry({ deleted: 3 });
    await waitFor(() =>
      expect(cacheApi.clearEntryCache).toHaveBeenCalledTimes(1),
    );
  });

  it("关闭后重开，上次的选择与结果被清空", async () => {
    render(<DataControl />);
    await openDialog();
    fireEvent.click(checkboxInput(itemLabel("entry")));
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(cacheApi.clearEntryCache).toHaveBeenCalledTimes(1),
    );
    expect(screen.getByText(/data_control\.cleared_count/)).toBeTruthy();

    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await openDialog();
    expect(screen.queryByText(/data_control\.cleared_count/)).toBeNull();
    expect(confirmButton().disabled).toBe(true);
    const unchecked = [...screen.getByRole("alertdialog").querySelectorAll(
      'input[type="checkbox"]',
    )].filter((input) => (input as HTMLInputElement).checked);
    expect(unchecked).toHaveLength(0);
  });

  it("打开时焦点进入弹层，关闭后回到触发按钮", async () => {
    render(<DataControl />);
    const trigger = screen
      .getByText("data_control.cache_open_dialog")
      .closest("button");
    expect(trigger).not.toBeNull();
    trigger!.focus();
    fireEvent.click(trigger!);

    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    fireEvent.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("清理结束后焦点留在弹层内，Esc 仍可关闭", async () => {
    render(<DataControl />);
    await openDialog();
    fireEvent.click(checkboxInput(itemLabel("icon")));
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(cacheApi.clearIconCache).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("alertdialog")
          .contains(document.activeElement),
      ).toBe(true),
    );

    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("390px 窄屏下可打开并操作弹层", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(<DataControl />);
      const dialog = await openDialog();
      expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(6);

      fireEvent.click(checkboxInput(itemLabel("readability")));
      expect(confirmButton().disabled).toBe(false);
      fireEvent.click(confirmButton());
      await waitFor(() =>
        expect(cacheApi.clearReadabilityCache).toHaveBeenCalledTimes(1),
      );
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalWidth,
      });
    }
  });
});
