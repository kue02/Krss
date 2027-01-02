import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EntryFeedbackButtons, entryFeedbackHoverClass } from "./EntryFeedbackButtons";
import {
  feedbackAdjustTrayId,
  makeFeedbackAdjustKey,
  useFeedbackAdjustStore,
} from "@/stores/feedback-adjust-store";
import type { Entry } from "@/types/api";

const hoisted = vi.hoisted(() => {
  const tFn = (key: string) => key;
  return {
    tFn,
    setInterestedMutate: vi.fn(
      (_vars: unknown, opts?: { onSuccess?: () => void; onError?: () => void }) => {
        opts?.onSuccess?.();
      },
    ),
    setNotInterestedMutate: vi.fn(
      (_vars: unknown, opts?: { onSuccess?: () => void; onError?: () => void }) => {
        opts?.onSuccess?.();
      },
    ),
    optionsApi: {
      getRecommendFeedbackOptions: vi.fn(async () => ({
        entryId: "e1",
        feed: { id: "f1", title: "订阅" },
        author: { key: "author-key", label: "作者" },
        tags: [{ id: "t1", name: "标签", slug: "tag" }],
        notInterested: true,
        moreLike: false,
      })),
      createRecommendConstraint: vi.fn(),
    },
  };
});

vi.mock("@/hooks/useEntries", () => ({
  useSetInterested: () => ({ mutate: hoisted.setInterestedMutate }),
  useSetNotInterested: () => ({ mutate: hoisted.setNotInterestedMutate }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: hoisted.tFn }),
}));

vi.mock("@/api", () => hoisted.optionsApi);

vi.mock("@/stores/toast-store", () => ({ showToast: vi.fn() }));

const baseEntry: Entry = {
  id: "e1",
  feedId: "f1",
  title: "条目",
  content: "",
  read: false,
  starred: false,
  muted: false,
  publishedAt: "2026-12-24T00:00:00Z",
  createdAt: "2026-12-24T00:00:00Z",
  updatedAt: "2026-12-24T00:00:00Z",
};

function renderButtons(entry: Entry, adjustScope?: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <EntryFeedbackButtons
        entry={entry}
        adjustScope={adjustScope}
        className={entryFeedbackHoverClass}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useFeedbackAdjustStore.setState({ activeKey: null });
});

