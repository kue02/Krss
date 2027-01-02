import { render, renderHook, screen } from "@testing-library/react";
import { act, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { submitQualityFeedback } from "@/api";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useQualityStore } from "@/stores/quality-store";
import { useToasts } from "@/stores/toast-store";
import type { EntryQualityItem, QualityFeedbackResponse } from "@/types/settings";
import {
  CategoryWhy,
  FlagWhy,
  QualityBadges,
  QualityWhy,
  qualityTone,
} from "./quality-badges";

vi.mock("@/api", () => ({
  submitQualityFeedback: vi.fn(),
}));

// jsdom 不驱动 React Aria Popover 的开合，这里把 Popover 三件套替身成恒渲染内联内容，
// Chip 等其余 HeroUI 组件保持真实实现（与 AboutSettings.test 同口径）。
vi.mock("@heroui/react", async () => {
  const actual = await vi.importActual<typeof import("@heroui/react")>(
    "@heroui/react",
  );
  return {
    ...actual,
    Popover: {
      Root: ({ children }: { children: ReactNode }) => <>{children}</>,
      Trigger: ({
        render,
        children,
        ...rest
      }: {
        render?: (props: Record<string, unknown>) => ReactNode;
        children?: ReactNode;
        [key: string]: unknown;
      }) => <span {...rest}>{render ? render({}) : children}</span>,
      Content: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      const kv = Object.entries(opts)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",");
      return `${key}:${kv}`;
    },
  }),
}));

function label(partial: Partial<EntryQualityItem>): EntryQualityItem {
  return {
    title: "t",
    quality: 85,
    category: "教程",
    isAd: false,
    adProb: 0,
    isClickbait: false,
    clickbaitProb: 0,
    confidence: 0.9,
    model: "jev",
    providerName: "typesafe",
    ...partial,
  };
}

function renderBadges() {
  return render(
    <TooltipProvider>
      <QualityBadges entryId="e1" />
    </TooltipProvider>,
  );
}

function feedbackResponse(
  overrides: Partial<EntryQualityItem> = {},
): QualityFeedbackResponse {
  return {
    item: label({ quality: 71, ...overrides }),
    feedbackId: 42,
    appliedAction: "too_high",
  };
}

describe("qualityTone 分档", () => {
  it("≥75 绿、40–74 黄、<40 红", () => {
    expect(qualityTone(75)).toBe("success");
    expect(qualityTone(74)).toBe("warning");
    expect(qualityTone(40)).toBe("warning");
    expect(qualityTone(39)).toBe("danger");
  });
});

describe("QualityBadges 渲染", () => {
  beforeEach(() => {
    useQualityStore.setState({ labels: {} });
  });

  it("未打分不显示任何东西", () => {
    const { container } = renderBadges();
    expect(container.querySelector("[data-entry-quality]")).toBeNull();
  });

  it("已打分显示质量分 + 分类", () => {
    useQualityStore.setState({ labels: { e1: label({ quality: 85, category: "教程" }) } });
    const { container } = renderBadges();
    expect(container.querySelector("[data-entry-quality]")).not.toBeNull();
    expect(screen.getByText("entry.quality_score:score=85")).toBeTruthy();
    expect(screen.getAllByText("教程").length).toBeGreaterThan(0);
  });

  it("带 error 的未打分条目不渲染徽章", () => {
    useQualityStore.setState({
      labels: { e1: label({ quality: 0, error: "boom", category: "" }) },
    });
    const { container } = renderBadges();
    expect(container.querySelector("[data-entry-quality]")).toBeNull();
  });

  it("真实 0 分仍渲染 0 分徽章", () => {
    useQualityStore.setState({
      labels: { e1: label({ quality: 0, category: "货真价实的干货" }) },
    });
    const { container } = renderBadges();
    expect(container.querySelector("[data-entry-quality]")).not.toBeNull();
    expect(screen.getByText("entry.quality_score:score=0")).toBeTruthy();
  });

  it("推广 / 标题党各显示警示 Chip", () => {
    useQualityStore.setState({
      labels: { e1: label({ isAd: true, isClickbait: true, category: "" }) },
    });
    const { container } = renderBadges();
    expect(container.querySelectorAll('[data-entry-quality] span').length).toBeGreaterThan(0);
    expect(screen.getAllByText("entry.quality_ad").length).toBeGreaterThan(0);
    expect(screen.getAllByText("entry.quality_clickbait").length).toBeGreaterThan(0);
  });
});

