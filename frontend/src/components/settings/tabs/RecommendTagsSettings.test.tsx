import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getRecommendPreferences,
  listTags,
  updateRecommendPreferences,
  updateTag,
} from "@/api";
import { RecommendTagsSettings } from "./RecommendTagsSettings";

vi.mock("@/api", () => ({
  ApiError: class ApiError extends Error {},
  getRecommendPreferences: vi.fn(),
  updateRecommendPreferences: vi.fn(),
  listTags: vi.fn(),
  createTag: vi.fn(),
  updateTag: vi.fn(),
  deleteTag: vi.fn(),
  mergeTags: vi.fn(),
  getTagEntries: vi.fn(),
}));
vi.mock("@/hooks/useFeeds", () => ({
  useFeeds: () => ({ data: [{ id: "feed-1", title: "示例订阅" }] }),
}));

const prefs = {
  topicLevels: { 科技: "more" },
  feedLevels: {},
  dailySourceCap: 5,
  explorationEnabled: true,
  newSourceEnabled: true,
  revisitEnabled: true,
  sessionStableMinutes: 30,
};

describe("RecommendTagsSettings", () => {
  beforeEach(() => {
    vi.mocked(getRecommendPreferences).mockResolvedValue({ ...prefs });
    vi.mocked(updateRecommendPreferences).mockResolvedValue({ ...prefs });
    vi.mocked(updateTag).mockResolvedValue({} as never);
    vi.mocked(listTags).mockResolvedValue({
      tags: [
        {
          id: "7",
          name: "科技",
          slug: "tech",
          type: "topic",
          aliases: [],
          description: "",
          refCount: 4,
          status: "active",
          preference: "",
          firstSeenAt: "",
          createdAt: "",
          updatedAt: "",
        },
      ],
    });
  });

  it("加载推荐设置、展示主题与订阅档位并可保存", async () => {
    render(<RecommendTagsSettings />);
    expect(await screen.findByText("科技")).toBeTruthy();
    expect(screen.getByText("示例订阅")).toBeTruthy();
    const save = screen.getByRole("button", { name: "actions.save" });
    fireEvent.click(save);
    await waitFor(() =>
      expect(updateRecommendPreferences).toHaveBeenCalledWith(prefs),
    );
  });

  it("切换到主题标签可查看标签并更新偏好", async () => {
    render(<RecommendTagsSettings />);
    await screen.findByText("科技");
    fireEvent.click(screen.getByRole("tab", { name: "recommend_settings.tab_tags" }));
    expect(await screen.findByText("科技")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "recommend_settings.pref_focus" }));
    await waitFor(() =>
      expect(updateTag).toHaveBeenCalledWith("7", { preference: "focus" }),
    );
  });
});
