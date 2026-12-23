import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { EntryPickerDialog } from "./EntryPickerDialog";

const { listEntriesMock, searchEntriesMock } = vi.hoisted(() => ({
  listEntriesMock: vi.fn(),
  searchEntriesMock: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/api", () => ({
  ApiError: class ApiError extends Error {},
  listEntries: listEntriesMock,
  searchEntries: searchEntriesMock,
}));

vi.mock("@/hooks/useFeeds", () => ({
  useFeeds: () => ({ data: [{ id: "feed-1", title: "天气源" }] }),
}));

const entries = [
  {
    id: "11",
    feedId: "feed-1",
    title: "寒潮预警",
    read: false,
    starred: false,
    muted: false,
    createdAt: "2026-12-23T08:00:00Z",
    updatedAt: "2026-12-23T08:00:00Z",
  },
  {
    id: "22",
    feedId: "feed-1",
    title: "读书笔记",
    read: false,
    starred: false,
    muted: false,
    createdAt: "2026-12-22T08:00:00Z",
    updatedAt: "2026-12-22T08:00:00Z",
  },
];

beforeEach(() => {
  listEntriesMock.mockReset();
  searchEntriesMock.mockReset();
  listEntriesMock.mockResolvedValue({ entries, hasMore: false });
  searchEntriesMock.mockResolvedValue({ entries: [entries[0]], hasMore: false });
});

afterEach(cleanup);

describe("EntryPickerDialog 选择条目预览", () => {
  it("打开时拉最近 50 条（含静音）；勾选后回传所选条目；搜索走 searchEntries", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <EntryPickerDialog open onClose={onClose} onConfirm={onConfirm} />,
    );

    await waitFor(() => expect(screen.getByText("寒潮预警")).toBeTruthy());
    expect(listEntriesMock).toHaveBeenCalledWith({
      limit: 50,
      includeMuted: true,
    });
    expect(screen.getByText("读书笔记")).toBeTruthy();

    // 搜索：输入关键词后防抖调用 searchEntries，只留匹配项
    fireEvent.change(screen.getByLabelText("automation.preview_picker_search"), {
      target: { value: "寒潮" },
    });
    await waitFor(() =>
      expect(searchEntriesMock).toHaveBeenCalledWith("寒潮", { limit: 50 }),
    );
    await waitFor(() => expect(screen.queryByText("读书笔记")).toBeNull());

    // 勾选并确认
    fireEvent.click(screen.getAllByRole("checkbox")[0]!);
    await waitFor(() => {
      const confirm = screen.getByText("automation.preview_picker_confirm");
      expect((confirm.closest("button") as HTMLButtonElement).disabled).toBe(false);
    });
    const confirm = screen.getByText("automation.preview_picker_confirm");
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith([entries[0]]);
    expect(onClose).toHaveBeenCalled();
  });

  it("未勾选时「用所选条目预览」禁用", async () => {
    render(
      <EntryPickerDialog open onClose={vi.fn()} onConfirm={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByText("寒潮预警")).toBeTruthy());
    const confirm = screen.getByText("automation.preview_picker_confirm");
    expect((confirm.closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});
