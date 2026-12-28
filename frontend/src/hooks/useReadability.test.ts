import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Entry } from "@/types/api";

const { mockFetchReadableContent, mockGetQualityLabels, mockShowToast } =
  vi.hoisted(() => ({
    mockFetchReadableContent: vi.fn(),
    mockGetQualityLabels: vi.fn(() => Promise.resolve({ items: {} })),
    mockShowToast: vi.fn(),
  }));

vi.mock("@/api", () => ({
  fetchReadableContent: mockFetchReadableContent,
  getQualityLabels: mockGetQualityLabels,
  rescoreEntryQuality: vi.fn(),
}));

vi.mock("@/stores/toast-store", () => ({ showToast: mockShowToast }));

vi.mock("@/stores/quality-store", () => ({
  useQualityStore: { getState: () => ({ setLabels: vi.fn() }) },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { useReadability } from "./useReadability";

function makeEntry(patch: Partial<Entry> = {}): Entry {
  return {
    id: "entry-1",
    feedId: "feed-1",
    url: "https://example.com/article",
    content: "<p>rss content</p>",
    read: false,
    starred: false,
    muted: false,
    createdAt: "2026-12-28T00:00:00Z",
    updatedAt: "2026-12-28T00:00:00Z",
    ...patch,
  };
}

function renderReadability(entry: Entry, autoReadability: boolean) {
  return renderHook(
    ({ entry: currentEntry, auto }: { entry: Entry; auto: boolean }) =>
      useReadability({ entry: currentEntry, autoReadability: auto }),
    { initialProps: { entry, auto: autoReadability } },
  );
}

describe("useReadability 正文打开方式", () => {
  beforeEach(() => {
    mockFetchReadableContent.mockReset();
    mockGetQualityLabels.mockClear();
    mockShowToast.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it("原文模式显示 RSS 内容，手动切换仍可看阅读模式", async () => {
    mockFetchReadableContent.mockResolvedValue("<p>full content</p>");
    const entry = makeEntry();
    const { result } = renderReadability(entry, false);

    expect(result.current.isReadableActive).toBe(false);
    expect(result.current.baseContent).toBe("<p>rss content</p>");

    await act(async () => {
      await result.current.handleToggleReadable();
    });

    expect(mockFetchReadableContent).toHaveBeenCalledTimes(1);
    expect(result.current.isReadableActive).toBe(true);
    expect(result.current.baseContent).toBe("<p>full content</p>");
  });

  it("切换订阅为原文（自动模式 true→false）时当前条目立即切回 RSS 内容", async () => {
    const entry = makeEntry({ readableContent: "<p>cached full</p>" });
    const { result, rerender } = renderReadability(entry, true);

    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });
    expect(result.current.baseContent).toBe("<p>cached full</p>");

    rerender({ entry, auto: false });

    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(false);
    });
    expect(result.current.baseContent).toBe("<p>rss content</p>");
  });

  it("切换订阅为阅读模式（自动模式 false→true）时已有缓存立即生效且不重复抓取", async () => {
    const entry = makeEntry({ readableContent: "<p>cached full</p>" });
    const { result, rerender } = renderReadability(entry, false);

    expect(result.current.isReadableActive).toBe(false);
    rerender({ entry, auto: true });

    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });
    expect(result.current.baseContent).toBe("<p>cached full</p>");
    expect(mockFetchReadableContent).not.toHaveBeenCalled();
  });

  it("切换订阅为阅读模式且没有缓存时自动抓全文并显示", async () => {
    mockFetchReadableContent.mockResolvedValue("<p>fetched full</p>");
    const entry = makeEntry();
    const { result, rerender } = renderReadability(entry, false);

    rerender({ entry, auto: true });

    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });
    expect(result.current.baseContent).toBe("<p>fetched full</p>");
    expect(mockFetchReadableContent).toHaveBeenCalledTimes(1);
  });

  it("切回原文后再切阅读模式复用本会话已抓到的全文，不重复请求", async () => {
    mockFetchReadableContent.mockResolvedValue("<p>fetched full</p>");
    const entry = makeEntry();
    const { result, rerender } = renderReadability(entry, false);

    rerender({ entry, auto: true });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });

    rerender({ entry, auto: false });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(false);
    });
    expect(result.current.baseContent).toBe("<p>rss content</p>");

    rerender({ entry, auto: true });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });
    expect(result.current.baseContent).toBe("<p>fetched full</p>");
    expect(mockFetchReadableContent).toHaveBeenCalledTimes(1);
  });

  it("自动抓取进行中切回原文，抓取回来后不会强行把正文拉回阅读模式", async () => {
    let resolveFetch!: (value: string) => void;
    mockFetchReadableContent.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const entry = makeEntry();
    const { result, rerender } = renderReadability(entry, true);

    await waitFor(() => {
      expect(mockFetchReadableContent).toHaveBeenCalledTimes(1);
    });

    rerender({ entry, auto: false });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(false);
    });

    await act(async () => {
      resolveFetch("<p>late full</p>");
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.isReadableLoading).toBe(false);
    });
    expect(result.current.isReadableActive).toBe(false);
    expect(result.current.baseContent).toBe("<p>rss content</p>");
  });

  it("阅读模式下用户手动切回原文不会被自动 effect 拉回，条目对象刷新也保持手动选择", async () => {
    const entry = makeEntry({ readableContent: "<p>cached full</p>" });
    const { result, rerender } = renderReadability(entry, true);

    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });

    act(() => {
      void result.current.handleToggleReadable();
    });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(false);
    });
    expect(result.current.baseContent).toBe("<p>rss content</p>");

    // 同一条目对象刷新（例如已读状态/列表缓存更新）也不该把手动选择覆盖掉
    rerender({ entry: { ...entry }, auto: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.isReadableActive).toBe(false);
    expect(result.current.baseContent).toBe("<p>rss content</p>");
  });

  it("条目先无 url，随后拿到缓存全文时仍能自动应用到阅读模式", async () => {
    const entry = makeEntry({ url: "" });
    const { result, rerender } = renderReadability(entry, true);

    await waitFor(() => {
      expect(result.current.readabilitySettled).toBe(true);
    });
    expect(result.current.isReadableActive).toBe(false);

    rerender({
      entry: makeEntry({ readableContent: "<p>cached full</p>" }),
      auto: true,
    });
    await waitFor(() => {
      expect(result.current.isReadableActive).toBe(true);
    });
    expect(result.current.baseContent).toBe("<p>cached full</p>");
    expect(mockFetchReadableContent).not.toHaveBeenCalled();
  });
});
