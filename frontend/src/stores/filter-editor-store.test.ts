import { beforeEach, describe, expect, it } from "vitest";
import {
  useFilterEditorStore,
} from "@/stores/filter-editor-store";
import type { FilterRule } from "@/types/filters";

function makeView(overrides: Partial<FilterRule> = {}): FilterRule {
  return {
    id: "view-worth",
    name: "值得读",
    enabled: true,
    position: 0,
    kind: "view",
    scopeType: "all",
    conditions: [],
    actions: {},
    sort: "decision",
    foldLow: true,
    matchCount: 0,
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
    ...overrides,
  };
}

describe("filter-editor-store", () => {
  beforeEach(() => {
    useFilterEditorStore.getState().close();
  });

  it("openEdit 回填视图的判定排序与折叠低判定分（保存时不冲掉）", () => {
    useFilterEditorStore.getState().openEdit(makeView());
    const draft = useFilterEditorStore.getState().draft;
    expect(draft?.sort).toBe("decision");
    expect(draft?.foldLow).toBe(true);
  });

  it("openEdit 回填普通视图的默认排序", () => {
    useFilterEditorStore.getState().openEdit(
      makeView({ name: "资讯", sort: "", foldLow: false }),
    );
    const draft = useFilterEditorStore.getState().draft;
    expect(draft?.sort).toBe("");
    expect(draft?.foldLow).toBe(false);
  });
});