describe("CategoryWhy 分类展示", () => {
  const FIVE_CATEGORIES: [string, string][] = [
    ["货真价实的干货", "entry.quality_cat_def_value"],
    ["新闻资讯", "entry.quality_cat_def_news"],
    ["教程", "entry.quality_cat_def_tutorial"],
    ["评测", "entry.quality_cat_def_review"],
    ["观点评论", "entry.quality_cat_def_opinion"],
  ];

  it("五类内容形态都能映射到分类定义", () => {
    for (const [category, defKey] of FIVE_CATEGORIES) {
      render(<CategoryWhy item={label({ category })} />);
      expect(screen.getByText(defKey)).toBeTruthy();
    }
  });

  it("历史分类「推广软文」仍可渲染定义文本，不崩", () => {
    render(<CategoryWhy item={label({ category: "推广软文" })} />);
    expect(screen.getByText("entry.quality_cat_def_promo")).toBeTruthy();
  });

  it("按后端返回的概率列表动态渲染，不硬编码选项数", () => {
    render(
      <CategoryWhy
        item={label({
          category: "教程",
          details: {
            categoryEvidence: {
              probabilities: { 教程: 0.6, 新闻资讯: 0.3, 评测: 0.1 },
            },
          },
        })}
      />,
    );
    expect(screen.getByText("教程")).toBeTruthy();
    expect(screen.getByText("新闻资讯")).toBeTruthy();
    expect(screen.getByText("评测")).toBeTruthy();
    expect(screen.getByText("entry.quality_cat_probs")).toBeTruthy();
  });

  it("无 categoryEvidence 的旧记录显示无明细提示", () => {
    render(<CategoryWhy item={label({ category: "教程" })} />);
    expect(screen.getByText("entry.quality_cat_no_detail")).toBeTruthy();
  });
});

describe("FlagWhy 概率语义", () => {
  it("有有效概率时显示概率百分比", () => {
    render(
      <FlagWhy
        labelKey="entry.quality_ad"
        defKey="entry.quality_ad_def"
        evidence={{ noul: 0.72, confidence: 0.9 }}
      />,
    );
    expect(screen.getByText("entry.quality_flag_prob:prob=72")).toBeTruthy();
    expect(screen.getByText("entry.quality_flag_conf:conf=90")).toBeTruthy();
    expect(screen.queryByText("entry.quality_flag_bool_only")).toBeNull();
  });

  it("只有布尔判定、没有概率时不显示百分比，显示无概率说明", () => {
    render(
      <FlagWhy
        labelKey="entry.quality_ad"
        defKey="entry.quality_ad_def"
        evidence={{}}
      />,
    );
    expect(screen.getByText("entry.quality_flag_bool_only")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.queryByText("entry.quality_flag_prob")).toBeNull();
  });

  it("概率为非法值时不显示伪置信度，按无概率说明处理", () => {
    render(
      <FlagWhy
        labelKey="entry.quality_clickbait"
        defKey="entry.quality_clickbait_def"
        evidence={{ noul: NaN }}
      />,
    );
    expect(screen.getByText("entry.quality_flag_bool_only")).toBeTruthy();
    expect(screen.queryByText("entry.quality_flag_prob")).toBeNull();
  });

  it("后端 probSource 为 boolean-only 但无 evidence 时也显示无概率说明", () => {
    render(
      <FlagWhy
        labelKey="entry.quality_ad"
        defKey="entry.quality_ad_def"
        evidence={undefined}
        probSource="boolean-only"
      />,
    );
    expect(screen.getByText("entry.quality_flag_bool_only")).not.toBeNull();
    expect(screen.queryByText("entry.quality_flag_no_detail")).toBeNull();
  });

  it("evidence 缺失时显示无明细提示", () => {
    render(
      <FlagWhy
        labelKey="entry.quality_ad"
        defKey="entry.quality_ad_def"
        evidence={undefined}
      />,
    );
    expect(screen.getByText("entry.quality_flag_no_detail")).toBeTruthy();
    expect(screen.queryByText("entry.quality_flag_bool_only")).toBeNull();
  });
});

