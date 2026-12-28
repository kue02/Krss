import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useFeedMenuActions } from "./useFeedMenuActions";
import type { Feed, Folder } from "@/types/api";

const { deleteFeed, moveFeedToFolder, showToast, updateFeedType, ApiError } =
  vi.hoisted(() => {
    class ApiError extends Error {
      status: number;
      constructor(message: string, status: number) {
        super(message);
        this.status = status;
      }
    }
    return {
      deleteFeed: vi.fn().mockResolvedValue(undefined),
      moveFeedToFolder: vi.fn().mockResolvedValue({}),
      showToast: vi.fn(),
      updateFeedType: vi.fn(),
      ApiError,
    };
  });

vi.mock("@/hooks/useFeeds", () => ({
  useFeeds: () => ({ data: allFeeds }),
  useDeleteFeed: () => ({ mutateAsync: deleteFeed }),
  useUpdateFeedType: () => ({ mutate: updateFeedType }),
}));

vi.mock("@/hooks/useFolders", () => ({
  useFolders: () => ({ data: allFolders }),
}));

vi.mock("@/api", () => ({
  ApiError,
  moveFeedToFolder,
  refreshFeeds: vi.fn().mockResolvedValue(undefined),
  isRefreshInProgress: () => false,
}));

vi.mock("@/stores/toast-store", () => ({ showToast }));

vi.mock("@/stores/editing-feed-store", () => ({
  useEditingFeedStore: () => ({ openForFeed: vi.fn() }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const pluginFeed: Feed = {
  id: "p1",
  title: "Miniflux 订阅",
  url: "https://reader.example.com/feed.xml",
  type: "article",
  sourceType: "plugin",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const localFeed: Feed = {
  id: "l1",
  title: "Local Feed",
  url: "https://local.example.com/rss",
  type: "article",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const articleFolder: Folder = {
  id: "f1",
  name: "Tech",
  type: "article",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const pictureFolder: Folder = {
  id: "f2",
  name: "Pictures",
  type: "picture",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

let allFeeds: Feed[];
let allFolders: Folder[];

function setupWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useFeedMenuActions(), { wrapper });
}

describe("useFeedMenuActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    allFeeds = [pluginFeed, localFeed];
    allFolders = [articleFolder, pictureFolder];
  });

  it("删除托管订阅：调用删除接口，成功不弹错误提示", async () => {
    const { result } = setupWrapper();

    await act(async () => {
      await result.current.onDelete("p1");
    });

    expect(deleteFeed).toHaveBeenCalledWith("p1");
    expect(showToast).not.toHaveBeenCalled();
  });

  it("删除失败：toast 回显后端 / 上游错误原文", async () => {
    deleteFeed.mockRejectedValueOnce(
      new ApiError("Miniflux 拒绝请求：订阅仍被分类使用", 409),
    );
    const { result } = setupWrapper();

    await act(async () => {
      await result.current.onDelete("p1");
    });

    expect(showToast).toHaveBeenCalledWith(
      "Miniflux 拒绝请求：订阅仍被分类使用",
    );
  });

  it("移动托管订阅：跳过类型校验，可跨类型目录移动", async () => {
    const { result } = setupWrapper();

    await act(async () => {
      await result.current.onMoveToFolder("p1", "f2");
    });

    expect(moveFeedToFolder).toHaveBeenCalledWith("p1", "f2");
  });

  it("移动失败：toast 回显后端错误原文（嵌套 / 根目录拒绝等）", async () => {
    moveFeedToFolder.mockRejectedValueOnce(
      new ApiError("不支持嵌套文件夹", 400),
    );
    const { result } = setupWrapper();

    await act(async () => {
      await result.current.onMoveToFolder("p1", "f2");
    });

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith("不支持嵌套文件夹"),
    );
  });

  it("本地订阅移到不同类型文件夹：不调用移动接口", async () => {
    const { result } = setupWrapper();

    await act(async () => {
      await result.current.onMoveToFolder("l1", "f2");
    });

    expect(moveFeedToFolder).not.toHaveBeenCalled();
  });
});
