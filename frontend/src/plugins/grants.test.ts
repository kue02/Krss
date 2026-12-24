import { describe, expect, it } from "vitest";
import { emptyGrants, normalizeGrants, toGrantsInput } from "./grants";

describe("normalizeGrants", () => {
  it("后端扁平形状：declared + granted + sources", () => {
    const grants = normalizeGrants({
      pluginId: "feed-health",
      builtin: false,
      capabilities: ["feeds:read", "network"],
      declared: ["feeds:read", "network"],
      granted: ["feeds:read"],
      hostsDeclared: ["example.com"],
      hostsGranted: ["example.com"],
      consentRequired: true,
      descriptions: {
        "feeds:read": { zh: "读取订阅列表", en: "Read feed list" },
      },
      sources: { "capability:feeds:read": "user", "host:example.com": "migration" },
    });
    expect(grants.pluginId).toBe("feed-health");
    expect(grants.consentRequired).toBe(true);
    expect(grants.capabilityEntries).toEqual([
      {
        value: "feeds:read",
        granted: true,
        source: "user",
        description: { zh: "读取订阅列表", en: "Read feed list" },
      },
      { value: "network", granted: false, source: null, description: undefined },
    ]);
    expect(grants.hostEntries).toEqual([
      { value: "example.com", granted: true, source: "migration" },
    ]);
  });

  it("brief 里的嵌套形状也认", () => {
    const grants = normalizeGrants({
      pluginId: "feed-health",
      declared: { permissions: ["feeds:read", "network"], hosts: ["example.com"] },
      granted: {
        capabilities: [
          { value: "feeds:read", source: "user", grantedAt: "2026-12-13T10:00:00Z", grantedBy: "dev" },
        ],
        hosts: [{ value: "example.com", source: "migration", grantedAt: "...", grantedBy: "" }],
      },
    });
    expect(grants.capabilityEntries).toEqual([
      { value: "feeds:read", granted: true, source: "user", description: undefined },
      { value: "network", granted: false, source: null, description: undefined },
    ]);
    expect(grants.hostEntries).toEqual([
      { value: "example.com", granted: true, source: "migration" },
    ]);
  });

  it("未知能力词单独成条并标 unknown", () => {
    const grants = normalizeGrants({
      declared: ["feeds:read"],
      granted: [],
      unknownCapabilities: ["mystery:cap"],
    });
    expect(grants.capabilityEntries).toEqual([
      { value: "feeds:read", granted: false, source: null, description: undefined },
      { value: "mystery:cap", granted: false, source: null, unknown: true, description: undefined },
    ]);
  });

  it("内置插件 / 空 / 乱形状", () => {
    expect(normalizeGrants({ pluginId: "bili", builtin: true, declared: ["x"] }).builtin).toBe(true);
    expect(normalizeGrants(null)).toEqual(emptyGrants());
    expect(normalizeGrants({ nope: 1 })).toEqual(emptyGrants());
    expect(normalizeGrants("x")).toEqual(emptyGrants());
  });

  it("sources 里不认识的来源当 null（不编造）", () => {
    const grants = normalizeGrants({
      declared: ["a"],
      granted: ["a"],
      sources: { "capability:a": "robot" },
    });
    expect(grants.capabilityEntries[0]?.source).toBeNull();
  });
});

describe("toGrantsInput", () => {
  it("整份替换：只送当前开着的词与域名；unknown 行不送", () => {
    const input = toGrantsInput({
      ...emptyGrants("feed-health"),
      capabilityEntries: [
        { value: "feeds:read", granted: true, source: "user" },
        { value: "network", granted: false, source: null },
        { value: "mystery:cap", granted: false, source: null, unknown: true },
      ],
      hostEntries: [{ value: "example.com", granted: true, source: "migration" }],
    });
    expect(input).toEqual({ capabilities: ["feeds:read"], hosts: ["example.com"] });
  });

  it("全关 = 两个空数组", () => {
    expect(toGrantsInput(emptyGrants("p"))).toEqual({ capabilities: [], hosts: [] });
  });
});
