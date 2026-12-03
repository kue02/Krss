import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BiliCommentsSettingsSection } from "./BiliCommentsSettingsSection";

const mocks = vi.hoisted(() => ({
  fetchPluginCredentials: vi.fn(),
  savePluginCredential: vi.fn(),
  fetchPluginSettings: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/stores/settings-dirty-store", () => ({
  useSettingsDirty: vi.fn(),
}));

vi.mock("@/plugins/api", () => ({
  ApiError: class ApiError extends Error {},
  fetchPluginCredentials: mocks.fetchPluginCredentials,
  savePluginCredential: mocks.savePluginCredential,
  fetchPluginSettings: mocks.fetchPluginSettings,
}));

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchPluginCredentials.mockResolvedValue({ bilibili: { cookie: "" } });
  mocks.fetchPluginSettings.mockResolvedValue({ bili_cookie: "" });
  mocks.savePluginCredential.mockResolvedValue({ bilibili: { cookie: "" } });
});

describe("插件设置段 · B 站评论 Cookie（站点键 bilibili.cookie）", () => {
  it("读出已保存的站点 Cookie 并回填", async () => {
    mocks.fetchPluginCredentials.mockResolvedValue({
      bilibili: { cookie: "SESSDATA=abc; bili_jct=def" },
    });
    render(<BiliCommentsSettingsSection />);

    const input = (await screen.findByPlaceholderText(
      "SESSDATA=...; bili_jct=...",
    )) as HTMLTextAreaElement;
    await waitFor(() =>
      expect(input.value).toBe("SESSDATA=abc; bili_jct=def"),
    );
    expect(mocks.fetchPluginCredentials).toHaveBeenCalledWith("bilicomments");
    const saveButton = screen.getByText("actions.save") as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
  });

  it("站点键为空时兼容读一次旧插件键 bili_cookie", async () => {
    mocks.fetchPluginCredentials.mockResolvedValue({ bilibili: { cookie: "" } });
    mocks.fetchPluginSettings.mockResolvedValue({
      bili_cookie: "{{SECRET_legacy0001}}",
    });
    render(<BiliCommentsSettingsSection />);

    const input = (await screen.findByPlaceholderText(
      "SESSDATA=...; bili_jct=...",
    )) as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toBe("{{SECRET_legacy0001}}"));
    expect(mocks.fetchPluginSettings).toHaveBeenCalledWith("bilicomments");
  });

  it("修改后保存：写站点键 bilibili.cookie 并提示已保存", async () => {
    render(<BiliCommentsSettingsSection />);
    const input = (await screen.findByPlaceholderText(
      "SESSDATA=...; bili_jct=...",
    )) as HTMLTextAreaElement;

    fireEvent.change(input, { target: { value: "  SESSDATA=xyz  " } });
    fireEvent.click(screen.getByText("actions.save"));

    await waitFor(() =>
      expect(mocks.savePluginCredential).toHaveBeenCalledWith(
        "bilicomments",
        "bilibili",
        { cookie: "SESSDATA=xyz" },
      ),
    );
    expect(await screen.findByText("plugins.bili_comments.saved")).toBeTruthy();
  });
});