describe("EntryFeedbackButtons", () => {
  it("直接渲染感兴趣 / 不感兴趣两个图标按钮，并带桌面悬停 / 移动端常显样式", () => {
    renderButtons(baseEntry);

    const interested = screen.getByTestId("entry-interested-button");
    const notInterested = screen.getByTestId("entry-not-interested-button");
    expect(interested.getAttribute("aria-label")).toBe("entry.interested");
    expect(notInterested.getAttribute("aria-label")).toBe("entry.not_interested");
    expect(interested.getAttribute("aria-pressed")).toBe("false");
    expect(notInterested.getAttribute("aria-pressed")).toBe("false");

    const wrapper = screen.getByTestId("entry-feedback-actions");
    expect(wrapper.className).toContain("sm:opacity-0");
    expect(wrapper.className).toContain("sm:group-hover:opacity-100");
  });

  it("点感兴趣调用 useSetInterested({value:true})，且不冒泡到卡片点击", () => {
    const onParentClick = vi.fn();
    render(
      <div onClick={onParentClick}>
        <QueryClientProvider client={new QueryClient()}>
          <EntryFeedbackButtons entry={baseEntry} />
        </QueryClientProvider>
      </div>,
    );

    fireEvent.click(screen.getByTestId("entry-interested-button"));
    expect(hoisted.setInterestedMutate).toHaveBeenCalledTimes(1);
    expect(hoisted.setInterestedMutate).toHaveBeenCalledWith(
      { id: "e1", value: true },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it("已感兴趣时再点 = 撤销（value:false），aria-pressed=true", () => {
    renderButtons({ ...baseEntry, interested: true });

    const interested = screen.getByTestId("entry-interested-button");
    expect(interested.getAttribute("aria-pressed")).toBe("true");
    expect(interested.getAttribute("aria-label")).toBe("entry.interested_off");
    expect(interested.className).toContain("text-emerald-600");

    fireEvent.click(interested);
    expect(hoisted.setInterestedMutate).toHaveBeenCalledWith(
      { id: "e1", value: false },
      expect.anything(),
    );
  });

  it("点不感兴趣调用 useSetNotInterested({value:true})；已不感兴趣时再点撤销", () => {
    const { rerender } = renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    expect(hoisted.setNotInterestedMutate).toHaveBeenCalledWith(
      { id: "e1", value: true },
      expect.anything(),
    );

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <EntryFeedbackButtons entry={{ ...baseEntry, notInterested: true }} />
      </QueryClientProvider>,
    );
    const notInterested = screen.getByTestId("entry-not-interested-button");
    expect(notInterested.getAttribute("aria-pressed")).toBe("true");
    expect(notInterested.className).toContain("text-destructive");
    fireEvent.click(notInterested);
    expect(hoisted.setNotInterestedMutate).toHaveBeenLastCalledWith(
      { id: "e1", value: false },
      expect.anything(),
    );
  });

  it("点不感兴趣成功后出现带「撤销 / 调整」的提示条", async () => {
    renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));

    await waitFor(() =>
      expect(screen.getByTestId("entry-feedback-banner")).toBeTruthy(),
    );
    expect(screen.getByTestId("feedback-undo")).toBeTruthy();
    expect(screen.getByTestId("feedback-adjust")).toBeTruthy();
  });

  it("提示条点撤销再次调 useSetNotInterested({value:false}) 并收起提示条", async () => {
    renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));

    fireEvent.click(screen.getByTestId("feedback-undo"));
    expect(hoisted.setNotInterestedMutate).toHaveBeenLastCalledWith(
      { id: "e1", value: false },
      expect.anything(),
    );
  });

  it("提示条点撤销时通过 onOptimisticUpdate 同步本地结果（搜索弹窗等视图不会残留踩高亮）", async () => {
    const onOptimisticUpdate = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EntryFeedbackButtons
          entry={baseEntry}
          onOptimisticUpdate={onOptimisticUpdate}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));
    onOptimisticUpdate.mockClear();

    fireEvent.click(screen.getByTestId("feedback-undo"));
    expect(onOptimisticUpdate).toHaveBeenCalledWith("e1", {
      notInterested: false,
    });
  });

  it("提示条点调整切换该条目的行内面板（不弹任何 dialog），再点收起", async () => {
    renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));

    const adjust = screen.getByTestId("feedback-adjust");
    expect(adjust.getAttribute("aria-expanded")).toBe("false");
    expect(adjust.getAttribute("aria-controls")).toBeNull();

    fireEvent.click(adjust);
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(
      makeFeedbackAdjustKey("default", "e1"),
    );
    expect(adjust.getAttribute("aria-expanded")).toBe("true");
    expect(adjust.getAttribute("aria-controls")).toBe(
      feedbackAdjustTrayId(makeFeedbackAdjustKey("default", "e1")),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hoisted.optionsApi.getRecommendFeedbackOptions).not.toHaveBeenCalled();

    fireEvent.click(adjust);
    expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
    expect(adjust.getAttribute("aria-expanded")).toBe("false");
  });

  it("同一条目在别处撤销（entry.notInterested true→false）时收起本实例提示条", async () => {
    const { rerender } = renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <EntryFeedbackButtons entry={{ ...baseEntry, notInterested: true }} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("entry-feedback-banner")).toBeTruthy();

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <EntryFeedbackButtons entry={{ ...baseEntry, notInterested: false }} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.queryByTestId("entry-feedback-banner")).toBeNull(),
    );
  });

  it("面板展开时焦点在「调整」按钮上按键不再冒泡到全局/列表快捷键", async () => {
    const windowKeyDown = vi.fn();
    window.addEventListener("keydown", windowKeyDown);
    try {
      renderButtons(baseEntry);
      fireEvent.click(screen.getByTestId("entry-not-interested-button"));
      await waitFor(() => screen.getByTestId("entry-feedback-banner"));
      const adjust = screen.getByTestId("feedback-adjust");
      fireEvent.click(adjust);
      expect(useFeedbackAdjustStore.getState().activeKey).toBe(
        makeFeedbackAdjustKey("default", "e1"),
      );
      fireEvent.keyDown(adjust, { key: "j" });
      fireEvent.keyDown(adjust, { key: "k" });
      expect(windowKeyDown).not.toHaveBeenCalled();
      expect(useFeedbackAdjustStore.getState().activeKey).toBe(
        makeFeedbackAdjustKey("default", "e1"),
      );
    } finally {
      window.removeEventListener("keydown", windowKeyDown);
    }
  });

  it("提示条点撤销收起提示条的同时关闭该条目的行内面板", async () => {
    renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));
    fireEvent.click(screen.getByTestId("feedback-adjust"));
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(
      makeFeedbackAdjustKey("default", "e1"),
    );

    fireEvent.click(screen.getByTestId("feedback-undo"));
    expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
  });

  it("点感兴趣成功后收起提示条并关闭本条目展开的行内面板", async () => {
    renderButtons(baseEntry);
    fireEvent.click(screen.getByTestId("entry-not-interested-button"));
    await waitFor(() => screen.getByTestId("entry-feedback-banner"));
    fireEvent.click(screen.getByTestId("feedback-adjust"));
    expect(useFeedbackAdjustStore.getState().activeKey).toBe(
      makeFeedbackAdjustKey("default", "e1"),
    );

    fireEvent.click(screen.getByTestId("entry-interested-button"));
    expect(useFeedbackAdjustStore.getState().activeKey).toBeNull();
    expect(screen.queryByTestId("entry-feedback-banner")).toBeNull();
  });

  it("同一条目多实例按 adjustScope 隔离：互不关闭，各自切换自己的面板", async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <EntryFeedbackButtons entry={baseEntry} adjustScope="list" />
        <EntryFeedbackButtons entry={baseEntry} adjustScope="search" />
      </QueryClientProvider>,
    );
    const notInterestedButtons = screen.getAllByTestId("entry-not-interested-button");
    for (const btn of notInterestedButtons) {
      fireEvent.click(btn);
    }
    await waitFor(() =>
      expect(screen.getAllByTestId("feedback-adjust")).toHaveLength(2),
    );

    const adjustButtons = screen.getAllByTestId("feedback-adjust");
    const listAdjust = adjustButtons[0]!;
    const searchAdjust = adjustButtons[1]!;
    fireEvent.click(searchAdjust);
    await waitFor(() =>
      expect(useFeedbackAdjustStore.getState().activeKey).toBe(
        makeFeedbackAdjustKey("search", "e1"),
      ),
    );
    expect(searchAdjust.getAttribute("aria-expanded")).toBe("true");
    expect(listAdjust.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(listAdjust);
    await waitFor(() =>
      expect(useFeedbackAdjustStore.getState().activeKey).toBe(
        makeFeedbackAdjustKey("list", "e1"),
      ),
    );
    expect(listAdjust.getAttribute("aria-expanded")).toBe("true");
    expect(searchAdjust.getAttribute("aria-expanded")).toBe("false");
  });
});
