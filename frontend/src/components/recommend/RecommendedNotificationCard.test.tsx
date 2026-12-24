import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry, Feed } from "@/types/api";

const mockState = vi.hoisted(() => ({ transparent: false }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("m3-ripple", () => ({
  Ripple: () => null,
}));

vi.mock("@/hooks/useIsR18", () => ({
  useIsR18: () => false,
}));

vi.mock("@/hooks/useFeedMenuActions", () => ({
  useFeedMenuActions: () => ({ folders: [] }),
}));

vi.mock("@/hooks/useMobileLongPress", () => ({
  useMobileLongPress: () => ({
    touchHandlers: {},
    consumeClick: () => false,
  }),
}));

vi.mock("@/hooks/useUISettings", () => ({
  useUISettingKey: (key: string) => {
    if (key === "transparentEntryCards") return mockState.transparent;
    if (key === "unreadStyle") return "badge";
    return undefined;
  },
}));

vi.mock("@/components/entry-list/entry-source-jump", () => ({
  useEntrySourceJump: () => ({ sourceProps: {} }),
}));

vi.mock("@/components/entry-list/EntryListItem", () => ({
  EntryContextMenuContent: () => null,
  SOCIAL_COLLAPSED_PX: 300,
  SOCIAL_CLIPPED_SLACK_PX: 8,
}));

vi.mock("@/components/entry-list/unread-indicator", () => ({
  UnreadIndicator: ({ children }: { children?: React.ReactNode }) => (
    <span data-testid="unread-indicator">{children}</span>
  ),
  unreadRowClass: () => "",
}));

vi.mock("@/components/entry-list/EntryBriefLine", () => ({
  EntryBriefLine: () => null,
}));

vi.mock("@/components/entry-list/EntryFeedbackButtons", () => ({
  EntryFeedbackButtons: () => null,
  entryFeedbackHoverClass: "",
}));

vi.mock("@/components/entry-list/EntryReasonChips", () => ({
  EntryReasonChips: () => null,
}));

vi.mock("@/components/entry-list/EntryRuleBadge", () => ({
  EntryRuleBadge: () => null,
}));

vi.mock("@/components/entry-list/quality-badges", () => ({
  QualityBadges: () => null,
}));

vi.mock("@/components/entry-list/machine-translated-badge", () => ({
  MachineTranslatedBadge: () => null,
}));

vi.mock("@/components/r18/R18Blur", () => ({
  R18Blur: ({ children }: { children?: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/stores/translation-store", () => ({
  useTranslationStore: (selector: (state: unknown) => unknown) =>
    selector({ getTranslation: () => undefined }),
}));

vi.mock("@/lib/auto-translate", () => ({
  resolveEntryAutoTranslate: () => false,
}));

import { RecommendedNotificationCard } from "./RecommendedNotificationCard";

function makeEntry(extra: Partial<Entry> = {}): Entry {
  return {
    id: "n1",
    feedId: "f1",
    title: "MrRSS v1.4.6",
    url: "https://example.com/n1",
    content: "<p>notification body</p>",
    publishedAt: new Date(2026, 11, 24, 10, 5).toISOString(),
    read: false,
    starred: false,
    muted: false,
    createdAt: new Date(2026, 11, 24, 10, 5).toISOString(),
    updatedAt: new Date(2026, 11, 24, 10, 5).toISOString(),
    ...extra,
  } as Entry;
}

function makeFeed(): Feed {
  return {
    id: "f1",
    title: "MrRSS",
    url: "https://example.com/feed.xml",
    type: "notification",
  } as Feed;
}

function renderCard(
  props: Partial<React.ComponentProps<typeof RecommendedNotificationCard>> = {},
) {
  return render(
    <RecommendedNotificationCard
      entry={makeEntry()}
      feed={makeFeed()}
      onSelect={() => undefined}
      {...props}
    />,
  );
}

describe("RecommendedNotificationCard —— 对齐通知视图原生样式", () => {
  beforeEach(() => {
    mockState.transparent = false;
  });

  it("卡片流排布沿用通知视图圆角卡片、UnreadIndicator 与 HH:MM 时刻", () => {
    renderCard({ notificationLayout: "cards" });
    const card = screen.getByTestId("recommend-notification-card");
    expect(card.getAttribute("data-notification-layout")).toBe("cards");
    expect(card.className).toContain("rounded-[14px]");
    expect(card.className).toContain("p-3");
    expect(card.className).toContain("border-border/60");
    expect(card.className).toContain("bg-card");
    expect(screen.getByTestId("unread-indicator")).toBeTruthy();
    expect(card.querySelector("[data-timeline-time]")?.textContent).toBe("10:05");
    expect(card.querySelector('[data-content-type-badge="notification"]')).toBeTruthy();
  });

  it("时间轴排布沿用通知时间轴行样式", () => {
    renderCard({ notificationLayout: "timeline" });
    const card = screen.getByTestId("recommend-notification-card");
    expect(card.className).toContain("rounded-[10px]");
    expect(card.className).toContain("p-2.5");
    expect(card.className).toContain("border-transparent");
    expect(card.className).not.toContain("rounded-[14px]");
    expect(card.className).not.toContain("bg-card");
  });

  it("透明条目下选中态只保留边框，不铺白色背景和投影", () => {
    mockState.transparent = true;
    renderCard({ notificationLayout: "cards", isSelected: true });
    const card = screen.getByTestId("recommend-notification-card");
    expect(card.className).toContain("border-primary/40");
    expect(card.className).not.toContain("bg-card");
    expect(card.className).not.toContain("shadow-nf");
  });

  it("时间轴排布选中态同样只保留边框", () => {
    renderCard({ notificationLayout: "timeline", isSelected: true });
    const card = screen.getByTestId("recommend-notification-card");
    expect(card.className).toContain("border-border/60");
    expect(card.className).not.toContain("bg-card");
    expect(card.className).not.toContain("shadow-nf");
  });

  it("正文预览沿用通知视图的折叠行数与默认折叠态", () => {
    renderCard({ collapse: "2" });
    const body = screen.getByTestId("recommend-notification-body");
    expect(body.getAttribute("data-expanded")).toBe("false");
    expect(body.getAttribute("style")).toContain("-webkit-line-clamp: 2");
  });

  it("collapse=full 时不钳制也不显示展开按钮", () => {
    renderCard({ collapse: "full" });
    const body = screen.getByTestId("recommend-notification-body");
    expect(body.getAttribute("data-expanded")).toBe("false");
    expect(body.getAttribute("style")).toBeNull();
    expect(screen.queryByTestId("recommend-notification-toggle")).toBeNull();
  });
});