describe("QualityWhy 证据落地", () => {
  it("普通模型的嵌套维度对象（{score, why}）也能显示分项分", () => {
    render(
      <QualityWhy
        item={label({
          details: {
            dimensions: {
              value: { score: 4, why: "信息密度高" },
              promotion: { score: 0, why: "无推广" },
            },
            weights: { value: 0.45, promotion: 0.15 },
          },
        })}
      />,
    );
    expect(screen.getByText(/4\/4/)).toBeTruthy();
    expect(screen.getByText(/0\/4/)).toBeTruthy();
  });

  it("展示已核对引文", () => {
    render(
      <QualityWhy
        item={label({
          details: { evidence: ["原文片段甲", "原文片段乙"] },
        })}
      />,
    );
    expect(screen.getByText("“原文片段甲”")).toBeTruthy();
    expect(screen.getByText("“原文片段乙”")).toBeTruthy();
  });

  it("有未落地引文时显示带条数的警告", () => {
    render(
      <QualityWhy
        item={label({
          details: {
            evidence: ["已核对引文"],
            evidenceRejected: ["被拒引文甲", "被拒引文乙"],
          },
        })}
      />,
    );
    expect(screen.getByText("entry.quality_why_evidence_rejected:count=2")).toBeTruthy();
  });

  it("evidenceGrounded 为 false 且无条数时显示通用警告", () => {
    render(
      <QualityWhy
        item={label({ details: { evidence: ["已核对引文"], evidenceGrounded: false } })}
      />,
    );
    expect(screen.getByText("entry.quality_why_evidence_rejected_generic")).toBeTruthy();
    expect(screen.queryByText("entry.quality_why_evidence_rejected")).toBeNull();
  });

  it("evidenceCapApplied 为 true 时显示封顶说明", () => {
    render(
      <QualityWhy
        item={label({ details: { evidenceCapApplied: true } })}
      />,
    );
    expect(screen.getByText("entry.quality_why_evidence_capped")).toBeTruthy();
  });

  it("有评分版本时显示版本小字，无值不显示", () => {
    const { rerender } = render(
      <QualityWhy item={label({ details: { scoreVersion: "v2.1" } })} />,
    );
    expect(screen.getByText("entry.quality_why_version:version=v2.1")).toBeTruthy();

    rerender(<QualityWhy item={label({ details: { rubric: "rubric-a" } })} />);
    expect(screen.getByText("entry.quality_why_version:version=rubric-a")).toBeTruthy();

    rerender(<QualityWhy item={label({})} />);
    expect(screen.queryByText("entry.quality_why_version")).toBeNull();
  });
});

