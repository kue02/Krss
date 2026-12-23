import { describe, expect, it } from "vitest";

import type { Entry } from "@/types/api";
import type { DecisionLabel } from "@/api";
import {
  buildDecisionGroups,
  classifyDecision,
  isReadingProfileEmpty,
} from "@/lib/decision-groups";

function makeEntry(id: string): Entry {
  return {
    id,
    feedId: "f1",
    read: false,
    starred: false,
    muted: false,
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
  };
}

function label(
  entryId: string,
  want: number,
  skipProb: number,
  confidence = 0.9,
): DecisionLabel {
  return { entryId, want, skipProb, confidence };
}

describe("classifyDecision 阈值口径", () => {
  it("want >= 0.5 且 skipProb < 0.5 → 值得读", () => {
    expect(classifyDecision(label("1", 0.5, 0.4))).toBe("want");
    expect(classifyDecision(label("2", 0.9, 0.05))).toBe("want");
  });

  it("skipProb >= 0.7 或 want < 0.25 → 折叠", () => {
    expect(classifyDecision(label("1", 0.3, 0.7))).toBe("fold");
    expect(classifyDecision(label("2", 0.2, 0.4))).toBe("fold");
  });

  it("其余已判定 → 普通；未判定 → 普通", () => {
    expect(classifyDecision(label("1", 0.4, 0.4))).toBe("rest");
    expect(classifyDecision(undefined)).toBe("rest");
  });

  it("边界值：want 正好 0.5 算值得读；skipProb 正好 0.7 算折叠", () => {
    expect(classifyDecision(label("1", 0.5, 0.49))).toBe("want");
    expect(classifyDecision(label("2", 0.3, 0.7))).toBe("fold");
  });
});

describe("buildDecisionGroups 分组", () => {
  const entries = [
    makeEntry("a"), // want 0.8
    makeEntry("b"), // want 0.6
    makeEntry("c"), // fold skip 0.8
    makeEntry("d"), // rest
    makeEntry("e"), // 未判定 → rest
  ];
  const labels: Record<string, DecisionLabel> = {
    a: label("a", 0.8, 0.1),
    b: label("b", 0.6, 0.2),
    c: label("c", 0.3, 0.8),
    d: label("d", 0.4, 0.3),
  };

  it("值得读置顶并按 want 降序，其余保持原序，折叠收进 folded", () => {
    const groups = buildDecisionGroups(entries, labels, true);
    expect(groups.want.map((e) => e.id)).toEqual(["a", "b"]);
    expect(groups.rest.map((e) => e.id)).toEqual(["d", "e"]);
    expect(groups.folded.map((e) => e.id)).toEqual(["c"]);
  });

  it("foldLow 关闭时折叠条目回到其余，不进 folded", () => {
    const groups = buildDecisionGroups(entries, labels, false);
    expect(groups.folded).toHaveLength(0);
    expect(groups.rest.map((e) => e.id)).toEqual(["c", "d", "e"]);
  });

  it("标签缺失的条目不影响分组顺序", () => {
    const groups = buildDecisionGroups([makeEntry("x")], {}, true);
    expect(groups.want).toHaveLength(0);
    expect(groups.folded).toHaveLength(0);
    expect(groups.rest.map((e) => e.id)).toEqual(["x"]);
  });
});

describe("isReadingProfileEmpty", () => {
  it("两段都空（含纯空白）→ true", () => {
    expect(isReadingProfileEmpty(null)).toBe(true);
    expect(isReadingProfileEmpty({ interests: "", skip: "   " })).toBe(true);
  });

  it("任一段有内容 → false", () => {
    expect(isReadingProfileEmpty({ interests: "设计", skip: "" })).toBe(false);
    expect(isReadingProfileEmpty({ interests: "", skip: "八卦" })).toBe(false);
  });
});
