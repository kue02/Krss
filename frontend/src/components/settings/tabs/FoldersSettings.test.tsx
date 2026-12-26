import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Folder } from "@/types/api";

const queryState = vi.hoisted(() => ({
  folders: [] as Folder[],
  isLoading: false,
}));

const { deleteFolders } = vi.hoisted(() => ({
  deleteFolders: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => {
      const map: Record<string, string> = {
        "folders.title": "文件夹 ({{count}})",
        "folders.delete_count": "删除 ({{count}})",
        "folders.deleting": "删除中...",
        "folders.delete_warning": "删除文件夹会同时删除其中的所有订阅源及文章",
        "folders.no_folders": "暂无文件夹",
        "folders.name": "文件夹名称",
        "folders.create_date": "创建日期",
        "folders.last_update": "最后更新",
      };
      let text = map[key] ?? key;
      if (params && typeof params.count !== "undefined") {
        text = text.replace("{{count}}", String(params.count));
      }
      return text;
    },
  }),
}));

vi.mock("@/api", () => ({
  listFolders: vi.fn(() => Promise.resolve(queryState.folders)),
  deleteFolders,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: () => ({
      data: queryState.folders,
      isLoading: queryState.isLoading,
      refetch: vi.fn(),
    }),
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  };
});

import { FoldersSettings } from "./FoldersSettings";

const baseFolders: Folder[] = [
  {
    id: "d1",
    name: "Articles",
    type: "article",
    createdAt: "2026-09-23T04:00:00Z",
    updatedAt: "2026-11-23T21:49:00Z",
  },
  {
    id: "d2",
    name: "周刊",
    type: "article",
    createdAt: "2026-09-23T04:00:00Z",
    updatedAt: "2026-11-23T21:49:00Z",
  },
];

function getDeleteButton(name: string): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

describe("FoldersSettings 文件夹设置", () => {
  beforeEach(() => {
    queryState.folders = baseFolders.map((f) => ({ ...f }));
    queryState.isLoading = false;
    deleteFolders.mockClear();
  });
  afterEach(cleanup);

  it("渲染文件夹列表，标题不带图标，警告条保留", () => {
    render(<FoldersSettings />);
    expect(screen.getByText("Articles")).toBeTruthy();
    expect(screen.getByText("周刊")).toBeTruthy();
    expect(screen.getByText(/删除文件夹会同时删除/)).toBeTruthy();

    const heading = screen.getByRole("heading", { name: /文件夹/ });
    expect(heading.querySelector("svg")).toBeNull();
    expect(heading.parentElement?.querySelector(".size-8")).toBeNull();
  });

  it("未勾选时删除按钮禁用；勾选后删除只传选中项", async () => {
    render(<FoldersSettings />);
    const deleteButton = getDeleteButton("删除 (0)");
    expect(deleteButton.disabled).toBe(true);

    const table = screen.getByRole("table");
    const firstRow = within(table).getAllByRole("row")[1]!;
    fireEvent.click(within(firstRow).getAllByRole("button")[0]!);

    await waitFor(() =>
      expect(getDeleteButton("删除 (1)").disabled).toBe(false),
    );
    fireEvent.click(getDeleteButton("删除 (1)"));
    await waitFor(() => expect(deleteFolders).toHaveBeenCalledWith(["d1"]));
  });
});