describe("QualityBadges 纠错交互", () => {
  beforeEach(() => {
    useQualityStore.setState({ labels: {} });
    vi.mocked(submitQualityFeedback).mockReset();
  });

  const original = {
    quality: 85,
    category: "教程",
    isAd: false,
    isClickbait: false,
  };

  it("触发按钮仅在已打分且非 error 时显示", () => {
    const empty = renderBadges();
    expect(
      empty.container.querySelector("[data-testid=quality-feedback-trigger]"),
    ).toBeNull();

    act(() => {
      useQualityStore.setState({ labels: { e1: label({ error: "boom" }) } });
    });
    const errored = renderBadges();
    expect(
      errored.container.querySelector("[data-testid=quality-feedback-trigger]"),
    ).toBeNull();

    act(() => {
      useQualityStore.setState({ labels: { e1: label({}) } });
    });
    const scored = renderBadges();
    expect(
      scored.container.querySelector("[data-testid=quality-feedback-trigger]"),
    ).not.toBeNull();
  });

  it("点「分偏高」调用 feedback 并写回 store，toast 带撤销且撤销传 feedbackId", async () => {
    useQualityStore.setState({ labels: { e1: label({ quality: 85, category: "教程" }) } });
    vi.mocked(submitQualityFeedback).mockResolvedValue(feedbackResponse({ quality: 71 }));
    renderBadges();

    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-too_high"));
    });

    expect(submitQualityFeedback).toHaveBeenCalledWith({
      entryId: "e1",
      action: "too_high",
    });
    expect(useQualityStore.getState().labels.e1!.quality).toBe(71);

    const { result } = renderHook(() => useToasts());
    const actionToast = result.current.find((t) => t.actionLabel === "feedback.undo");
    expect(actionToast).toBeTruthy();
    expect(typeof actionToast?.onClick).toBe("function");

    await act(async () => {
      actionToast?.onClick?.();
    });
    expect(submitQualityFeedback).toHaveBeenNthCalledWith(2, {
      entryId: "e1",
      action: "undo",
      feedbackId: 42,
    });
  });

  it("连续纠错只保留最新一条带撤销的 toast", async () => {
    useQualityStore.setState({ labels: { e1: label({ quality: 85 }) } });
    vi.mocked(submitQualityFeedback)
      .mockResolvedValueOnce(feedbackResponse({ quality: 71 }))
      .mockResolvedValueOnce(feedbackResponse({ quality: 60 }));
    renderBadges();

    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-too_high"));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-too_low"));
    });

    const { result } = renderHook(() => useToasts());
    expect(
      result.current.filter((t) => t.actionLabel === "feedback.undo"),
    ).toHaveLength(1);
  });

  it("不是推广 / 不是标题党仅在对应 flag 为真时显示", () => {
    useQualityStore.setState({ labels: { e1: label({ isAd: true, isClickbait: false }) } });
    renderBadges();
    expect(screen.getByTestId("quality-feedback-not_ad")).toBeTruthy();
    expect(screen.queryByTestId("quality-feedback-not_clickbait")).toBeNull();
  });

  it("isClickbait 为真时显示不是标题党", () => {
    useQualityStore.setState({ labels: { e1: label({ isAd: false, isClickbait: true }) } });
    renderBadges();
    expect(screen.queryByTestId("quality-feedback-not_ad")).toBeNull();
    expect(screen.getByTestId("quality-feedback-not_clickbait")).toBeTruthy();
  });

  it("点分类按钮调用 set_category", async () => {
    useQualityStore.setState({ labels: { e1: label({ category: "教程" }) } });
    vi.mocked(submitQualityFeedback).mockResolvedValue(feedbackResponse({ category: "评测" }));
    renderBadges();

    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-category-评测"));
    });
    expect(submitQualityFeedback).toHaveBeenCalledWith({
      entryId: "e1",
      action: "set_category",
      category: "评测",
    });
  });

  it("annotate 原因与备注走 annotate 动作", async () => {
    useQualityStore.setState({ labels: { e1: label({}) } });
    vi.mocked(submitQualityFeedback).mockResolvedValue(feedbackResponse());
    renderBadges();

    // 先一键动作展开补充原因区
    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-too_high"));
    });

    await act(async () => {
      fireEvent.click(screen.getByText("entry.quality_feedback_reason_low_info"));
    });
    expect(submitQualityFeedback).toHaveBeenLastCalledWith({
      entryId: "e1",
      action: "annotate",
      reason: "low_info",
      note: undefined,
    });

    const input = screen.getByPlaceholderText(
      "entry.quality_feedback_note_placeholder",
    ) as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "有点水" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByText("actions.save"));
    });
    expect(submitQualityFeedback).toHaveBeenLastCalledWith({
      entryId: "e1",
      action: "annotate",
      reason: "low_info",
      note: "有点水",
    });
  });

  it("已纠正时显示恢复 AI 原判按钮，未纠正时不显示", () => {
    useQualityStore.setState({
      labels: { e1: label({ correction: { corrected: true, original } }) },
    });
    renderBadges();
    expect(screen.getByTestId("quality-feedback-restore")).toBeTruthy();
  });

  it("未纠正时不显示恢复按钮", () => {
    useQualityStore.setState({ labels: { e1: label({}) } });
    renderBadges();
    expect(screen.queryByTestId("quality-feedback-restore")).toBeNull();
  });

  it("恢复 AI 原判调用 restore_ai", async () => {
    useQualityStore.setState({
      labels: { e1: label({ correction: { corrected: true, original } }) },
    });
    vi.mocked(submitQualityFeedback).mockResolvedValue(feedbackResponse());
    renderBadges();

    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-restore"));
    });
    expect(submitQualityFeedback).toHaveBeenCalledWith({
      entryId: "e1",
      action: "restore_ai",
    });
  });

  it("失败时弹错误 toast，store 不写回", async () => {
    useQualityStore.setState({ labels: { e1: label({ quality: 85 }) } });
    vi.mocked(submitQualityFeedback).mockRejectedValue(new Error("boom"));
    renderBadges();

    await act(async () => {
      fireEvent.click(screen.getByTestId("quality-feedback-too_high"));
    });
    expect(useQualityStore.getState().labels.e1!.quality).toBe(85);

    const { result } = renderHook(() => useToasts());
    expect(
      result.current.some(
        (t) => t.message === "entry.quality_feedback_failed" && t.tone === "danger",
      ),
    ).toBe(true);
  });

  it("已纠正条目重新打开浮层时展示原因/备注区并回填", () => {
    useQualityStore.setState({
      labels: {
        e1: label({
          category: "教程",
          correction: { corrected: true, reason: "soft_ad", note: "有带货链接", original },
        }),
      },
    });
    renderBadges();

    expect(screen.getByText("entry.quality_feedback_reason_title")).toBeTruthy();
    const input = screen.getByPlaceholderText(
      "entry.quality_feedback_note_placeholder",
    ) as HTMLInputElement;
    expect(input.value).toBe("有带货链接");
    expect(
      screen.getByText("entry.quality_feedback_reason_soft_ad"),
    ).toBeTruthy();
  });
});
