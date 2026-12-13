import { describe, expect, it } from "vitest";
import { ApiError } from "@/api";
import { classifyAreaResult, describeInvokeError } from "./areaResult";

describe("classifyAreaResult（area 宿主的结果分派）", () => {
  it("空结果 / 只有一句话：toast", () => {
    expect(classifyAreaResult(null)).toEqual({ type: "none" });
    expect(classifyAreaResult({ kind: "", message: "" })).toEqual({ type: "none" });
    expect(classifyAreaResult({ kind: "", message: "好了" })).toEqual({
      type: "toast",
      message: "好了",
    });
    expect(classifyAreaResult({ kind: "toast", message: "完成" })).toEqual({
      type: "toast",
      message: "完成",
    });
    expect(classifyAreaResult({ kind: "toast", payload: { message: "从 payload 来" } })).toEqual({
      type: "toast",
      message: "从 payload 来",
    });
  });

  it("modal：payload 是 ModalSpec", () => {
    const outcome = classifyAreaResult({
      kind: "modal",
      payload: { title: "详情", body: [{ type: "text", props: { content: "正文" } }] },
    });
    expect(outcome.type).toBe("modal");
    expect(outcome.type === "modal" && outcome.spec.title).toBe("详情");
  });

  it("data：payload 是 DataPayload", () => {
    const outcome = classifyAreaResult({
      kind: "data",
      payload: { items: [{ key: "a", props: { title: "A" } }], total: 1 },
    });
    expect(outcome).toEqual({
      type: "data",
      payload: { items: [{ key: "a", props: { title: "A" } }], total: 1 },
    });
  });

  it("modal / data 的 payload 形状不对 = invalid（宿主不替插件猜）", () => {
    expect(classifyAreaResult({ kind: "modal", payload: { title: "没有 body" } })).toEqual({
      type: "invalid",
      kind: "modal",
    });
    expect(classifyAreaResult({ kind: "data", payload: { total: 3 } })).toEqual({
      type: "invalid",
      kind: "data",
    });
    expect(classifyAreaResult({ kind: "data" })).toEqual({ type: "invalid", kind: "data" });
  });

  it("旧轨认识的 kind 交给 ActionResultView 画", () => {
    expect(classifyAreaResult({ kind: "qr", payload: { status: "ready", image: "x" } }).type).toBe(
      "render",
    );
    expect(classifyAreaResult({ kind: "files", payload: { files: [] } }).type).toBe("render");
  });

  it("宿主不认识的结果类型 = unknown（不降级成 JSON 文本）", () => {
    expect(classifyAreaResult({ kind: "hologram", payload: { anything: 1 } })).toEqual({
      type: "unknown",
      kind: "hologram",
    });
    expect(classifyAreaResult({ kind: "carousel" }).type).toBe("unknown");
  });
});

describe("describeInvokeError（失败的人话）", () => {
  const t = (key: string) => key;

  it("403 = 未授权 / 权限不足，带后端文案", () => {
    const state = describeInvokeError(new ApiError("缺少 feeds:read 授权", 403), t);
    expect(state.title).toBe("plugin_area.error.forbidden");
    expect(state.description).toBe("缺少 feeds:read 授权");
    expect(state.status).toBe(403);
  });

  it("422 = 插件自己报错；502 = 插件没响应；其余 = 通用", () => {
    expect(describeInvokeError(new ApiError("插件说不行", 422), t).title).toBe(
      "plugin_area.error.plugin_reported",
    );
    expect(describeInvokeError(new ApiError("插件没应答", 502), t).title).toBe(
      "plugin_area.error.unreachable",
    );
    expect(describeInvokeError(new Error("网络断了"), t).title).toBe("plugin_area.error.generic");
    expect(describeInvokeError(new Error("网络断了"), t).description).toBe("网络断了");
    expect(describeInvokeError(new ApiError("", 500), t).description).toBeUndefined();
  });
});
