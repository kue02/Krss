/**
 * 阅读判定分组（「值得读」视图）。
 *
 * 阈值口径与后端判定服务一致，集中在这一个模块导出，前后端不各自硬编码：
 * - 值得读：`want >= 0.5 && skipProb < 0.5`
 * - 折叠：`skipProb >= 0.7 || want < 0.25`
 * - 其余：普通（未判定也归普通）
 *
 * 折叠 ≠ 删除 ≠ 标已读：条目仍在库里，展开可见。
 */

import type { Entry } from "@/types/api";
import type { DecisionLabel } from "@/api";

/** 值得读：想读程度下限 */
export const DECISION_WANT_MIN = 0.5;
/** 值得读：命中「不想看」概率上限 */
export const DECISION_SKIP_MAX = 0.5;
/** 折叠：命中「不想看」概率下限 */
export const DECISION_FOLD_SKIP_MIN = 0.7;
/** 折叠：想读程度上限 */
export const DECISION_FOLD_WANT_MAX = 0.25;

export type DecisionGroup = "want" | "rest" | "fold";

/** 单条判定归类；没有标签（未判定）一律归 rest。 */
export function classifyDecision(label: DecisionLabel | undefined): DecisionGroup {
  if (!label) return "rest";
  if (label.want >= DECISION_WANT_MIN && label.skipProb < DECISION_SKIP_MAX) {
    return "want";
  }
  if (label.skipProb >= DECISION_FOLD_SKIP_MIN || label.want < DECISION_FOLD_WANT_MAX) {
    return "fold";
  }
  return "rest";
}

export interface DecisionGroups {
  /** 值得读（置顶，按 want 降序） */
  want: Entry[];
  /** 其余：保持列表原有顺序，未判定也在这里 */
  rest: Entry[];
  /** 已折叠（视图 foldLow 为真时才收集；默认收起） */
  folded: Entry[];
}

/**
 * 把当前已加载条目按判定分三组。
 *
 * @param entries 列表当前条目（后端已按 want 降序、未判定排最后）
 * @param labels entryId → 判定标签（只含已判定条目）
 * @param foldLow 视图是否开启「折叠低判定分」
 */
export function buildDecisionGroups(
  entries: Entry[],
  labels: Record<string, DecisionLabel>,
  foldLow: boolean,
): DecisionGroups {
  const want: Entry[] = [];
  const rest: Entry[] = [];
  const folded: Entry[] = [];

  for (const entry of entries) {
    const group = classifyDecision(labels[entry.id]);
    if (group === "want") {
      want.push(entry);
    } else if (group === "fold" && foldLow) {
      folded.push(entry);
    } else {
      rest.push(entry);
    }
  }

  // 值得读组内按 want 降序；其余 / 折叠保持后端给的原有顺序
  want.sort((a, b) => {
    const la = labels[a.id];
    const lb = labels[b.id];
    return (lb?.want ?? 0) - (la?.want ?? 0);
  });

  return { want, rest, folded };
}

/** 阅读画像是否为空（两段都去掉空白后为空 = 不判定）。 */
export function isReadingProfileEmpty(profile: {
  interests: string;
  skip: string;
} | null | undefined): boolean {
  if (!profile) return true;
  return !profile.interests.trim() && !profile.skip.trim();
}
