import { useTranslation } from "react-i18next";
import { SandboxFrame } from "./SandboxFrame";
import { useContributions } from "./useContributions";
import type { Surface } from "./surfaces";
import type { PluginContribution, PluginPanelMatch, PluginPanelSpec } from "./types";

/**
 * 富面板挂点（`entry.detail.footer`）的前端容器。
 *
 * 插件可以在贡献里声明 `page`（插件包内的 HTML 入口）+ 可选的匹配谓词：
 *   - 旧形态：`match` 是主机后缀字符串（如 bilibili.com / 逗号分隔多个）；
 *   - 新形态（契约 v2 §5.4）：对象谓词 `{ types?, feedIds?, hosts? }`，三者同时满足才命中，
 *     维度为空 = 该维度不限。对象写在 `matchSpec`（后端 json 键）；或把 JSON 的 `match`
 *     写成对象（后端 UnmarshalJSON 会归一到 matchSpec）。
 * 这里把贡献归一成 {@link PluginPanelSpec}，挑出「有 page、且当前条目命中匹配谓词」的，按
 * `order` 稳定升序渲染，每条一个沙箱 iframe 面板；**一条都没有时不渲染任何东西**
 * （连容器和占位都不出），这样停用评论插件后，视频详情页不会残留「评论」空壳。
 *
 * 后端已经做完安全校验：只有声明了 `ui:custom` 权限的插件、且 surface 是
 * `entry.detail.footer` 的贡献才会带上 `page`（见 registry.go 的 sanitizeContributions），
 * 所以这里可以放心把 page 塞进沙箱。
 */
export type PluginPanelEntry = {
  id: string;
  title?: string;
  url?: string;
  /** 条目所属订阅：插件代抓按它解析代理（订阅 → 文件夹 → 全局，含智能档） */
  feedId?: string;
  /**
   * 条目内容类型（article/picture/notification/social/video）；真实 API 可能为 null，
   * 调用方传 `entry.contentType ?? undefined`。用于对象谓词 `types` 匹配。
   */
  contentType?: string;
};

export type PluginPanelProps = {
  /** 面板挂点，目前只有 `entry.detail.footer` */
  surface: Surface;
  /** 当前条目：只给身份，插件正文自己按权限走 bridge 拿 */
  entry: PluginPanelEntry;
};

/**
 * 主机后缀匹配：`hostMatches("https://www.bilibili.com/video/x", "bilibili.com")` → true。
 *
 * `match` 支持用逗号分隔多个后缀（如 `youtube.com,youtu.be`），命中任意一个即可。
 * 取 `new URL(url).hostname` 小写后比较：等于后缀，或以 `.`+后缀 结尾。
 * 这么比避免 `evil-bilibili.com` 命中 `bilibili.com`；url 非法（空 / 相对 / 非 http）返回 false。
 */
export function hostMatches(url: string | undefined, match: string): boolean {
  if (!url || !match) return false;
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return match.split(",").some((raw) => {
    const target = raw.trim().toLowerCase().replace(/^\.+/, "");
    if (!target) return false;
    return hostname === target || hostname.endsWith(`.${target}`);
  });
}

/**
 * 把任意形态的匹配声明归一成对象谓词（契约 v2 §5.4 / §5.5）：
 *   - undefined / 空 → undefined（= 不限制）；
 *   - 旧字符串 → `{ hosts: [按逗号拆分的后缀…] }`；
 *   - 对象 → 原样返回。
 * `matchSpec` 优先于 `match` 由调用方保证（`it.matchSpec ?? it.match`）。
 */
export function normalizeMatch(
  match: string | PluginPanelMatch | undefined,
): PluginPanelMatch | undefined {
  if (!match) return undefined;
  if (typeof match === "string") {
    const hosts = match
      .split(",")
      .map((raw) => raw.trim())
      .filter(Boolean);
    return hosts.length ? { hosts } : undefined;
  }
  return match;
}

/**
 * 匹配谓词判定：types / feedIds / hosts 三者同时满足才命中；某维度空 = 不限。
 *   - hosts：entry.url 的 host 命中任一后缀（复用 hostMatches）；
 *   - types：entry.contentType 在列表内（列表非空时，缺 contentType 视为不命中）；
 *   - feedIds：`String(entry.feedId)` 在列表内。
 */
export function matchesPanel(
  match: PluginPanelMatch | undefined,
  entry: PluginPanelEntry,
): boolean {
  if (!match) return true;

  const hosts = (match.hosts ?? []).filter(Boolean);
  if (hosts.length > 0 && !hosts.some((host) => hostMatches(entry.url, host))) {
    return false;
  }

  const types = (match.types ?? []).filter(Boolean);
  if (types.length > 0) {
    if (!entry.contentType || !types.includes(entry.contentType)) return false;
  }

  const feedIds = (match.feedIds ?? []).filter((id) => id != null);
  if (feedIds.length > 0) {
    const current = entry.feedId == null ? "" : String(entry.feedId);
    if (!feedIds.some((id) => String(id) === current)) return false;
  }

  return true;
}

/**
 * 把一条贡献归一成 {@link PluginPanelSpec}（契约 v2 §5.4）：
 *   - page 原样（是否渲染由调用方再判非空）；
 *   - slot 取贡献 surface（缺省 `entry.detail.footer`）；
 *   - match 优先 matchSpec，否则旧字符串 → `{hosts:[…]}`；
 *   - title 取 label，icon 取 icon，order 缺省 0。
 */
export function toPanelSpec(contribution: PluginContribution): PluginPanelSpec {
  return {
    slot: contribution.surface || "entry.detail.footer",
    match: normalizeMatch(contribution.matchSpec ?? contribution.match),
    title: contribution.label,
    icon: contribution.icon,
    page: contribution.page,
    order: contribution.order ?? 0,
  };
}

export function PluginPanel({ surface, entry }: PluginPanelProps) {
  const { i18n } = useTranslation();
  const panels = useContributions(surface)
    .map((contribution) => ({ contribution, spec: toPanelSpec(contribution) }))
    .filter(({ spec }) => Boolean(spec.page) && matchesPanel(normalizeMatch(spec.match), entry))
    // 按 order 升序（缺省 0）。Array.prototype.sort 在现代引擎是稳定的，同 order 保持后端顺序。
    .sort((a, b) => (a.spec.order ?? 0) - (b.spec.order ?? 0));

  if (panels.length === 0) {
    // 没有启用的评论插件：整块不渲染（用户要求：停用插件后不显示任何评论相关内容）。
    return null;
  }

  return (
    <>
      {panels.map(({ contribution, spec }) => (
        <section
          key={`${contribution.plugin}/${contribution.id}`}
          data-slot="entry.video.comments"
          className="mt-6 rounded-xl border border-border/60 bg-card/50 p-4"
        >
          {/* 标题由插件面板自己渲染（如「评论 · 242,569」），宿主不再重复画一层 */}
          <div className="h-[70vh] max-h-[640px] min-h-[360px] w-full overflow-hidden rounded-lg sm:h-[480px] sm:max-h-none sm:min-h-0">
            <SandboxFrame
              pluginId={contribution.plugin}
              page={spec.page ?? ""}
              title={spec.title || "plugin panel"}
              permissions={contribution.permissions}
              entry={entry}
              locale={i18n.language}
              className="h-full w-full"
            />
          </div>
        </section>
      ))}
    </>
  );
}
