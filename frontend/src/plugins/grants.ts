/**
 * K0 · F3「声明 ≠ 授权」的前端模型与纯函数。
 *
 * 后端 `GET/PUT /api/plugins/:id/grants` 的形状（`backend/internal/service/plugin_grants.go`
 * 的 `PluginGrants`）是**扁平**的：`declared` / `granted` / `hostsDeclared` / `hostsGranted`
 * 四组词表 + `sources`（key = `capability:<词>` / `host:<域名>`，值 = migration | user）。
 * 早期 brief 里还出现过一份「嵌套」形状（`declared.permissions` / `granted.capabilities[].{value,source}`），
 * 这里两种都认，渲染侧只吃归一后的 {@link PluginGrants} —— 后端换形状不用改组件。
 */
import { asRecord, asString, asStringArray } from "./areas";

export type GrantSource = "migration" | "user";

/** 一条可切换的授权项：声明了、当前是否授予、这条授权是谁写的。 */
export interface GrantEntry {
  value: string;
  granted: boolean;
  /** 没授权就没有来源（null）；授权了才可能是升级播种 / 用户手动。 */
  source: GrantSource | null;
}

export interface PluginGrants {
  pluginId: string;
  /** 内置插件随二进制分发，视为已授予其声明的全部能力（后端不做逐条授权）。 */
  builtin: boolean;
  /** 这个库是否做过升级播种（没做过 = 全新库，全部按默认关）。 */
  seeded: boolean;
  /** 宿主能力词表（可授予的词），只用于展示，不参与开关。 */
  capabilities: string[];
  /** 插件声明的能力词，每条一个开关。 */
  capabilityEntries: GrantEntry[];
  /** 插件声明的出网域名，每条一个开关。 */
  hostEntries: GrantEntry[];
}

export function emptyGrants(pluginId = ""): PluginGrants {
  return {
    pluginId,
    builtin: false,
    seeded: false,
    capabilities: [],
    capabilityEntries: [],
    hostEntries: [],
  };
}

function asSource(value: unknown): GrantSource | null {
  return value === "migration" || value === "user" ? value : null;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

/** 扁平形状：`declared` + `granted` + `sources` 映射。 */
function fromFlat(record: Record<string, unknown>): PluginGrants {
  const declared = asStringArray(record.declared) ?? [];
  const granted = new Set(asStringArray(record.granted) ?? []);
  const hostsDeclared = asStringArray(record.hostsDeclared) ?? [];
  const hostsGranted = new Set(asStringArray(record.hostsGranted) ?? []);
  const sources = asRecord(record.sources) ?? {};
  const sourceOf = (kind: "capability" | "host", value: string): GrantSource | null =>
    asSource(sources[`${kind}:${value}`]);

  return {
    pluginId: asString(record.pluginId) ?? "",
    builtin: asBoolean(record.builtin),
    seeded: asBoolean(record.seeded),
    capabilities: asStringArray(record.capabilities) ?? [],
    capabilityEntries: declared.map((value) => ({
      value,
      granted: granted.has(value),
      source: granted.has(value) ? sourceOf("capability", value) : null,
    })),
    hostEntries: hostsDeclared.map((value) => ({
      value,
      granted: hostsGranted.has(value),
      source: hostsGranted.has(value) ? sourceOf("host", value) : null,
    })),
  };
}

/** 嵌套形状：`declared.{permissions,hosts}` + `granted.{capabilities,hosts}[].{value,source}`。 */
function fromNested(record: Record<string, unknown>): PluginGrants | null {
  const declared = asRecord(record.declared);
  const granted = asRecord(record.granted);
  if (!declared || !granted) return null;

  const readRows = (raw: unknown): GrantEntry[] => {
    if (!Array.isArray(raw)) return [];
    const rows: GrantEntry[] = [];
    for (const item of raw) {
      const row = asRecord(item);
      if (!row) continue;
      const value = asString(row.value);
      if (!value) continue;
      rows.push({ value, granted: true, source: asSource(row.source) });
    }
    return rows;
  };

  const grantedCaps = readRows(granted.capabilities);
  const grantedHosts = readRows(granted.hosts);
  const capMap = new Map(grantedCaps.map((row) => [row.value, row]));
  const hostMap = new Map(grantedHosts.map((row) => [row.value, row]));

  const declaredCaps = asStringArray(declared.permissions) ?? [];
  const declaredHosts = asStringArray(declared.hosts) ?? [];
  if (declaredCaps.length === 0 && declaredHosts.length === 0 && grantedCaps.length === 0) {
    return null;
  }

  return {
    pluginId: asString(record.pluginId) ?? "",
    builtin: asBoolean(record.builtin),
    seeded: asBoolean(record.seeded),
    capabilities: asStringArray(record.capabilities) ?? [],
    capabilityEntries: declaredCaps.map((value) => {
      const hit = capMap.get(value);
      return hit
        ? { value, granted: true, source: hit.source }
        : { value, granted: false, source: null };
    }),
    hostEntries: declaredHosts.map((value) => {
      const hit = hostMap.get(value);
      return hit
        ? { value, granted: true, source: hit.source }
        : { value, granted: false, source: null };
    }),
  };
}

/** 读一份 grants；形状完全不对就回空模型（面板显示「没有声明任何能力 / 域名」）。 */
export function normalizeGrants(raw: unknown): PluginGrants {
  const record = asRecord(raw);
  if (!record) return emptyGrants();
  return fromNested(record) ?? fromFlat(record);
}

/** 整份替换的入参：只能给声明里有的词 / 域名（越界后端 400）。 */
export interface PluginGrantsInput {
  capabilities: string[];
  hosts: string[];
}

/** 把开关状态收成 PUT 的入参（未授权的不传）。 */
export function toGrantsInput(grants: PluginGrants): PluginGrantsInput {
  return {
    capabilities: grants.capabilityEntries.filter((row) => row.granted).map((row) => row.value),
    hosts: grants.hostEntries.filter((row) => row.granted).map((row) => row.value),
  };
}
