import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ComponentProps,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertDialog,
  Button,
  Chip,
  Dropdown,
  Label,
  Modal,
  Radio,
  RadioGroup,
  Tabs,
  TextArea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@heroui/react";
import type { Components } from "hast-util-to-jsx-runtime";
import {
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronUp,
  CircleSlash,
  Compass,
  Download,
  ExternalLink,
  FileJson,
  Filter,
  FolderOpen,
  LayoutGrid,
  Link2,
  LoaderCircle,
  MoreHorizontal,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  Stethoscope,
  ShieldCheck,
  Trash2,
  Unlink,
  Upload,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  fetchPluginGrants,
  fetchPluginMarket,
  fetchPluginSettings,
  addInstalledPluginBundle,
  fetchPlugins,
  importLocalPluginBundle,
  importPluginBundle,
  installFromMarket,
  removeImportedPluginBundle,
  removeInstalledPluginBundle,
  rescanPlugins,
  savePluginGrants,
  savePluginSettings,
  searchPluginMarket,
  fetchPluginReadme,
  renderPluginReadme,
  fetchPluginCredentials,
  savePluginCredential,
  fetchPluginMirrors,
  savePluginMirrors,
  setPluginEnabled,
  uninstallPlugin,
  uploadPlugin,
} from "@/plugins/api";
import type { MarketPlugin, PluginInstallProgress } from "@/plugins/api";
import { GithubMark } from "@/plugins/brand-icons";
import {
  bundleProgress,
  resolveBundleMembers,
  type BundleMemberResolution,
} from "@/plugins/bundle";
import { pluginHasCredentialAccess } from "@/plugins/permissions";
import {
  describePluginPermission,
  emptyGrants,
  type PluginGrants,
} from "@/plugins/grants";
import type { PluginCompatIssue, PluginCompatibility, PluginMeta, PluginSection } from "@/plugins/types";
import { PluginFieldControl } from "@/plugins/fields";
import { SettingsSchemaForm } from "@/plugins/SettingsSchemaForm";
import { PluginTasksPanel } from "@/plugins/PluginTasksPanel";
import { PluginDeclarativePanel } from "@/plugins/DeclarativePanel";
import {
  SyncSourcePluginSection,
  SYNC_SOURCE_KIND,
} from "@/plugins/SyncSourcePluginSection";
import { PluginSlot } from "@/plugins/PluginSlot";
import { PluginGrantsPanel } from "@/plugins/PluginGrantsPanel";
import { PluginDiagnosticsDialog } from "@/plugins/PluginDiagnosticsDialog";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import {
  PluginDependenciesList,
  missingDependenciesSummary,
  unresolvedRequiredDependencies,
} from "@/plugins/PluginDependencies";
import {
  PluginRemoteAccessSection,
  REMOTE_ACCESS_PERMISSION,
} from "@/plugins/PluginRemoteAccessSection";
import { marketPluginIconURL, PluginLogo } from "@/plugins/plugin-icon";
import { PluginConsentDialog } from "@/plugins/PluginConsentDialog";
import { refreshPluginAreas, usePluginAreas } from "@/plugins/useAreas";
import { invalidateEntryCardDecorations } from "@/plugins/entry-card-decorations";
import { SandboxFrame } from "@/plugins/SandboxFrame";
import { createPluginNavigate } from "@/plugins/plugin-navigate";
import { isSafeHref, isTextRef, pluginLang, resolveText } from "@/plugins/areas";
import {
  PLUGIN_CONTRIBUTIONS_QUERY_KEY,
  useContributions,
} from "@/plugins/useContributions";
import { PLUGIN_VIEWS_QUERY_KEY } from "@/plugins/usePluginViews";
import { SYNC_ADD_POLICY_QUERY_KEY } from "@/plugins/syncSourceKeys";
import { PLUGIN_CATALOG_QUERY_KEY } from "@/plugins/usePluginCatalog";
import { queryClient } from "@/lib/queryClient";
import { parseHtml } from "@/lib/parse-html";
import { ArticleImage, ArticleLinkContext } from "@/components/ui/article-image";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { showToast } from "@/stores/toast-store";
import { ApiError } from "@/api";
import { cn } from "@/lib/utils";

/**
 * 来源徽章（契约 v2 §3）：official → 官方、community → 社区（再加「已审核 / 未审核」），
 * local / builtin 只显示来源、不带审核徽章。
 *
 * 来源是**宿主按下载来源赋值**的 `tier`（安装时持久化），不是插件自报，也与 `transport`
 * （打包方式）无关。旧口径 `thirdparty` 在前端归一为 `community`。
 */
const TIER_META: Record<string, { labelKey: string; icon?: LucideIcon }> = {
  official: { labelKey: "plugins.tier_official", icon: BadgeCheck },
  community: { labelKey: "plugins.tier_community", icon: Users },
  local: { labelKey: "plugins.tier_local" },
  builtin: { labelKey: "plugins.builtin" },
  imported: { labelKey: "plugins.tier_imported" },
};

/** 旧口径 thirdparty 归一为 community；空值 / 未知来源返回 undefined（不显示徽章）。 */
function normalizeTierValue(tier?: string): string | undefined {
  const v = tier?.trim().toLowerCase();
  if (!v) return undefined;
  if (v === "thirdparty") return "community";
  return v;
}

function PluginTierBadges({ tier, reviewed }: { tier?: string; reviewed?: boolean }) {
  const { t } = useTranslation();
  const normalized = normalizeTierValue(tier);
  const meta = normalized ? TIER_META[normalized] : undefined;
  if (!meta) return null;
  const TierIcon = meta.icon;
  return (
    <span
      data-testid="plugin-tier-badges"
      className="inline-flex shrink-0 flex-nowrap items-center gap-1 whitespace-nowrap"
    >
      <Chip
        size="sm"
        variant="tertiary"
        className="shrink-0 whitespace-nowrap border border-border text-muted-foreground"
      >
        {TierIcon ? <TierIcon aria-hidden className="h-3.5 w-3.5 shrink-0" /> : null}
        {t(meta.labelKey)}
      </Chip>
      {normalized === "community" && (
        <Chip
          size="sm"
          variant="tertiary"
          className="shrink-0 whitespace-nowrap border border-border text-muted-foreground"
        >
          {reviewed ? (
            <ShieldCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
          )}
          {t(reviewed ? "plugins.tier_reviewed" : "plugins.tier_unreviewed")}
        </Chip>
      )}
    </span>
  );
}

type Translate = TFunction<"translation", undefined>;

/** 字节数 → 人读大小（B / KB 一位小数 / MB 一位小数）；0 或非法值返回 null。 */
function formatPluginSize(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** 版本不满足的结构化原因 → 当前界面语言文案；未知代码给通用兜底。 */
function compatIssueText(issue: PluginCompatIssue, t: Translate): string {
  const vars = {
    required: issue.requiredVersion,
    current: issue.currentVersion,
  };
  switch (issue.code) {
    case "sdk_major":
      return t("plugins.compat_sdk_major", vars);
    case "sdk_minor":
      return t("plugins.compat_sdk_minor", vars);
    case "sdk_too_old":
      return t("plugins.compat_sdk_too_old", vars);
    case "host_too_old":
      return t("plugins.compat_host_too_old", vars);
    case "version_invalid":
      return t("plugins.compat_version_invalid", vars);
    default:
      return t("plugins.compat_issue_generic");
  }
}

/**
 * 插件规格行：大小 · SDK 要求 · Krss 要求（已安装 / 发现 / 详情共用同一套口径）。
 * 不满足的那一项标红；未声明写「不限」，内置插件大小写「随宿主」。
 */
function PluginSpecs({
  size,
  builtin,
  sdkVersion,
  minHostVersion,
  compatibility,
  installedNote,
  compact = false,
  className,
}: {
  size?: number;
  builtin?: boolean;
  sdkVersion?: string;
  minHostVersion?: string;
  compatibility?: PluginCompatibility;
  installedNote?: string | null;
  compact?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const sizeText = formatPluginSize(size) ?? (builtin ? t("plugins.size_bundled") : null);
  const incompatible = compatibility?.compatible === false;
  const sdkIssue = compatibility?.issues?.some((issue) => issue.code.startsWith("sdk_"));
  const hostIssue = compatibility?.issues?.some((issue) => issue.code === "host_too_old");
  const parts: { key: string; text: string; destructive?: boolean }[] = [];
  if (installedNote) parts.push({ key: "installed", text: installedNote });
  if (sizeText) parts.push({ key: "size", text: sizeText });
  parts.push({
    key: "sdk",
    text: sdkVersion
      ? t("plugins.spec_sdk", { version: sdkVersion })
      : t("plugins.spec_sdk_any"),
    destructive: sdkIssue,
  });
  parts.push({
    key: "host",
    text: minHostVersion
      ? t("plugins.spec_host", { version: minHostVersion })
      : t("plugins.spec_host_any"),
    destructive: hostIssue,
  });
  return (
    <span
      data-slot="plugin-specs"
      className={cn(
        "inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-4 tabular-nums text-muted-foreground",
        compact ? "text-[10.5px]" : "text-[11px]",
        className,
      )}
    >
      {incompatible && (
        <span className="sr-only">{t("plugins.compat_incompatible")}</span>
      )}
      {parts.map((part, index) => (
        <span key={part.key} className="inline-flex items-center gap-1.5">
          {index > 0 && (
            <span aria-hidden className="text-muted-foreground/40">
              ·
            </span>
          )}
          <span
            data-slot={`plugin-spec-${part.key}`}
            className={cn(part.destructive && "font-medium text-destructive")}
          >
            {part.text}
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * 版本不兼容时的置灰安装/更新按钮：保留按钮语义（aria-disabled），
 * 悬停、点击（含触屏点按 / 键盘 Enter·空格）都弹出同一条原因浮层；
 * 点击不会冒泡去开安装确认，也不触发安装请求。
 */
// 与 HeroUI Tooltip 的 delay / closeDelay 保持一致；悬停走定时器，点击/聚焦立即展示。
const COMPAT_HOVER_OPEN_DELAY_MS = 100;
const COMPAT_HOVER_CLOSE_DELAY_MS = 80;

function CompatBlockedInstallButton({
  itemId,
  label,
  issues,
}: {
  itemId: string;
  label: string;
  issues?: PluginCompatIssue[];
}) {
  const { t } = useTranslation();
  const [hoverOpen, setHoverOpen] = useState(false);
  // 触屏没有 hover：点按后「钉住」原因浮层，点别处 / Esc / 再点一次收起。
  // 否则移动端点按会先 focus 打开、随后被触摸合成的 hover end 立刻关掉。
  const [pinned, setPinned] = useState(false);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const reasons =
    issues && issues.length > 0
      ? issues.map((issue) => compatIssueText(issue, t))
      : [t("plugins.compat_issue_generic")];
  const isTouchPointer = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none)").matches;

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);
  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);
  const openImmediately = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    setHoverOpen(true);
  }, [clearOpenTimer, clearCloseTimer]);
  const closeImmediately = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    setHoverOpen(false);
  }, [clearOpenTimer, clearCloseTimer]);
  const scheduleHoverOpen = () => {
    clearCloseTimer();
    if (openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setHoverOpen(true);
    }, COMPAT_HOVER_OPEN_DELAY_MS);
  };
  const scheduleHoverClose = () => {
    clearOpenTimer();
    if (closeTimerRef.current !== null) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setHoverOpen(false);
    }, COMPAT_HOVER_CLOSE_DELAY_MS);
  };

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!pinned) return;
    const triggerSelector = `[data-testid="plugin-market-blocked-${itemId}"]`;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(triggerSelector)) return;
      if (target.closest(`[data-compat-tooltip="${itemId}"]`)) return;
      setPinned(false);
      closeImmediately();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPinned(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pinned, itemId, closeImmediately]);

  return (
    <Tooltip
      delay={COMPAT_HOVER_OPEN_DELAY_MS}
      closeDelay={COMPAT_HOVER_CLOSE_DELAY_MS}
      isOpen={hoverOpen || pinned}
      onOpenChange={setHoverOpen}
    >
      <TooltipTrigger
        tabIndex={0}
        aria-disabled="true"
        aria-label={t("plugins.compat_blocked_label", {
          action: label,
          reason: reasons.join("; "),
        })}
        data-testid={`plugin-market-blocked-${itemId}`}
        onClick={(event) => {
          event.stopPropagation();
          if (isTouchPointer()) {
            // 先丢掉触摸/聚焦可能留下的 hover 状态，只由 pinned 决定开合，保证再点一次能收起。
            closeImmediately();
            setPinned((value) => !value);
          } else {
            openImmediately();
          }
        }}
        onFocus={openImmediately}
        onBlur={closeImmediately}
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openImmediately();
          }
        }}
        className="inline-flex h-8 shrink-0 cursor-not-allowed select-none items-center justify-center gap-1.5 rounded-full border border-border bg-secondary px-3 text-xs font-medium text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <Download className="size-4" aria-hidden />
        {label}
      </TooltipTrigger>
      <TooltipContent
        offset={8}
        className="max-w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-border/60 bg-popover/95 px-3 py-2 text-left text-xs leading-relaxed text-popover-foreground backdrop-blur-xl shadow-nf-md"
      >
        <div data-compat-tooltip={itemId}>
          <div className="font-medium text-foreground">
            {t("plugins.compat_blocked_title")}
          </div>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            {reasons.map((reason, index) => (
              <li key={index} className="flex gap-1.5">
                <span aria-hidden className="text-destructive">
                  •
                </span>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/** 发现列表里插件包的「插件包」轻徽标（与来源徽章同一套描边语言，不引入彩色分类）。 */
function PluginBundleChip() {
  const { t } = useTranslation();
  return (
    <Chip
      size="sm"
      variant="tertiary"
      className="shrink-0 whitespace-nowrap border border-border text-muted-foreground"
    >
      <Package aria-hidden className="h-3.5 w-3.5 shrink-0" />
      {t("plugins.bundle_badge")}
    </Chip>
  );
}

/** 同一包内跨来源可出现同 id 成员：key / busy / error 都必须带来源，避免串状态。 */
function bundleMemberKey(res: BundleMemberResolution): string {
  return `${res.source ?? res.plugin?.source ?? ""}#${res.id}`;
}

/**
 * 市场条目的可显示图标：本机已装图标优先；其次走宿主代理的市场图标（registry 的 iconUrl）；
 * 最后才退回旧 icon 字段（PluginLogo 对非宿主 URL 会自动回落默认 Puzzle）。
 * 插件包成员条目和后端解析出来的市场条目都带 iconUrl，不能直接拿 icon（那是包内相对文件名
 * 如 icon.svg，PluginLogo 认不出会一律显示默认图标）。
 */
function marketEntryIcon(
  item: MarketPlugin | null | undefined,
  localIcon?: string,
  source?: string,
): string | undefined {
  if (localIcon) return localIcon;
  if (!item) return undefined;
  if (!item.iconUrl) return item.icon;
  // 官方条目沿用旧的无 source 路由；社区/导入来源的成员带上 registry 地址，
  // 后端按「source + id」找该成员自己的 iconUrl，避免第三方成员 404 或与官方 id 撞图。
  const iconSource = item.tier === "official" ? undefined : source;
  return marketPluginIconURL(item.id, iconSource);
}

/**
 * 插件包卡片左侧图标：用完整 32px 图标盒（与外面的单插件图标位等大，不能缩小成包内成员的 28px），
 * 成员图标按 2×2 拼在盒内（最多 4 个）；成员为空时回落 FolderOpen。
 * 每枚 12px（单成员 14px），2 列簇宽 26px，在 32px 图标位里保留 3px 内边距；3 个成员时末行自动居中。
 */
function BundleMemberStack({
  resolutions,
}: {
  resolutions: BundleMemberResolution[];
}) {
  const icons = resolutions.filter((r) => r.plugin).slice(0, 4);
  if (icons.length === 0) {
    return (
      <span
        data-slot="plugin-row-icon"
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
      >
        <FolderOpen className="size-4" aria-hidden />
      </span>
    );
  }
  return (
    <span
      data-slot="plugin-row-icon"
      className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
      aria-hidden
    >
      <span className="flex w-[26px] flex-wrap items-center justify-center gap-0.5">
        {icons.map((res) => (
          <PluginLogo
            key={bundleMemberKey(res)}
            icon={marketEntryIcon(res.plugin, undefined, res.source)}
            className={
              icons.length === 1
                ? "size-3.5 object-contain"
                : "size-3 object-contain"
            }
          />
        ))}
      </span>
    </span>
  );
}

/**
 * 市场插件行 —— 发现页单插件、插件包包头与包内成员共用同一套行结构：
 * 图标位（32px 列）→ 主内容（名称 / 类型 / 来源徽章 / 版本 四列栅格 + 规格 + 描述）→ 行尾操作。
 * 桌面端（lg+）名称、类型、徽章、版本用紧凑的定宽列对齐（168/52/56/44 + 8px 列距），
 * 插件包包头与成员、以及外面的单插件行都在同一条竖线上，又不会像 1fr 那样把徽章和版本拉散开；
 * 中窄屏（<lg）退回自然换行，避免固定列在平板宽度挤压文件名。compact 只缩小图标盒、字号、辅文与上下留白。
 */
function PluginListRow({
  testId,
  compact = false,
  dimmed = false,
  className,
  rowRole,
  rowTabIndex,
  rowExpanded,
  rowControls,
  rowOnClick,
  rowOnKeyDown,
  contentAsButton = false,
  onOpen,
  icon,
  name,
  nameTitle,
  kindBadge,
  tier,
  reviewed,
  metaExtra,
  versionLabel,
  specs,
  installedNote,
  description,
  descriptionTitle,
  action,
  error,
}: {
  testId: string;
  compact?: boolean;
  dimmed?: boolean;
  className?: string;
  rowRole?: "button";
  rowTabIndex?: number;
  rowExpanded?: boolean;
  rowControls?: string;
  rowOnClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  rowOnKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  contentAsButton?: boolean;
  onOpen?: () => void;
  icon: ReactNode;
  name: string;
  nameTitle?: string;
  kindBadge?: ReactNode;
  tier?: string;
  reviewed?: boolean;
  /** 紧跟类型/来源徽章之后的补充元信息（如插件包的「包含 N 个插件」）。 */
  metaExtra?: ReactNode;
  versionLabel?: string | null;
  specs?: {
    size?: number;
    builtin?: boolean;
    sdkVersion?: string;
    minHostVersion?: string;
    compatibility?: PluginCompatibility;
  } | null;
  installedNote?: string | null;
  description?: ReactNode;
  descriptionTitle?: string;
  action?: ReactNode;
  error?: ReactNode;
}) {
  const hasKind = Boolean(kindBadge);
  const hasVersion = Boolean(versionLabel && versionLabel.trim());
  const mainBody = (
    <>
      <span className="mt-0.5 flex w-8 shrink-0 justify-start">{icon}</span>
      <span className="block min-w-0 flex-1">
        <span
          data-slot="plugin-row-meta"
          className="flex min-w-0 flex-nowrap items-center gap-x-2 whitespace-nowrap"
        >
          <span
            data-slot="plugin-row-name"
            title={nameTitle ?? name}
            className={cn(
              "min-w-0 truncate text-foreground",
              compact
                ? "text-[13px] font-semibold leading-5"
                : "text-sm font-medium leading-5",
            )}
          >
            {name}
          </span>
          {/* 徽章紧跟名称、版本紧跟徽章：单行不换行；空类型不占位，避免把徽章推远 */}
          <span
            data-slot="plugin-row-kind"
            className={cn(
              "shrink-0 items-center whitespace-nowrap",
              hasKind ? "inline-flex" : "hidden",
            )}
          >
            {kindBadge ?? null}
          </span>
          <span
            data-slot="plugin-row-tier"
            className="inline-flex shrink-0 flex-nowrap items-center whitespace-nowrap"
          >
            {tier ? (
              <PluginTierBadges tier={tier} reviewed={reviewed} />
            ) : null}
          </span>
          {metaExtra ? (
            <span
              data-slot="plugin-row-extra"
              className="inline-flex shrink-0 items-center whitespace-nowrap text-[11px] leading-4 text-muted-foreground/75"
            >
              {metaExtra}
            </span>
          ) : null}
          <span
            data-slot="plugin-row-version"
            className={cn(
              "shrink-0 items-center whitespace-nowrap tabular-nums leading-4 text-muted-foreground/75",
              hasVersion ? "inline-flex" : "hidden",
              compact ? "text-[10.5px]" : "text-[11px]",
            )}
          >
            {versionLabel ?? null}
          </span>
        </span>
        {specs && (
          <PluginSpecs
            size={specs.size}
            builtin={specs.builtin}
            sdkVersion={specs.sdkVersion}
            minHostVersion={specs.minHostVersion}
            compatibility={specs.compatibility}
            installedNote={installedNote}
            compact={compact}
            className={compact ? "mt-1" : "mt-1"}
          />
        )}
        {description && (
          <span
            data-slot="plugin-row-desc"
            title={descriptionTitle}
            className={cn(
              "block text-muted-foreground",
              compact
                ? "mt-0.5 line-clamp-2 text-[11.5px] leading-[1.55]"
                : "mt-1.5 text-xs leading-relaxed",
            )}
          >
            {description}
          </span>
        )}
      </span>
    </>
  );

  return (
    <div
      data-testid={testId}
      role={rowRole}
      tabIndex={rowTabIndex}
      aria-expanded={rowExpanded}
      aria-controls={rowControls}
      onClick={rowOnClick}
      onKeyDown={rowOnKeyDown}
      className={cn(
        "group",
        dimmed && "opacity-60",
      )}
    >
      <div
        className={cn(
          "flex items-start gap-2.5 lg:gap-3",
          compact ? "px-3.5 py-2.5" : "px-3.5 py-3.5",
          className,
        )}
      >
        {contentAsButton ? (
          <button
            type="button"
            onClick={onOpen}
            className="flex min-w-0 flex-1 items-start gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 lg:gap-3"
          >
            {mainBody}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2.5 lg:gap-3">
            {mainBody}
          </div>
        )}
        <div
          className="flex shrink-0 items-center justify-end lg:w-[112px]"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {action}
        </div>
      </div>
      {error && (
        <p className="px-3.5 pb-2.5 pl-[54px] text-xs break-all text-destructive lg:pl-[58px]">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * manifest `sections` 的通用字段表单（契约 v2 §1.4）：每个 section 一组字段，
 * 用 `PluginFieldControl` 渲染 text/secret/select/bool；值走 fetchPluginSettings，
 * 保存走 savePluginSettings。secret 回填掩码 `PLUGIN_MASKED_VALUE` 表示「保持不变」，
 * 因此保存时整份原样提交即可（后端认掩码 = 不动原值）。
 */
function PluginSectionForm({ plugin }: { plugin: PluginMeta }) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  const [initial, setInitial] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchPluginSettings(plugin.id)
      .then((loaded) => {
        if (!alive) return;
        setValues({ ...loaded });
        setInitial({ ...loaded });
      })
      .catch(() => {
        // 读不出来就给空表单，至少还能填、能存
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [plugin.id]);

  const fields = useMemo(
    () => plugin.sections.flatMap((section) => section.fields),
    [plugin.sections],
  );
  const dirty = fields.some(
    (field) => (values[field.key] ?? "") !== (initial[field.key] ?? ""),
  );

  const onChange = useCallback((key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setMessage(null);
    try {
      const next = await savePluginSettings(plugin.id, values);
      setValues({ ...next });
      setInitial({ ...next });
      setMessage({ kind: "ok", text: t("plugins.settings_saved") });
    } catch (error) {
      setMessage({
        kind: "error",
        text: error instanceof Error ? error.message : t("plugins.settings_save_failed"),
      });
    } finally {
      setSaving(false);
    }
  }, [plugin.id, values, t]);

  if (loading) {
    return (
      <p className="text-xs text-muted-foreground">{t("common.loading")}</p>
    );
  }

  return (
    <div className="space-y-4">
      {plugin.sections.map((section: PluginSection) => (
        <div key={section.id} className="space-y-2.5">
          {section.title && (
            <div className="text-sm font-medium">{section.title}</div>
          )}
          <div className="grid gap-2.5 sm:grid-cols-2">
            {section.fields.map((field) => (
              <div
                key={field.key}
                className={field.type === "secret" ? "sm:col-span-2" : undefined}
              >
                <PluginFieldControl
                  field={field}
                  value={values[field.key] ?? ""}
                  onChange={onChange}
                />
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          isDisabled={saving || !dirty}
          onPress={() => void handleSave()}
        >
          {t("actions.save")}
        </Button>
        {message && (
          <span
            className={
              message.kind === "ok"
                ? "text-xs text-muted-foreground"
                : "text-xs text-destructive"
            }
          >
            {message.text}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * 站点凭证表单（契约 v2）：插件用 manifest.credentialSites 声明站点，
 * 这里按站点渲染一个 Cookie 输入框，值存在后端 `site.<site>.cookie`。
 *
 * 为什么不再按插件 id 挂组件：B 站/知乎的「贴 Cookie」原本是写死的设置组件，
 * 现在所有插件（含社区插件）只要声明 credentialSites 就有同样输入框；
 * 同一站点登录一次，声明了同站点的其它插件直接复用。
 */
function CredentialSitesForm({ plugin }: { plugin: PluginMeta }) {
  const { t } = useTranslation();
  const sites = plugin.credentialSites ?? [];
  const [values, setValues] = useState<Record<string, string>>({});
  const [initial, setInitial] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError("");
    fetchPluginCredentials(plugin.id)
      .then((loaded) => {
        if (!alive) return;
        const next: Record<string, string> = {};
        for (const site of sites) next[site] = loaded[site]?.cookie ?? "";
        setValues(next);
        setInitial(next);
      })
      .catch((error) => {
        // 没权限 / 未授权时显示明确原因，而不是给用户一个看起来能填的空表单。
        if (!alive) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [plugin.id, sites.join(",")]);

  const dirty = sites.some((site) => (values[site] ?? "") !== (initial[site] ?? ""));

  const handleSave = useCallback(async () => {
    setSaving(true);
    setMessage(null);
    try {
      let latest;
      for (const site of sites) {
        latest = await savePluginCredential(plugin.id, site, {
          cookie: values[site] ?? "",
        });
      }
      const next: Record<string, string> = {};
      for (const site of sites) next[site] = latest?.[site]?.cookie ?? values[site] ?? "";
      setValues(next);
      setInitial(next);
      setLoadError("");
      setMessage({ kind: "ok", text: t("plugins.settings_saved") });
    } catch (error) {
      setMessage({
        kind: "error",
        text: error instanceof Error ? error.message : t("plugins.settings_save_failed"),
      });
    } finally {
      setSaving(false);
    }
  }, [plugin.id, sites, values, t]);

  if (sites.length === 0) return null;
  if (loading) {
    return <p className="text-xs text-muted-foreground">{t("common.loading")}</p>;
  }

  return (
    <div className="space-y-2.5">
      <div className="text-sm font-medium">{t("plugins.credential_title")}</div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("plugins.credential_hint")}
      </p>
      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {loadError}
        </div>
      )}
      <div className="grid gap-2.5">
        {sites.map((site) => (
          <PluginFieldControl
            key={site}
            field={{
              key: site,
              label: t("plugins.credential_cookie_label", { site }),
              type: "secret",
              required: false,
            }}
            value={values[site] ?? ""}
            onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          isDisabled={saving || !dirty}
          onPress={() => void handleSave()}
        >
          {t("actions.save")}
        </Button>
        {message && (
          <span
            className={
              message.kind === "ok"
                ? "text-xs text-muted-foreground"
                : "text-xs text-destructive"
            }
          >
            {message.text}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * GitHub 镜像开关（设置页可见，写在服务端设置里，重启仍生效）：
 * 开启后优先走镜像加速（多个内置源 + 可自定义地址，按行顺序尝试），全部失败回退官方；关闭则只走官方。
 */
function MirrorSettingsBar() {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [prefixesText, setPrefixesText] = useState("");
  const [defaults, setDefaults] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const sourceCount = prefixesText
    .split(/[\n,]+/)
    .map((prefix) => prefix.trim())
    .filter(Boolean).length;

  useEffect(() => {
    let alive = true;
    fetchPluginMirrors()
      .then((cfg) => {
        if (!alive) return;
        setEnabled(cfg.enabled);
        setPrefixesText(cfg.prefixes.join("\n"));
        setDefaults(cfg.defaults?.length ? cfg.defaults : cfg.prefixes);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const persist = useCallback(
    async (nextEnabled: boolean, nextPrefixesText: string) => {
      const list = nextPrefixesText
        .split(/[\n,]+/)
        .map((p) => p.trim().replace(/\/+$/, ""))
        .filter(Boolean);
      if (nextEnabled && list.some((p) => !/^https?:\/\//i.test(p))) {
        setInputError(t("plugins.mirror_invalid"));
        return;
      }
      const deduped = Array.from(new Set(list));
      setSaving(true);
      setMessage(null);
      setInputError(null);
      try {
        const cfg = await savePluginMirrors({
          enabled: nextEnabled,
          prefixes: deduped,
          defaults,
        });
        setEnabled(cfg.enabled);
        setPrefixesText(cfg.prefixes.join("\n"));
        if (cfg.defaults?.length) setDefaults(cfg.defaults);
        setMessage({ kind: "ok", text: t("plugins.settings_saved") });
      } catch (error) {
        setMessage({
          kind: "error",
          text: error instanceof Error ? error.message : t("plugins.settings_save_failed"),
        });
      } finally {
        setSaving(false);
      }
    },
    [defaults, t],
  );

  return (
    <div
      data-testid="plugin-mirror-settings"
      className="mb-3 rounded-lg border border-border/60"
    >
      <button
        type="button"
        data-testid="plugin-mirror-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left outline-none transition-colors hover:bg-default/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50"
      >
        <span className="flex min-w-0 items-center gap-2">
          <GithubMark className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-xs font-medium">{t("plugins.mirror_title")}</span>
          <span className="truncate text-[11px] text-muted-foreground">
            {enabled
              ? t("plugins.mirror_status_on", { count: sourceCount })
              : t("plugins.mirror_status_off")}
          </span>
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      {expanded && (
        <div className="border-t border-border/60 px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              {t("plugins.mirror_hint")}
            </p>
            <HeroSwitch
              isSelected={enabled}
              isDisabled={saving}
              onChange={(next: boolean) => {
                // 打开时若输入框为空，用内置默认源，避免后端把「空前缀 + 开启」当成关闭。
                const value = next && !prefixesText.trim() ? defaults.join("\n") : prefixesText;
                if (next && !prefixesText.trim() && defaults.length) setPrefixesText(value);
                void persist(next, value);
              }}
              aria-label={t("plugins.mirror_title")}
            />
          </div>
          {enabled && (
            <div className="mt-2 space-y-1.5">
              <TextArea
                value={prefixesText}
                onChange={(event) => {
                  setPrefixesText(event.target.value);
                  setInputError(null);
                }}
                placeholder={defaults.join("\n") || "https://gh-proxy.com"}
                rows={Math.min(6, Math.max(3, prefixesText.split("\n").length))}
                className="min-h-[72px] w-full rounded-md border border-border/60 bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                aria-label={t("plugins.mirror_prefixes")}
                data-testid="plugin-mirror-prefixes"
              />
              <p className="text-[11px] text-muted-foreground">
                {t("plugins.mirror_sources_hint")}
              </p>
              {inputError && (
                <p className="text-[11px] text-destructive">{inputError}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  isDisabled={saving}
                  onPress={() => void persist(enabled, prefixesText)}
                  data-testid="plugin-mirror-save"
                >
                  {t("actions.save")}
                </Button>
                {defaults.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={saving}
                    onPress={() => {
                      const value = defaults.join("\n");
                      setPrefixesText(value);
                      void persist(enabled, value);
                    }}
                    data-testid="plugin-mirror-restore"
                  >
                    {t("plugins.mirror_restore_defaults")}
                  </Button>
                )}
              </div>
            </div>
          )}
          {message && (
            <p
              className={
                message.kind === "ok"
                  ? "mt-1 text-[11px] text-muted-foreground"
                  : "mt-1 text-[11px] text-destructive"
              }
            >
              {message.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** 本地导入文件类型判断：.json（或 JSON MIME）按插件包 JSON 解析，其余按 zip 插件包走未签名确认上传。 */
function isJsonPluginBundleFile(file: File): boolean {
  return file.name.toLowerCase().endsWith(".json") || file.type === "application/json";
}

/**
 * settings.section 挂点里「带 page」的贡献（契约 v2 §1.4 的富设置 / 自定义 UI 覆盖）：
 * 渲染成指向 `/api/plugins/:id/ui/<page>` 的沙箱 iframe，按 `order` 排序。
 * 不带 page 的贡献由动作机制处理（此处不渲染），不再按插件 id 硬编码任何组件。
 */
function PluginSettingsPages({
  plugin,
  divided = false,
}: {
  plugin: PluginMeta;
  /** 上方还有 schema/旧 sections/凭证时，用一条细线与页面内容分隔；页面独占时由面板顶线分隔即可 */
  divided?: boolean;
}) {
  const { t } = useTranslation();
  // 设置页内嵌面板没有列表上下文：只接 settings 分支，entryId / viewId 静默忽略。
  const navigate = useMemo(() => createPluginNavigate({}), []);
  const contributions = useContributions("settings.section");
  const pages = useMemo(
    () =>
      contributions
        .filter((item) => item.plugin === plugin.id && item.page && !item.op)
        .slice()
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [contributions, plugin.id],
  );

  if (pages.length === 0) return null;

  return (
    <div className={cn("space-y-3", divided && "border-t border-border/50 pt-3")}>
      {pages.map((item) => {
        // 富页面高度：优先用贡献声明的 height（px），缺省回落 420；夹到 240–720 区间防异常值
        const pageHeight = Math.min(720, Math.max(240, item.height ?? 420));
        return (
          <div key={item.id} className={item.label ? "space-y-2" : undefined}>
            {item.label && (
              <div className="text-sm font-medium">{item.label}</div>
            )}
            {/* 页面与插件卡融合：不再套圆角边框/底色，由页面自身内容直接承接 */}
            <div className="w-full overflow-hidden" style={{ height: pageHeight }}>
              <SandboxFrame
                pluginId={plugin.id}
                page={item.page}
                title={item.label || plugin.name}
                permissions={item.permissions}
                onNavigate={navigate}
                className="h-full w-full"
              />
            </div>
          </div>
        );
      })}
      <p className="text-[11px] text-muted-foreground/70">
        {t("plugins.settings_page_hint")}
      </p>
    </div>
  );
}

/**
 * settings.section 里带 `panel: true` 的宿主渲染声明式面板（ResultKindPanel）：
 * 由插件 `action` 返回 PanelSpec，宿主用原生控件/列表直接画，没有 iframe/独立滚动容器。
 * 与带 `page` 的沙箱富页面互斥；同样不按插件 id 硬编码。
 */
function PluginDeclarativePanels({
  plugin,
  divided = false,
}: {
  plugin: PluginMeta;
  divided?: boolean;
}) {
  const contributions = useContributions("settings.section");
  const panels = useMemo(
    () =>
      contributions
        .filter((item) => item.plugin === plugin.id && item.panel && item.action && !item.op)
        .slice()
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [contributions, plugin.id],
  );
  if (panels.length === 0) return null;
  return (
    <div className={cn("space-y-4", divided && "border-t border-border/50 pt-3")} data-slot="plugin-declarative-panels">
      {panels.map((item) => (
        <PluginDeclarativePanel
          key={item.id}
          plugin={plugin.id}
          loadAction={item.action ?? ""}
          surface={item.surface ?? "settings.section"}
          label={item.label || undefined}
        />
      ))}
    </div>
  );
}

/**
 * 已安装插件的设置区：manifest sections 表单 + settings.section 富页面。
 * 两段都为空则不占位（插件只有清单卡片，符合「没声明就没有」）。
 */
function PluginSettingsPanel({ plugin }: { plugin: PluginMeta }) {
  // Hook 必须无条件调用：schema 会在插件重载 / 清单刷新后变化，若放在早 return 之后，
  // 同一个已挂载实例的 Hook 顺序会变，React 抛 "Rendered fewer/more hooks than expected"。
  const contributions = useContributions("settings.section");

  // 契约 v2 §3：插件声明了 settings.schema 时，由通用渲染器统一出表单 + 结果；
  // 旧的 sections / credentialSites / 自定义 page 全部隐藏，避免同一条设置出现两遍。
  if (plugin.schema && plugin.schema.groups.length > 0) {
    return (
      <div className="border-t border-border/50 px-3.5 py-3">
        <SettingsSchemaForm plugin={plugin} />
      </div>
    );
  }

  const hasManifestSections = plugin.sections.some(
    (section) => section.fields.length > 0,
  );
  // P6 待删：这条「旧 manifest sections / 自绘 settings.section 页」兜底路径，只为尚未声明
  // settings.schema 的插件保留。已声明 schema 的插件（含 bili/zhihu）在函数开头就 return 了，
  // 不会落到这里，因此旧的 page 不会挡住通用表单；等全部插件迁到 schema 后整段删除。
  const hasPages = contributions.some(
    (item) => item.plugin === plugin.id && item.page && !item.op,
  );
  const hasPanels = contributions.some(
    (item) => item.plugin === plugin.id && item.panel && item.action && !item.op,
  );
  // 与 SettingsSchemaForm / 后端 requireCredentialAccess 同口径：内置插件视为已获全部能力，
  // 外部插件必须声明 credentials 权限；不能访问凭证库的插件即使带了推导站点也不渲染站点凭证区，
  // 避免旧插件路径请求 /credentials 撞 403。
  const hasCredentialSites =
    pluginHasCredentialAccess(plugin) && (plugin.credentialSites ?? []).length > 0;
  if (!hasManifestSections && !hasPages && !hasPanels && !hasCredentialSites) return null;

  return (
    <div className="space-y-4 border-t border-border/50 px-3.5 py-3">
      {hasManifestSections && <PluginSectionForm plugin={plugin} />}
      {hasCredentialSites && <CredentialSitesForm plugin={plugin} />}
      <PluginSettingsPages
        plugin={plugin}
        divided={hasManifestSections || hasCredentialSites}
      />
      <PluginDeclarativePanels
        plugin={plugin}
        divided={hasManifestSections || hasCredentialSites || hasPages}
      />
    </div>
  );
}

/**
 * app.command 挂点（契约 v2 §2）：应用级命令区。渲染所有启用插件的应用级命令，
 * 点下去走现有 bridge 动作协议（PluginSlot 统一处理 fields / confirm / refresh）。
 * 没有贡献时整块不出现。
 */
function AppCommandsBlock() {
  const { t } = useTranslation();
  const contributions = useContributions("app.command");
  const count = contributions.filter((item) => !item.op).length;
  if (count === 0) return null;

  return (
    <div className="mb-3 rounded-lg border border-border/60 p-3.5">
      <div className="text-xs font-medium text-muted-foreground">
        {t("plugins.commands_title")}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <PluginSlot surface="app.command" variant="toolbar" selection={{}} />
      </div>
    </div>
  );
}

type PluginTabKey = "installed" | "discover";

/**
 * README 里的链接一律开新标签：详情是应用内弹窗，直接导航走用户就回不到应用了。
 * `components` 只喂给 toJsxRuntime，不进 unified 管线（见 lib/parse-html.ts 注释）。
 */
const README_COMPONENTS: Components = {
  // node 是 hast 的元信息，DOM 属性里不能出现，丢掉
  a: ({ node: _node, ...props }) =>
    createElement("a", {
      ...(props as ComponentProps<"a">),
      target: "_blank",
      rel: "noopener noreferrer",
    }),
  // README 截图统一走宿主的 ArticleImage：相对路径按 ArticleLinkContext 的 README
  // 源地址解析，并经后端 /api/proxy/image 抓取，避免依赖浏览器直连 GitHub。
  img: ({ node: _node, src, alt, width, height }) => (
    <ArticleImage
      src={typeof src === "string" ? src : undefined}
      alt={typeof alt === "string" ? alt : ""}
      width={
        typeof width === "string" || typeof width === "number"
          ? width
          : undefined
      }
      height={
        typeof height === "string" || typeof height === "number"
          ? height
          : undefined
      }
    />
  ),
};

/** 插件详情里的 README：HTML 直接消毒渲染；Markdown 原文交给后端 goldmark 渲染后再消毒展示。 */
function PluginReadme({
  content,
  markdown,
  baseUrl,
}: {
  content: string;
  markdown: boolean;
  baseUrl?: string;
}) {
  const { t } = useTranslation();
  const [renderedHtml, setRenderedHtml] = useState<string | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!markdown) {
      setRenderedHtml(null);
      setRenderFailed(false);
      return;
    }
    if (!content.trim()) {
      setRenderedHtml("");
      setRenderFailed(false);
      return;
    }
    let alive = true;
    setRenderedHtml(null);
    setRenderFailed(false);
    renderPluginReadme(content)
      .then((out) => {
        if (alive) setRenderedHtml(out);
      })
      .catch(() => {
        if (alive) setRenderFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [content, markdown, retryNonce]);

  const html = markdown ? renderedHtml : content;
  const parsed = useMemo(() => {
    if (!html || !html.trim()) return null;
    try {
      return parseHtml(html, { components: README_COMPONENTS }).toContent();
    } catch {
      return null;
    }
  }, [html]);

  if (markdown && renderFailed) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>{t("plugins.detail_read_failed")}</span>
        <Button
          size="sm"
          variant="outline"
          onPress={() => setRetryNonce((n) => n + 1)}
        >
          {t("actions.retry")}
        </Button>
      </div>
    );
  }
  if (markdown && renderedHtml === null) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("plugins.detail_loading")}
      </p>
    );
  }
  if (!parsed) {
    return (
      <p className="text-sm text-muted-foreground">{t("plugins.detail_empty")}</p>
    );
  }
  return (
    <ArticleLinkContext.Provider value={baseUrl}>
      <div className="prose prose-sm max-w-none text-foreground dark:prose-invert">
        {parsed}
      </div>
    </ArticleLinkContext.Provider>
  );
}

/**
 * 行尾「⋯」菜单：把诊断与卸载这类次级/破坏性操作收起来，卡片上只留开关。
 * 内置插件也保留诊断入口（不能卸载，所以不渲染卸载项）。
 */
function PluginRowMenu({
  label,
  testId,
  onDiagnostics,
  onUninstall,
}: {
  label: string;
  testId?: string;
  onDiagnostics: () => void;
  onUninstall?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={label}
        data-testid={testId}
        className="inline-flex size-7 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground data-[pressed]:bg-secondary"
      >
        <MoreHorizontal className="size-4" />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={label}
          onAction={(key) => {
            if (key === "diagnostics") onDiagnostics();
            else if (key === "uninstall") onUninstall?.();
          }}
        >
          <Dropdown.Item
            key="diagnostics"
            id="diagnostics"
            textValue={t("plugins.diag_open")}
            data-testid="plugin-row-diagnostics"
          >
            <Stethoscope className="size-4" aria-hidden />
            <Label>{t("plugins.diag_open")}</Label>
          </Dropdown.Item>
          {onUninstall && (
            <Dropdown.Item
              key="uninstall"
              id="uninstall"
              textValue={t("plugins.uninstall")}
              variant="danger"
              data-testid="plugin-row-uninstall"
            >
              <Trash2 className="size-4 text-destructive" aria-hidden />
              <Label>{t("plugins.uninstall")}</Label>
            </Dropdown.Item>
          )}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

type MarketFilter = "all" | "uninstalled" | "bundle" | "official" | "community";

const MARKET_FILTER_OPTIONS: {
  value: MarketFilter;
  labelKey: string;
  icon: LucideIcon;
}[] = [
  { value: "all", labelKey: "plugins.market_filter_all", icon: LayoutGrid },
  {
    value: "uninstalled",
    labelKey: "plugins.market_hide_installed",
    icon: CircleSlash,
  },
  { value: "bundle", labelKey: "plugins.bundle_badge", icon: Package },
  { value: "official", labelKey: "plugins.tier_official", icon: BadgeCheck },
  { value: "community", labelKey: "plugins.tier_community", icon: Users },
];

/** 插件页头部工具条统一控件样式：筛选、搜索框、搜索/导入/操作按钮共用同一套高度、圆角、边框与底色。 */
const PLUGIN_TOOLBAR_CONTROL_CLASS =
  "h-8 shrink-0 rounded-md border border-border bg-background text-xs font-medium text-foreground outline-none transition-colors hover:bg-default/40 data-[pressed]:bg-default/60 active:bg-default/60";
const PLUGIN_TOOLBAR_ICON_CLASS = `${PLUGIN_TOOLBAR_CONTROL_CLASS} inline-flex w-8 items-center justify-center`;

const INSTALL_STAGE_LABEL_KEYS: Record<string, string> = {
  locating: "plugins.install_stage_locating",
  downloading: "plugins.install_stage_downloading",
  verifying: "plugins.install_stage_verifying",
  installing: "plugins.install_stage_installing",
  finalizing: "plugins.install_stage_finalizing",
  done: "plugins.install_stage_done",
};

function installProgressFraction(
  progress: PluginInstallProgress | undefined,
): number | undefined {
  if (!progress) return undefined;
  // 下载阶段不知道包大小时保持不确定动画（不编造百分比）；其余阶段都有真实阶段百分比。
  if (progress.stage === "downloading" && !progress.totalBytes) return undefined;
  return Math.max(0, Math.min(100, progress.percent)) / 100;
}

function installProgressLabel(
  t: TFunction,
  progress: PluginInstallProgress | undefined,
  fallbackKey = "plugins.market_installing",
): string {
  if (!progress) return t(fallbackKey);
  const stageKey =
    INSTALL_STAGE_LABEL_KEYS[progress.stage] ?? "plugins.install_stage_installing";
  const stage = t(stageKey);
  if (progress.stage === "downloading" && !progress.totalBytes) {
    return t("plugins.install_progress_indeterminate", { stage });
  }
  const percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
  return t("plugins.install_progress_percent", { stage, percent });
}

/**
 * 安装/更新/添加记录按钮统一形态：安装中保留按钮宽度，用按钮内填充表示进度
 * （单个插件按后端流式接口回报的真实阶段/下载字节进度填充，插件包按已完成成员数 + 当前成员进度填充），
 * 不再显示「处理中」文案。
 */
function InstallActionButton({
  label,
  installingLabel,
  installing,
  disabled = false,
  variant = "primary",
  className,
  progress,
  icon = <Download className="size-3.5" aria-hidden />,
  testId,
  onPress,
}: {
  label: ReactNode;
  installingLabel: ReactNode;
  installing: boolean;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "outline";
  className?: string;
  progress?: number;
  icon?: ReactNode;
  testId?: string;
  onPress: () => void;
}) {
  const pct =
    progress === undefined
      ? undefined
      : Math.max(4, Math.min(100, Math.round(progress * 100)));
  return (
    <Button
      size="sm"
      variant={variant}
      className={cn("relative overflow-hidden", className)}
      style={installing ? { opacity: 1 } : undefined}
      isDisabled={disabled || installing}
      aria-busy={installing || undefined}
      data-installing={installing ? "true" : undefined}
      data-testid={testId}
      onPress={onPress}
    >
      {installing && (
        <span
          aria-hidden
          data-slot="install-progress-fill"
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 bg-current/25",
            pct === undefined
              ? "plugin-install-fill w-full"
              : "transition-[width] duration-300 ease-out",
          )}
          style={pct !== undefined ? { width: `${pct}%` } : undefined}
        />
      )}
      <span
        className="relative z-10 inline-flex items-center gap-1.5"
        aria-busy={installing || undefined}
      >
        {!installing && icon}
        {installing ? installingLabel : label}
      </span>
    </Button>
  );
}

/**
 * 设置 → 插件。
 *
 * 一页两个页签：**已安装**（清单、启停、卸载、各自的设置段）与**发现**（插件市场里的
 * 全部插件，可搜索、可安装、可更新）。
 *
 * 「已安装」的清单 / 启停 / 崩溃原因全走 API；设置区**完全由插件声明驱动**，不再按
 * 插件 id 挂组件：manifest 的 `sections` 用通用字段表单渲染（`PluginSectionForm`），
 * `settings.section` 挂点里带 `page` 的贡献用沙箱 iframe 渲染（`PluginSettingsPages`）。
 * 停用后设置区与自动化动作一并消失 —— 这里只管界面，动作失效由后端 dispatch 保证。
 *
 * 来源徽章（契约 v2 §3）：已安装与发现两处都按后端 `tier`（安装时持久化）显示
 * 官方 / 社区；社区插件再带「已审核 / 未审核」；`transport`（打包方式）不再被当成来源。
 *
 * 视觉上沿用设置页那张分区卡：整页一张卡，卡头左侧是页签、右侧是当前页签的操作，
 * 卡内每个插件是一个**细边框分组**（图标/名称/版本/说明 + 右侧开关与卸载）；启用且有
 * 设置声明的插件，在分组内用一条分隔线直接接设置区，不再另套底色面板。
 */
export function PluginsSettings() {
  const { t, i18n } = useTranslation();
  // 插件字典来自 `GET /api/plugins/areas`（与各挂点共享同一份小仓）：卡片标题的
  // `{"$t":"key"}` 按当前界面语言在这里解析，缺键回落 key、缺 title 回落 name。
  const { dictionaries } = usePluginAreas();
  const [tab, setTab] = useState<PluginTabKey>("installed");
  const [plugins, setPlugins] = useState<PluginMeta[] | null>(null);
  // 两个错误分开存：市场拉取失败不该把「已安装」那一段的错误条也点亮，
  // 反过来也一样 —— 否则用户看到报错却不知道是哪一块坏了。
  const [listError, setListError] = useState<string | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 本地上传未签名确认：选完包先落到这里，用户在确认弹窗里点头才真上传
  const [pendingUpload, setPendingUpload] = useState<File | null>(null);
  // 卸载二次确认：点「卸载」先落到这里，确认后才真调 DELETE
  const [pendingUninstall, setPendingUninstall] = useState<PluginMeta | null>(
    null,
  );
  // 诊断弹窗：打开时实时拉 GET /api/plugins/:id/diagnostics（不含设置值与凭证）
  const [diagnosticsPlugin, setDiagnosticsPlugin] = useState<PluginMeta | null>(
    null,
  );
  // 发现页：当前展示的市场清单（搜索时是过滤结果）、搜索词、正在安装的插件 id 集合
  const [market, setMarket] = useState<MarketPlugin[] | null>(null);
  const [marketQuery, setMarketQuery] = useState("");
  const marketQueryRef = useRef(marketQuery);
  useEffect(() => {
    marketQueryRef.current = marketQuery;
  }, [marketQuery]);
  // 搜索框默认收起，点搜索按钮才展开；展开后再点按钮 / 回车触发搜索。
  const [marketSearchOpen, setMarketSearchOpen] = useState(false);
  // 发现页漏斗筛选：默认忽略已安装（留着的只有可更新项）；也可按插件包 / 官方 / 社区筛。
  const [marketFilter, setMarketFilter] = useState<MarketFilter>("uninstalled");
  // 每个插件独立跟踪安装中状态：装 A 时仍可继续点 B，互不阻塞。
  const [installingIds, setInstallingIds] = useState<Set<string>>(
    () => new Set(),
  );
  const installingIdsRef = useRef<Set<string>>(new Set());
  // 安装进度（按 UI 行 key：市场单插件=插件 id，插件包成员=成员 key）：
  // 由流式安装接口按真实阶段与下载字节推送，安装结束即清理。
  const [installProgress, setInstallProgress] = useState<
    Record<string, PluginInstallProgress>
  >({});
  // 安装前先确认：把插件申请的权限与代抓主机亮出来，用户点头再装（对应契约 v2 §1.1）。
  const [pendingInstall, setPendingInstall] = useState<MarketPlugin | null>(null);
  // 启用前权限确认：需要确认的插件点启用时先落这里，允许后全量授权再启用。
  const [pendingConsent, setPendingConsent] = useState<{
    pluginId: string;
    name: string;
    grants: PluginGrants;
  } | null>(null);
  // 权限确认成功后授权变了：给授权面板换 key 重挂，摘要立刻变全开（面板自己不会收到外部变更）。
  const [grantsEpoch, setGrantsEpoch] = useState(0);
  // 详情弹窗：存整条市场项而不是 id —— 弹窗要读 readmeHtml / homepage，
  // 只存 id 的话市场清单刷新一次（如安装完重拉）弹窗内容就跟着变空了。
  const [detailItem, setDetailItem] = useState<MarketPlugin | null>(null);
  // 成员行打开详情时记下来源 registry：第三方/社区成员图标按 source 解析，顶层市场项保持旧路由。
  const [detailSource, setDetailSource] = useState<string | undefined>(undefined);
  // 详情 README 来源：清单里有 readmeHtml（HTML）直接用；只有 readme（Markdown 原文）时走后端渲染。
  // readmeUrl 按需拉回来的也是 HTML，覆盖初始内容。
  const [detailReadme, setDetailReadme] = useState<{
    content: string;
    markdown: boolean;
  }>({ content: "", markdown: false });
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  // 展开中的插件包 id（内联下拉，各包独立，可同时展开多个；不弹包级 Modal，避免成员详情叠框）。
  const [expandedBundles, setExpandedBundles] = useState<Set<string>>(
    () => new Set(),
  );
  // 正在执行的插件包批量/单成员操作（按包记录，A 包装成员时不影响 B 包动作）；单包内串行防重复触发。
  const [bundleBusy, setBundleBusy] = useState<
    Record<string, { memberId?: string }>
  >({});
  // 正在写安装记录（添加到已安装 / 安装前写快照）的插件包 id。
  const [bundleRecordBusyId, setBundleRecordBusyId] = useState<string | null>(
    null,
  );
  // 插件包成员级失败原因：bundleId → memberId → 原因（单成员失败不中断其他成员）。
  const [bundleErrors, setBundleErrors] = useState<
    Record<string, Record<string, string>>
  >({});
  // 正在移除的导入包来源 URL（防重复点击；只删记住的来源链接，不动安装记录/已装插件）。
  const [removingBundleUrl, setRemovingBundleUrl] = useState<string | null>(
    null,
  );
  // 卸载插件包确认弹窗：默认仅移除包记录，也可同时卸载包内已装插件。
  const [pendingBundleUninstall, setPendingBundleUninstall] = useState<{
    item: MarketPlugin;
    installedMembers: { id: string; name: string }[];
  } | null>(null);
  const [uninstallBundleMode, setUninstallBundleMode] = useState<
    "keep" | "members"
  >("keep");
  // 移除来源确认弹窗（不再像旧版点 X 直接删卡片）。
  const [pendingRemoveSource, setPendingRemoveSource] =
    useState<MarketPlugin | null>(null);
  // 批量/单成员安装前的权限确认：确认的不是「装哪些」（成员列表已定），只是亮权限后点头。
  const [pendingBundleInstall, setPendingBundleInstall] = useState<{
    bundle: MarketPlugin;
    members: BundleMemberResolution[];
    addRecord: boolean;
  } | null>(null);
  // 导入插件包弹窗。
  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  // 已安装分组展开状态（按插件 id 记，默认全部折叠）：卡头只保留图标、折叠箭头、名称/来源/版本/规格与右侧开关/菜单。
  const [expandedPlugins, setExpandedPlugins] = useState<Record<string, boolean>>({});
  const togglePluginCollapsed = (id: string) =>
    setExpandedPlugins((prev) => ({ ...prev, [id]: !prev[id] }));

  // 从动作结果引导条直达：展开目标插件卡片并滚动到可视位置；落点指令消费一次后清空。
  const focusPluginId = useSettingsModalStore((state) => state.focusPluginId);
  useEffect(() => {
    if (!focusPluginId) return;
    setExpandedPlugins((prev) => ({ ...prev, [focusPluginId]: true }));
    const el = document.querySelector(`[data-testid="plugin-item-${focusPluginId}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    useSettingsModalStore.getState().consumeFocusPlugin();
  }, [focusPluginId, plugins]);

  // 权限词人话说明：优先用后端下发的中英说明，缺省回落 i18n 文案，再回落原始词。
  const describePermission = (
    word: string,
    descriptions?: PluginGrants["descriptions"],
  ): string => {
    const lang = i18n.language?.startsWith("en") ? "en" : "zh";
    return describePluginPermission(word, descriptions?.[word], lang, t);
  };

  const openDetail = (item: MarketPlugin, source?: string) => {
    setDetailItem(item);
    setDetailSource(source);
    if (item.readmeHtml?.trim()) {
      setDetailReadme({ content: item.readmeHtml, markdown: false });
    } else if (item.readme?.trim()) {
      setDetailReadme({ content: item.readme, markdown: true });
    } else {
      setDetailReadme({ content: "", markdown: false });
    }
    setDetailFailed(false);
    if (!item.readmeUrl) {
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    fetchPluginReadme(item.readmeUrl)
      .then((html) => {
        setDetailReadme({ content: html, markdown: false });
        setDetailFailed(html.trim() === "");
      })
      .catch(() => setDetailFailed(true))
      .finally(() => setDetailLoading(false));
  };

  useEffect(() => {
    let alive = true;
    fetchPlugins()
      .then((list) => {
        if (alive) setPlugins(list);
      })
      .catch((e: unknown) => {
        if (alive) setListError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, []);

  // 市场清单与本地清单并行加载；市场失败不阻塞本页（只在发现页提示）。
  useEffect(() => {
    let alive = true;
    fetchPluginMarket()
      .then((list) => {
        if (alive) {
          setMarket(list);
        }
      })
      .catch((e: unknown) => {
        if (alive) {
          setMarket([]);
          setMarketError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  // 发现页市场清单的静默自愈：窗口重新聚焦 / 页面回到可见 / 停留期间每 2 分钟重拉一次。
  // 后端有 30 分钟 SWR 缓存与 30 秒失败冷却，正常刷新不会重复打 GitHub；
  // 一次限流或网络抖动导致社区暂缺时，用户不用关掉设置页再重开也能补回来。
  useEffect(() => {
    let alive = true;
    let lastRefreshAt = Date.now();
    const refreshSilently = () => {
      if (document.visibilityState === "hidden") return;
      if (marketQueryRef.current.trim() !== "") return;
      const now = Date.now();
      if (now - lastRefreshAt < 15_000) return;
      lastRefreshAt = now;
      void fetchPluginMarket()
        .then((list) => {
          if (alive) setMarket(list);
        })
        .catch(() => {
          // 后台静默刷新失败不打断当前列表；下一次聚焦 / 定时器再试。
        });
    };
    const onFocus = () => refreshSilently();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshSilently();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const timer = window.setInterval(refreshSilently, 120_000);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(timer);
    };
  }, []);

  const rescan = useCallback(async () => {
    setRescanning(true);
    setListError(null);
    try {
      setPlugins(await rescanPlugins());
      // 56-4：新扫进来的外部插件会带进自己的界面贡献（右键菜单 / 工具栏…），
      // 停用也一样要它立刻从各挂点上消失 —— 这里让贡献表失效，挂点自己重拉一次。
      void queryClient.invalidateQueries({
        queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
      });
      // 56-28：视图清单同理 —— 新插件带来自己的视图，停用的要从切换器上消失。
      void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
      // K0：区域贡献（settings.* / entry.* / sidebar / views）走的是独立的区域仓，
      // 不在 react-query 里；重扫后不重拉的话新扫进来的插件入口不会出现在挂点上。
      void refreshPluginAreas();
      invalidateEntryCardDecorations();
    } catch (e: unknown) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setRescanning(false);
    }
  }, []);

  // 重拉一次市场清单（有搜索词就按词搜）。安装、上传、卸载之后都必须重拉：
  // 发现页的「已安装 / 可更新」读的是 market 这份 state，它只在挂载时取过一次，
  // 不重拉的话卸载完发现页还挂着「已安装」，得手动刷新或重搜才对。
  const refreshMarket = useCallback(async () => {
    const q = marketQuery.trim();
    if (!q) {
      const list = await fetchPluginMarket();
      setMarket(list);
      return;
    }
    setMarket(await searchPluginMarket(q));
  }, [marketQuery]);

  // 选包后先挂起，等确认弹窗点头（本地上传未经过签名校验，需要显式确认）。
  const requestUpload = useCallback((file: File) => {
    setListError(null);
    setPendingUpload(file);
  }, []);

  const confirmUpload = useCallback(async () => {
    const file = pendingUpload;
    if (!file) return;
    setUploading(true);
    setListError(null);
    try {
      setPlugins(await uploadPlugin(file, true));
      setTab("installed");
      // 新插件可能带界面贡献与视图；与启停/重扫同一套失效口径。
      void queryClient.invalidateQueries({
        queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
      invalidateEntryCardDecorations();
      // 上传装的包也可能在官方源里：重拉一次，免得发现页还劝你再装一遍。
      await refreshMarket().catch((e: unknown) => {
        setMarketError(e instanceof Error ? e.message : String(e));
      });
    } catch (e: unknown) {
      setListError(
        t("plugins.install_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setUploading(false);
      setPendingUpload(null);
    }
  }, [pendingUpload, refreshMarket, t]);

  const beginInstalling = useCallback((id: string) => {
    if (installingIdsRef.current.has(id)) return false;
    installingIdsRef.current.add(id);
    setInstallingIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    return true;
  }, []);

  const endInstalling = useCallback((id: string) => {
    installingIdsRef.current.delete(id);
    setInstallingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const updateInstallProgress = useCallback(
    (key: string, progress: PluginInstallProgress) => {
      setInstallProgress((prev) => ({
        ...prev,
        [key]: {
          ...progress,
          percent: Math.max(0, Math.min(100, progress.percent)),
        },
      }));
    },
    [],
  );

  const clearInstallProgress = useCallback((key: string) => {
    setInstallProgress((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  // 安装 / 更新一个市场插件：后端下载→校验→安装；完成后刷新本地清单与市场状态。
  // 每个插件 id 独立记录安装中，多个插件可同时安装；完成的插件在底部弹 toast。
  // 新装保持停用；更新若新增了声明权限也保持停用 —— 这里看它是否需要权限确认，需要就弹同一确认弹窗。
  const installFromMarketItem = useCallback(
    async (item: MarketPlugin) => {
      if (!beginInstalling(item.id)) return;
      updateInstallProgress(item.id, { stage: "locating", percent: 2 });
      setMarketError(null);
      try {
        const list = await installFromMarket(
          item.id,
          item.version,
          item.source,
          (progress) => updateInstallProgress(item.id, progress),
        );
        setPlugins(list);
        void queryClient.invalidateQueries({
          queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
        });
        void queryClient.invalidateQueries({
          queryKey: PLUGIN_VIEWS_QUERY_KEY,
        });
        invalidateEntryCardDecorations();
        showToast(
          t(
            item.installed || item.updateAvailable
              ? "plugins.update_success"
              : "plugins.install_success",
            { name: item.name },
          ),
        );
        // 安装本身已完成：先释放该插件的安装中状态（按钮不再保持填充），
        // 市场清单刷新继续在后台跑；刷新失败只报错，不影响本次安装结果。
        endInstalling(item.id);
        // 重新拉市场，更新「已安装 / 可更新」标记
        await refreshMarket().catch((e: unknown) => {
          setMarketError(e instanceof Error ? e.message : String(e));
        });
        // 更新后若新增了声明权限：插件保持停用，直接弹同一确认弹窗。
        // 新装不弹：下载完保持停用，用户去已安装页点「启用」时再弹权限确认（计划里的目标流程）。
        const installedItem = list.find((p) => p.id === item.id);
        if (item.installed && installedItem && !installedItem.enabled) {
          try {
            const grants = await fetchPluginGrants(item.id);
            if (grants.consentRequired) {
              setPendingConsent({ pluginId: item.id, name: item.name, grants });
            }
          } catch {
            // 读不到授权不阻塞：用户稍后在已安装页手动启用时还会再走确认。
          }
        }
      } catch (e: unknown) {
        setMarketError(
          t("plugins.install_failed", {
            reason: e instanceof Error ? e.message : String(e),
          }),
        );
      } finally {
        endInstalling(item.id);
        clearInstallProgress(item.id);
      }
    },
    [
      beginInstalling,
      clearInstallProgress,
      endInstalling,
      refreshMarket,
      t,
      updateInstallProgress,
    ],
  );

  const runMarketSearch = useCallback(async () => {
    setMarketError(null);
    try {
      await refreshMarket();
    } catch (e: unknown) {
      setMarketError(
        t("plugins.market_load_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }, [refreshMarket, t]);

  // 收起搜索框：清空关键词；如果之前已经按词搜过，顺手拉回完整市场清单，避免隐藏的搜索词残留过滤。
  const closeMarketSearch = useCallback(() => {
    const hadQuery = marketQuery.trim() !== "";
    setMarketQuery("");
    setMarketSearchOpen(false);
    if (!hadQuery) return;
    setMarketError(null);
    void fetchPluginMarket()
      .then((list) => setMarket(list))
      .catch((e: unknown) => {
        setMarketError(
          t("plugins.market_load_failed", {
            reason: e instanceof Error ? e.message : String(e),
          }),
        );
      });
  }, [marketQuery, t]);

  // 启停后统一失效贡献表 / 视图清单 / 区域仓 / 新增订阅路由策略。
  const invalidateAfterChange = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
    });
    void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: SYNC_ADD_POLICY_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PLUGIN_CATALOG_QUERY_KEY });
    void refreshPluginAreas();
    invalidateEntryCardDecorations();
  }, []);

  const setEnabled = useCallback(
    async (id: string, enabled: boolean) => {
      setPlugins(await setPluginEnabled(id, enabled));
      invalidateAfterChange();
    },
    [invalidateAfterChange],
  );

  const openConsentFor = useCallback(async (pluginId: string, name: string) => {
    try {
      const grants = await fetchPluginGrants(pluginId);
      setPendingConsent({ pluginId, name, grants });
    } catch (e: unknown) {
      setListError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const toggle = useCallback(
    async (plugin: PluginMeta, next: boolean) => {
      setBusyId(plugin.id);
      setListError(null);
      try {
        if (next) {
          let grants: PluginGrants;
          try {
            grants = await fetchPluginGrants(plugin.id);
          } catch {
            grants = emptyGrants(plugin.id);
          }
          // 需要先确认当前声明的权限：不直接启用，弹权限确认弹窗。
          if (grants.consentRequired) {
            setPendingConsent({ pluginId: plugin.id, name: plugin.name, grants });
            return;
          }
        }
        await setEnabled(plugin.id, next);
      } catch (e: unknown) {
        // 竞态 / 旧数据：后端仍回 consentRequired（409）→ 同样转入确认弹窗。
        if (e instanceof ApiError && e.code === "plugin_consent_required") {
          await openConsentFor(plugin.id, plugin.name);
          return;
        }
        setListError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusyId(null);
      }
    },
    [openConsentFor, setEnabled],
  );

  // 确认权限：先全量保存当前声明的能力词与域名，成功后再启用；任一步失败保持停用。
  const confirmConsent = useCallback(async () => {
    const pending = pendingConsent;
    if (!pending) return;
    setBusyId(pending.pluginId);
    setListError(null);
    try {
      await savePluginGrants(pending.pluginId, {
        capabilities: pending.grants.capabilityEntries
          .filter((entry) => !entry.unknown)
          .map((entry) => entry.value),
        hosts: pending.grants.hostEntries.map((entry) => entry.value),
        replaces: (pending.grants.replaceEntries ?? [])
          .filter((entry) => !entry.unknown)
          .map((entry) => entry.value),
      });
      await setEnabled(pending.pluginId, true);
      setGrantsEpoch((epoch) => epoch + 1);
      setPendingConsent(null);
    } catch (e: unknown) {
      setListError(
        t("plugins.consent_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setBusyId(null);
    }
  }, [pendingConsent, setEnabled, t]);

  // 确认卸载：DELETE 回整份清单，页面直接用它刷新；贡献表 / 视图清单跟着失效。
  const confirmUninstall = useCallback(async () => {
    if (!pendingUninstall) return;
    const plugin = pendingUninstall;
    setBusyId(plugin.id);
    setListError(null);
    try {
      setPlugins(await uninstallPlugin(plugin.id));
      // 插件卸掉后它的界面贡献与视图都要从各挂点消失 —— 与启停同一套失效口径。
      void queryClient.invalidateQueries({
        queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
      // 与启停同一套口径：卸载后区域贡献也要立刻从各挂点消失。
      void refreshPluginAreas();
      invalidateEntryCardDecorations();
      setPendingUninstall(null);
      // 卸载后必须重拉市场：发现页那份清单还带着「已安装」，不重拉得手动搜索才更新。
      await refreshMarket().catch((e: unknown) => {
        setMarketError(e instanceof Error ? e.message : String(e));
      });
    } catch (e: unknown) {
      setListError(
        t("plugins.uninstall_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setBusyId(null);
    }
  }, [pendingUninstall, refreshMarket, t]);

  const toggleBundle = useCallback((id: string) => {
    setExpandedBundles((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const setBundleMemberError = useCallback(
    (bundleId: string, memberId: string, message?: string) => {
      setBundleErrors((prev) => {
        const current = prev[bundleId] ?? {};
        if (message === undefined) {
          if (!(memberId in current)) return prev;
          const next = { ...current };
          delete next[memberId];
          if (Object.keys(next).length > 0) {
            return { ...prev, [bundleId]: next };
          }
          const rest = { ...prev };
          delete rest[bundleId];
          return rest;
        }
        return { ...prev, [bundleId]: { ...current, [memberId]: message } };
      });
    },
    [],
  );

  // 逐个安装成员：先写安装记录（安装全部/补装时），成员走普通单插件安装并带上解析出的
  // 来源 registry（新装默认停用）；单个失败只记在该成员行，不中断其余成员。
  const runBundleInstall = useCallback(
    async (
      bundle: MarketPlugin,
      members: BundleMemberResolution[],
      addRecord: boolean,
    ) => {
      const bundleId = bundle.id;
      setBundleErrors((prev) => {
        if (!(bundleId in prev)) return prev;
        const next = { ...prev };
        delete next[bundleId];
        return next;
      });
      setBundleBusy((prev) => ({ ...prev, [bundleId]: {} }));
      let installedAny = false;
      const installedNames: string[] = [];
      try {
        if (addRecord) {
          setBundleRecordBusyId(bundleId);
          let recordFailed = false;
          try {
            await addInstalledPluginBundle(bundleId);
            await refreshMarket().catch(() => undefined);
          } catch (e: unknown) {
            recordFailed = true;
            setBundleMemberError(
              bundleId,
              "__bundle__",
              t("plugins.install_failed", {
                reason: e instanceof Error ? e.message : String(e),
              }),
            );
          } finally {
            setBundleRecordBusyId(null);
          }
          // 记录没落库就中止后续成员安装，避免装完插件却没有持久化插件包记录。
          if (recordFailed) return;
        }
        for (const res of members) {
          const plugin = res.plugin;
          if (!plugin) continue;
          const memberKey = bundleMemberKey(res) || plugin.id;
          setBundleBusy((prev) => ({
            ...prev,
            [bundleId]: { memberId: memberKey },
          }));
          updateInstallProgress(memberKey, { stage: "locating", percent: 2 });
          try {
            const memberSource = res.source ?? plugin.source;
            const list = await installFromMarket(
              plugin.id,
              plugin.version,
              memberSource,
              (progress) => updateInstallProgress(memberKey, progress),
            );
            setPlugins(list);
            installedAny = true;
            installedNames.push(plugin.name || plugin.id);
            setBundleMemberError(bundleId, memberKey);
          } catch (e: unknown) {
            setBundleMemberError(
              bundleId,
              memberKey,
              e instanceof Error ? e.message : String(e),
            );
          } finally {
            clearInstallProgress(memberKey);
          }
        }
        if (installedNames.length > 0) {
          showToast(
            t("plugins.install_success", {
              name: installedNames.join(t("plugins.dep_list_sep")),
            }),
          );
        }
      } finally {
        setBundleBusy((prev) => {
          if (!(bundleId in prev)) return prev;
          const next = { ...prev };
          delete next[bundleId];
          return next;
        });
        if (installedAny) invalidateAfterChange();
        await refreshMarket().catch((e: unknown) => {
          setMarketError(e instanceof Error ? e.message : String(e));
        });
      }
    },
    [
      clearInstallProgress,
      invalidateAfterChange,
      refreshMarket,
      setBundleMemberError,
      t,
      updateInstallProgress,
    ],
  );

  const requestBundleInstall = useCallback(
    (
      bundle: MarketPlugin,
      members: BundleMemberResolution[],
      addRecord: boolean,
    ) => {
      if (members.length === 0) return;
      setPendingBundleInstall({ bundle, members, addRecord });
    },
    [],
  );

  const confirmBundleInstall = useCallback(() => {
    const pending = pendingBundleInstall;
    if (!pending) return;
    setPendingBundleInstall(null);
    void runBundleInstall(pending.bundle, pending.members, pending.addRecord);
  }, [pendingBundleInstall, runBundleInstall]);

  const addBundleToInstalled = useCallback(
    async (item: MarketPlugin) => {
      setBundleRecordBusyId(item.id);
      setMarketError(null);
      setBundleMemberError(item.id, "__bundle__");
      try {
        await addInstalledPluginBundle(item.id);
        await refreshMarket().catch((e: unknown) => {
          setMarketError(e instanceof Error ? e.message : String(e));
        });
      } catch (e: unknown) {
        const message = t("plugins.install_failed", {
          reason: e instanceof Error ? e.message : String(e),
        });
        setBundleMemberError(item.id, "__bundle__", message);
      } finally {
        setBundleRecordBusyId(null);
      }
    },
    [refreshMarket, setBundleMemberError, t],
  );

  const submitRemoveSource = useCallback(async () => {
    const item = pendingRemoveSource;
    setPendingRemoveSource(null);
    const source = item?.source;
    if (!item || !source) return;
    setRemovingBundleUrl(source);
    setMarketError(null);
    try {
      await removeImportedPluginBundle(source);
      await refreshMarket();
    } catch (e: unknown) {
      setMarketError(
        t("plugins.install_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setRemovingBundleUrl(null);
    }
  }, [pendingRemoveSource, refreshMarket, t]);

  const confirmUninstallBundle = useCallback(async () => {
    const pending = pendingBundleUninstall;
    if (!pending) return;
    const uninstallMembers =
      uninstallBundleMode === "members" && pending.installedMembers.length > 0;
    setPendingBundleUninstall(null);
    setListError(null);
    setBundleRecordBusyId(pending.item.id);
    try {
      const result = await removeInstalledPluginBundle(
        pending.item.id,
        uninstallMembers,
      );
      setPlugins(result.plugins);
      invalidateAfterChange();
      if (result.failed.length > 0) {
        const message = t("plugins.bundle_uninstall_failed", {
          details: result.failed
            .map((f) => `${f.name || f.id}: ${f.error}`)
            .join("；"),
        });
        if (tab === "discover") setMarketError(message);
        else setListError(message);
      }
      await refreshMarket().catch((e: unknown) => {
        setMarketError(e instanceof Error ? e.message : String(e));
      });
    } catch (e: unknown) {
      const message = t("plugins.install_failed", {
        reason: e instanceof Error ? e.message : String(e),
      });
      if (tab === "discover") setMarketError(message);
      else setListError(message);
    } finally {
      setBundleRecordBusyId(null);
    }
  }, [
    invalidateAfterChange,
    pendingBundleUninstall,
    refreshMarket,
    t,
    tab,
    uninstallBundleMode,
  ]);

  // 链接导入与本地 JSON 导入共用收尾：切到发现页、清搜索重拉，并原位展开导入的包。
  const completeBundleImport = useCallback(
    async (imported: MarketPlugin) => {
      setTab("discover");
      setMarketQuery("");
      let next: MarketPlugin[];
      try {
        next = await fetchPluginMarket();
      } catch {
        next = [
          imported,
          ...(market ?? []).filter((it) => it.id !== imported.id),
        ];
      }
      setMarket(next);
      setBundleErrors((prev) => {
        if (!(imported.id in prev)) return prev;
        const nextErrors = { ...prev };
        delete nextErrors[imported.id];
        return nextErrors;
      });
      // 导入成功后自动展开该包，方便立即查看成员并安装。
      setExpandedBundles((prev) => new Set(prev).add(imported.id));
      showToast(t("plugins.bundle_import_success", { name: imported.name }));
    },
    [market, t],
  );

  const submitImportBundle = useCallback(async () => {
    const raw = importUrl.trim();
    if (!raw || importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const imported = await importPluginBundle(raw);
      setImportOpen(false);
      setImportUrl("");
      await completeBundleImport(imported);
    } catch (e: unknown) {
      setImportError(
        t("plugins.bundle_import_failed", {
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    } finally {
      setImporting(false);
    }
  }, [completeBundleImport, importUrl, importing]);

  // 从本地导入 bundle.json：直接上传并持久化，不依赖链接；失败用底部 toast 给出可读原因。
  const importLocalBundleFile = useCallback(
    async (file: File) => {
      if (importing) return;
      setImporting(true);
      setListError(null);
      setMarketError(null);
      try {
        const imported = await importLocalPluginBundle(file);
        await completeBundleImport(imported);
      } catch (e: unknown) {
        showToast(
          t("plugins.bundle_import_failed", {
            reason: e instanceof Error ? e.message : String(e),
          }),
        );
      } finally {
        setImporting(false);
      }
    },
    [completeBundleImport, importing, t],
  );

  // 发现页里「已装 / 可更新」的判断以本机清单为准，后端 marketState 只做兜底：
  // 刚在已安装页卸载或启停过，市场那份缓存还可能是旧的。
  const installed = useMemo(() => {
    const map = new Map<string, PluginMeta>();
    for (const p of plugins ?? []) map.set(p.id, p);
    return map;
  }, [plugins]);

  const installedCount = plugins?.length ?? 0;

  // 已安装页的插件包区：只列本地有安装记录的包；顺序沿用市场清单。
  const installedBundles = useMemo(
    () =>
      (market ?? []).filter(
        (item) => item.kind === "bundle" && item.bundleInstalled,
      ),
    [market],
  );

  // 发现页只列「还能装或能更新」的（已装且最新的一律不列，避免一屏都是已安装），
  // 搜索时例外：用户主动搜某个名字，已装的也要能搜到、看到版本。
  const discovering = marketQuery.trim() !== "";

  // 插件包卡片：发现页与已安装页共用；点击头部原位内联展开，成员行点开现有插件详情 Modal。
  const renderBundleCard = (item: MarketPlugin) => {
    const expanded = expandedBundles.has(item.id);
    const resolutions = resolveBundleMembers(item, installed);
    const progress = bundleProgress(resolutions);
    const errors = bundleErrors[item.id] ?? {};
    const memberErrorCount = Object.keys(errors).filter(
      (key) => key !== "__bundle__",
    ).length;
    const hasRecord = Boolean(item.bundleInstalled);
    const busyHere = bundleBusy[item.id] !== undefined;
    const installing = busyHere;
    const currentMemberKey = bundleBusy[item.id]?.memberId;
    const currentMemberProgress = currentMemberKey
      ? installProgress[currentMemberKey]
      : undefined;
    const currentMemberFraction = installProgressFraction(currentMemberProgress);
    // 插件包整体进度 = (已完成成员数 + 当前成员真实进度) / 成员总数；当前成员尚无线程进度时按已完成数算。
    const overallProgress =
      progress.total > 0
        ? Math.max(
            0,
            Math.min(
              1,
              (progress.done +
                (installing && currentMemberFraction !== undefined
                  ? currentMemberFraction
                  : 0)) /
                progress.total,
            ),
          )
        : undefined;
    const recordBusy = bundleRecordBusyId === item.id;
    const actionsDisabled = installing || recordBusy;
    const removingSource = Boolean(
      item.source && removingBundleUrl === item.source,
    );
    const status = (() => {
      if (item.error) return null;
      if (installing) {
        return (
          <span className="tabular-nums">
            {t("plugins.bundle_installing_progress", {
              done: progress.done,
              total: progress.total,
            })}
          </span>
        );
      }
      if (progress.allInstalled) {
        return (
          <span className="inline-flex items-center gap-1 text-foreground">
            <Check className="size-3.5" aria-hidden />
            {t("plugins.bundle_all_installed")}
          </span>
        );
      }
      if (progress.done > 0 || hasRecord) {
        return (
          <span className="tabular-nums">
            {t("plugins.bundle_installed_progress", {
              done: progress.done,
              total: progress.total,
            })}
          </span>
        );
      }
      return <span>{t("plugins.bundle_status_uninstalled")}</span>;
    })();

    const installedMembersForUninstall = resolutions
      .filter(
        (res) =>
          res.installed && installed.get(res.id)?.transport === "http",
      )
      .map((res) => ({
        id: res.id,
        name:
          installed.get(res.id)?.name ||
          res.plugin?.name ||
          res.id,
      }));
    // 仅手动 URL 导入的包保留「移除来源」；官方 / 社区发现包不提供该入口。
    const canRemoveSource = Boolean(
      (item.imported || item.tier === "imported") && item.source,
    );
    const showBundleKindBadge = tab === "discover";
    const hasFooterLeft =
      (hasRecord && !item.error) ||
      canRemoveSource ||
      (!item.error && (!progress.allInstalled || memberErrorCount > 0));

    let mainAction: ReactNode = null;
    if (progress.pending.length > 0) {
      const installLabel = hasRecord
        ? t("plugins.bundle_install_missing", {
            count: progress.pending.length,
          })
        : t("plugins.bundle_install_all", {
            count: progress.pending.length,
          });
      mainAction = (
        <InstallActionButton
          variant="primary"
          className="h-11 sm:h-8"
          installing={installing}
          installingLabel={
            currentMemberProgress
              ? t("plugins.bundle_installing_with_progress", {
                  done: progress.done,
                  total: progress.total,
                  label: installProgressLabel(t, currentMemberProgress),
                })
              : t("plugins.bundle_installing_progress", {
                  done: progress.done,
                  total: progress.total,
                })
          }
          progress={overallProgress}
          disabled={actionsDisabled}
          label={installLabel}
          onPress={() => requestBundleInstall(item, progress.pending, true)}
        />
      );
    } else if (progress.allInstalled) {
      if (!hasRecord) {
        mainAction = (
          <InstallActionButton
            variant="primary"
            className="h-11 sm:h-8"
            installing={recordBusy}
            installingLabel={t("plugins.market_adding")}
            disabled={actionsDisabled}
            icon={null}
            label={t("plugins.bundle_add_installed")}
            onPress={() => void addBundleToInstalled(item)}
          />
        );
      }
      // 已装齐且有安装记录：头部已显示「全部已安装」，底部不再放一个不可点的重复按钮。
    } else {
      mainAction = (
        <Button size="sm" variant="primary" className="h-11 sm:h-8" isDisabled>
          {t("plugins.market_unavailable")}
        </Button>
      );
    }

    return (
      <div
        key={item.id}
        data-testid={`plugin-bundle-item-${item.id}`}
        onClick={() => toggleBundle(item.id)}
        className="overflow-hidden rounded-lg border border-border/60 bg-card"
      >
        {/* 包头、成员与外面的单插件行共用同一行样式：名称后紧跟徽章与版本号，单行不换行 */}
        <PluginListRow
          testId={`plugin-bundle-header-${item.id}`}
          rowRole="button"
          rowTabIndex={0}
          rowExpanded={expanded}
          rowControls={
            expanded ? `plugin-bundle-panel-${item.id}` : undefined
          }
          rowOnClick={(event) => {
            event.stopPropagation();
            toggleBundle(item.id);
          }}
          rowOnKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggleBundle(item.id);
            }
          }}
          className="cursor-pointer py-3 hover:bg-default/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50"
          icon={<BundleMemberStack resolutions={resolutions} />}
          name={item.error ? t("plugins.bundle_load_failed") : item.name}
          kindBadge={
            showBundleKindBadge && !item.error ? <PluginBundleChip /> : undefined
          }
          tier={!item.error ? item.tier : undefined}
          reviewed={item.reviewed}
          metaExtra={
            !item.error ? (
              <span data-slot="bundle-members-count">
                {t("plugins.bundle_members_count", {
                  count: resolutions.length,
                })}
              </span>
            ) : undefined
          }
          description={
            item.error ? (
              <span className="block break-all text-xs leading-relaxed text-destructive">
                {item.error}
              </span>
            ) : item.description ? (
              <span className="text-xs leading-relaxed text-muted-foreground">
                {item.description}
              </span>
            ) : undefined
          }
          action={
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {status}
              {expanded ? (
                <ChevronUp className="size-4 shrink-0" aria-hidden />
              ) : (
                <ChevronDown className="size-4 shrink-0" aria-hidden />
              )}
            </span>
          }
        />

        {expanded && (
          <div
            id={`plugin-bundle-panel-${item.id}`}
            role="region"
            aria-label={item.name}
            className="border-t border-border/50"
            onClick={(event) => event.stopPropagation()}
          >
            {!item.error &&
              (item.author || isSafeHref(item.homepage)) && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 pb-1.5 pt-2.5 text-xs text-muted-foreground">
                  {item.author && <span>{item.author}</span>}
                  {item.author && isSafeHref(item.homepage) && (
                    <span aria-hidden className="text-muted-foreground/35">
                      ·
                    </span>
                  )}
                  {isSafeHref(item.homepage) && (
                    <a
                      href={item.homepage}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => event.stopPropagation()}
                      className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      <ExternalLink className="size-3" aria-hidden />
                      {t("plugins.detail_homepage")}
                    </a>
                  )}
                </div>
              )}

            {item.error ? (
              <div className="px-3.5 py-3">
                <div className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-sm text-destructive">
                  <p className="break-all">{item.error}</p>
                  {item.source && (
                    <p className="break-all text-[11px] text-muted-foreground">
                      {item.source}
                    </p>
                  )}
                </div>
              </div>
            ) : resolutions.length === 0 ? (
              <p className="px-3.5 py-3 text-xs text-muted-foreground">
                {t("plugins.bundle_empty_members")}
              </p>
            ) : (
              <ul className="divide-y divide-border/40">
                {resolutions.map((res) => {
                  const name = res.plugin?.name || res.id;
                  const memberKey = bundleMemberKey(res);
                  const memberInstalling =
                    busyHere && bundleBusy[item.id]?.memberId === memberKey;
                  const memberProgress = installProgress[memberKey];
                  const error = errors[memberKey];
                  const clickable = Boolean(res.plugin);
                  const reasonDesc = (() => {
                    switch (res.unavailable) {
                      case "sourceFailed":
                        return (
                          res.member.error ||
                          t("plugins.bundle_member_source_failed")
                        );
                      case "missing":
                        return t("plugins.bundle_member_missing_desc");
                      case "incompatible":
                        return t("plugins.bundle_member_incompatible_desc");
                      case "notInstallable":
                        return t("plugins.bundle_member_not_installable_desc");
                      case "minVersion":
                        return t("plugins.bundle_member_min_version", {
                          version: res.member.minVersion ?? "",
                        });
                      default:
                        return res.plugin?.description || res.id;
                    }
                  })();
                  const reasonLabel =
                    res.unavailable === "sourceFailed" ||
                    res.unavailable === "missing"
                      ? "plugins.bundle_member_unavailable"
                      : "plugins.market_unavailable";
                  // 成员行直接复用市场插件行（PluginListRow 的 compact 版）：
                  // 结构、规格、描述、操作与外面单插件一致，只把图标盒 / 字号 / 留白收小一号
                  const versionText = res.plugin?.version
                    ? `v${res.plugin.version}`
                    : res.installedVersion
                      ? `v${res.installedVersion}`
                      : null;
                  const memberInstalledNote =
                    res.installed && res.installedVersion
                      ? res.needsUpdate && res.plugin?.version
                        ? t("plugins.market_installed_version_update", {
                            from: res.installedVersion,
                            to: res.plugin.version,
                          })
                        : t("plugins.market_installed_version", {
                            version: res.installedVersion,
                          })
                      : null;
                  return (
                    <li key={bundleMemberKey(res)} className="list-none">
                      <PluginListRow
                        testId={`bundle-member-${res.id}`}
                        compact
                        dimmed={Boolean(res.unavailable)}
                        contentAsButton={clickable}
                        onOpen={() => {
                          if (res.plugin) openDetail(res.plugin, res.source);
                        }}
                        className="transition-colors hover:bg-default/30"
                        icon={
                          <span
                            data-slot="plugin-row-icon"
                            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-primary/10 text-primary"
                          >
                            <PluginLogo
                              icon={marketEntryIcon(
                                res.plugin,
                                undefined,
                                res.source,
                              )}
                              className="size-3.5 object-contain"
                            />
                          </span>
                        }
                        name={name}
                        tier={res.plugin?.tier}
                        reviewed={res.plugin?.reviewed}
                        versionLabel={versionText}
                        specs={
                          res.plugin
                            ? {
                                size: res.plugin.size,
                                sdkVersion: res.plugin.sdkVersion,
                                minHostVersion: res.plugin.minHostVersion,
                                compatibility: res.plugin.compatibility,
                              }
                            : null
                        }
                        installedNote={memberInstalledNote}
                        description={reasonDesc}
                        descriptionTitle={reasonDesc}
                        error={
                          error
                            ? t("plugins.install_failed", { reason: error })
                            : null
                        }
                        action={
                          res.unavailable ? (
                            <span className="text-xs text-muted-foreground">
                              {t(reasonLabel)}
                            </span>
                          ) : res.installable ? (
                            <InstallActionButton
                              variant={
                                res.needsUpdate ? "secondary" : "primary"
                              }
                              className="h-11 px-3 sm:h-8"
                              installing={memberInstalling}
                              installingLabel={installProgressLabel(
                                t,
                                memberProgress,
                                res.needsUpdate
                                  ? "plugins.market_updating"
                                  : "plugins.market_installing",
                              )}
                              progress={installProgressFraction(memberProgress)}
                              disabled={actionsDisabled}
                              label={
                                res.needsUpdate
                                  ? t("plugins.market_update")
                                  : t("plugins.market_install")
                              }
                              onPress={() =>
                                requestBundleInstall(item, [res], false)
                              }
                            />
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Check className="size-3.5" aria-hidden />
                              {t("plugins.market_installed")}
                            </span>
                          )
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            )}

            {errors.__bundle__ && (
              <p className="break-all px-3.5 pt-2 text-xs text-destructive">
                {errors.__bundle__}
              </p>
            )}

            <div className="flex flex-col gap-2 border-t border-border/50 bg-default/30 px-3.5 py-2 sm:flex-row sm:items-center sm:justify-between">
              {hasFooterLeft && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {!item.error &&
                    (!progress.allInstalled || memberErrorCount > 0) && (
                      <span className="mr-1 text-xs tabular-nums whitespace-nowrap text-muted-foreground">
                        {t("plugins.bundle_installed_progress", {
                          done: progress.done,
                          total: progress.total,
                        })}
                        {memberErrorCount > 0 &&
                          ` · ${t("plugins.bundle_failed_count", {
                            count: memberErrorCount,
                          })}`}
                      </span>
                    )}
                  {hasRecord && !item.error && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-11 gap-1.5 px-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:h-8"
                      isDisabled={actionsDisabled || removingSource}
                      onPress={() => {
                        setUninstallBundleMode("keep");
                        setPendingBundleUninstall({
                          item,
                          installedMembers: installedMembersForUninstall,
                        });
                      }}
                    >
                      <Trash2 className="size-3.5 text-destructive" aria-hidden />
                      {t("plugins.bundle_uninstall")}
                    </Button>
                  )}
                  {canRemoveSource && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-11 gap-1.5 px-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:h-8"
                      isDisabled={actionsDisabled || removingSource}
                      onPress={() => setPendingRemoveSource(item)}
                    >
                      <Unlink className="size-3.5" aria-hidden />
                      {t("plugins.bundle_remove_source")}
                    </Button>
                  )}
                </div>
              )}
              {!item.error && mainAction && (
                <div className="flex justify-end">{mainAction}</div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const hasUninstallMembers =
    (pendingBundleUninstall?.installedMembers.length ?? 0) > 0;

  const toolbarBusy = rescanning || uploading || importing;

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-2xl border border-border/60 bg-card/30 shadow-nf-sm">
        {/* 卡头：左页签 + 同一行的操作区（筛选/搜索/导入下拉）；宽度不足时自动换行 */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/50 px-4 py-3">
          <div className="shrink-0">
            <Tabs.Root
              selectedKey={tab}
              onSelectionChange={(key) => setTab(key as PluginTabKey)}
            >
              <Tabs.List className="whitespace-nowrap">
                <Tabs.Tab id="installed">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Package className="size-4" />
                    {t("plugins.tab_installed")}
                    {plugins && (
                      <span className="rounded-full bg-default/50 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                        {installedCount}
                      </span>
                    )}
                  </span>
                </Tabs.Tab>
                <Tabs.Tab id="discover">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Compass className="size-4" />
                    {t("plugins.tab_discover")}
                  </span>
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.Root>
          </div>

          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
            {/* 本地导入文件：.zip 是插件包（走未签名确认上传），.json 是插件包清单（直接持久化）。 */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.json,application/zip,application/json"
              className="hidden"
              data-testid="plugin-import-file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // 清空 value：同一个文件重选一次也要能触发 onChange
                event.target.value = "";
                if (!file) return;
                if (isJsonPluginBundleFile(file)) {
                  void importLocalBundleFile(file);
                } else {
                  requestUpload(file);
                }
              }}
            />
            {tab === "discover" && (
              <>
                <Dropdown>
                  <Dropdown.Trigger
                    aria-label={t("plugins.market_filter")}
                    data-testid="plugin-market-filter"
                    className={cn(
                      PLUGIN_TOOLBAR_CONTROL_CLASS,
                      "inline-flex items-center gap-1.5 px-2",
                    )}
                  >
                    <Filter
                      className={cn(
                        "size-3.5 shrink-0",
                        marketFilter !== "all" && "fill-current",
                      )}
                      aria-hidden
                    />
                    <span>
                      {t(
                        MARKET_FILTER_OPTIONS.find(
                          (option) => option.value === marketFilter,
                        )?.labelKey ?? "plugins.market_hide_installed",
                      )}
                    </span>
                    <ChevronDown
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </Dropdown.Trigger>
                  <Dropdown.Popover placement="bottom end" className="min-w-[10rem]">
                    <Dropdown.Menu
                      aria-label={t("plugins.market_filter")}
                      onAction={(key) => {
                        if (typeof key === "string") {
                          setMarketFilter(key as MarketFilter);
                        }
                      }}
                    >
                      {MARKET_FILTER_OPTIONS.map((option) => (
                        <Dropdown.Item
                          key={option.value}
                          id={option.value}
                          textValue={t(option.labelKey)}
                          data-testid={`plugin-market-filter-${option.value}`}
                        >
                          <option.icon
                            className="size-4 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <Label>{t(option.labelKey)}</Label>
                          {marketFilter === option.value && (
                            <Check
                              className="ms-auto size-4 text-primary"
                              aria-hidden
                            />
                          )}
                        </Dropdown.Item>
                      ))}
                    </Dropdown.Menu>
                  </Dropdown.Popover>
                </Dropdown>
                {marketSearchOpen && (
                  <div className="relative min-w-[7rem] max-w-60 flex-1">
                    <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="search"
                      autoFocus
                      value={marketQuery}
                      placeholder={t("plugins.market_search_placeholder")}
                      aria-label={t("plugins.market_search")}
                      onChange={(event) => setMarketQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void runMarketSearch();
                        if (event.key === "Escape") closeMarketSearch();
                      }}
                      className="h-8 w-full rounded-md border border-border bg-background pl-7 pr-2 text-xs text-foreground outline-none transition-colors focus:border-primary"
                    />
                  </div>
                )}
                <Tooltip>
                  <TooltipTrigger>
                    <button
                      type="button"
                      aria-label={
                        marketSearchOpen
                          ? t("plugins.market_search_close")
                          : t("plugins.market_search")
                      }
                      aria-expanded={marketSearchOpen}
                      data-testid="plugin-market-search-submit"
                      onClick={() => {
                        if (marketSearchOpen) {
                          closeMarketSearch();
                          return;
                        }
                        setMarketSearchOpen(true);
                      }}
                      className={cn(
                        PLUGIN_TOOLBAR_ICON_CLASS,
                        marketSearchOpen && "bg-default/60",
                      )}
                    >
                      <Search className="size-3.5" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {marketSearchOpen
                      ? t("plugins.market_search_close")
                      : t("plugins.market_search")}
                  </TooltipContent>
                </Tooltip>
              </>
            )}
            <Dropdown>
              <Dropdown.Trigger
                aria-label={
                  tab === "installed"
                    ? t("plugins.installed_actions")
                    : t("plugins.bundle_import")
                }
                data-testid={
                  tab === "installed"
                    ? "plugin-installed-actions"
                    : "plugin-import-menu"
                }
                aria-disabled={toolbarBusy}
                className={cn(
                  PLUGIN_TOOLBAR_ICON_CLASS,
                  toolbarBusy && "pointer-events-none opacity-60",
                )}
              >
                {toolbarBusy ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden />
                ) : tab === "installed" ? (
                  <MoreHorizontal className="size-3.5 shrink-0" aria-hidden />
                ) : (
                  <Upload className="size-3.5 shrink-0" aria-hidden />
                )}
              </Dropdown.Trigger>
              <Dropdown.Popover placement="bottom end" className="min-w-[11rem]">
                <Dropdown.Menu
                  aria-label={
                    tab === "installed"
                      ? t("plugins.installed_actions")
                      : t("plugins.bundle_import")
                  }
                  onAction={(key) => {
                    if (toolbarBusy) return;
                    if (key === "rescan") {
                      void rescan();
                    } else if (key === "link") {
                      setImportError(null);
                      setImportOpen(true);
                    } else if (key === "local") {
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  {tab === "installed" && (
                    <Dropdown.Item
                      id="rescan"
                      textValue={t("plugins.rescan")}
                      data-testid="plugin-installed-rescan"
                    >
                      <RefreshCw
                        className={cn(
                          "size-4 shrink-0",
                          rescanning && "animate-spin",
                        )}
                        aria-hidden
                      />
                      <Label>
                        {rescanning ? t("plugins.rescanning") : t("plugins.rescan")}
                      </Label>
                    </Dropdown.Item>
                  )}
                  <Dropdown.Item
                    id="link"
                    textValue={t("plugins.import_link")}
                    data-testid="plugin-import-link"
                  >
                    <Link2 className="size-4 shrink-0" aria-hidden />
                    <Label>{t("plugins.import_link")}</Label>
                  </Dropdown.Item>
                  <Dropdown.Item
                    id="local"
                    textValue={t("plugins.import_local")}
                    data-testid="plugin-import-local"
                  >
                    <FileJson className="size-4 shrink-0" aria-hidden />
                    <Label>{t("plugins.import_local")}</Label>
                  </Dropdown.Item>
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          </div>
        </div>

        <div className="px-3 py-2">
          {tab === "installed" ? (
            <>
              <AppCommandsBlock />

              {listError && pendingUninstall === null && (
                <p role="alert" className="px-1.5 pb-1 pt-2 text-xs text-destructive">
                  {listError}
                </p>
              )}

              {/* 已安装页只被本机插件清单阻塞：市场清单（只用来展示插件包区）还没回来时，
                  有本机插件就先渲染，别让整个列表停在「加载中」；只有本机插件也为空、
                  市场也还没回来时才等市场，避免把「还有已安装包可显示」误判成空态。 */}
              {plugins === null || (plugins.length === 0 && market === null) ? (
                <p className="px-1.5 py-4 text-xs text-muted-foreground">
                  {t("common.loading")}
                </p>
              ) : plugins.length === 0 && installedBundles.length === 0 ? (
                <div className="flex flex-col items-start gap-3 px-1.5 py-6">
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {t("plugins.installed_empty_title")}
                    </p>
                    <p className="mt-1 max-w-prose text-xs leading-relaxed text-muted-foreground">
                      {t("plugins.installed_empty_desc")}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onPress={() => setTab("discover")}
                  >
                    {t("plugins.installed_empty_action")}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3 py-1.5">
                  {installedBundles.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="flex items-center gap-1.5 px-1.5 text-xs font-medium text-muted-foreground">
                        {t("plugins.bundle_installed_section")}
                        <span className="rounded-full bg-default/50 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                          {installedBundles.length}
                        </span>
                      </h3>
                      <div className="space-y-3">
                        {installedBundles.map((item) => renderBundleCard(item))}
                      </div>
                    </section>
                  )}
                  {plugins.length > 0 && (
                    <section className="space-y-2">
                      {installedBundles.length > 0 && (
                        <h3 className="flex items-center gap-1.5 px-1.5 text-xs font-medium text-muted-foreground">
                          {t("plugins.bundle_plugins_section")}
                          <span className="rounded-full bg-default/50 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                            {plugins.length}
                          </span>
                        </h3>
                      )}
                      <div className="space-y-3">
                  {plugins.map((plugin) => {
                    // 卡片标题走插件字典（manifest 的可选 title：`{"$t":"key"}` 或字符串），缺省回落 name。
                    // 停用插件后 /api/plugins/areas 不再带该插件的字典：此时按字典里是否真的存在该 key 判定
                    // 未命中并回落 plugin.name，不能把原始 key（如 "title"）当标题，也不能误伤译文恰好等于 key 的插件。
                    const cardLang = pluginLang(i18n?.language);
                    const resolvedTitle = resolveText(plugin.title, {
                      dictionaries,
                      plugin: plugin.id,
                      lang: cardLang,
                    });
                    const titleHit =
                      !isTextRef(plugin.title) ||
                      (() => {
                        const hit = dictionaries[plugin.id]?.[cardLang]?.[plugin.title.$t];
                        return typeof hit === "string" && hit !== "";
                      })();
                    const cardTitle = (titleHit ? resolvedTitle : "") || plugin.name;
                    const collapsed = !expandedPlugins[plugin.id];
                    const panelId = `plugin-panel-${plugin.id}`;
                    return (
                      <section
                        key={plugin.id}
                        data-testid={`plugin-item-${plugin.id}`}
                        data-plugin-collapsed={collapsed ? "true" : "false"}
                        className="overflow-hidden rounded-lg border border-border/60"
                      >
                        {/* 分组卡头：图标盒 + 紧邻其右的折叠箭头 + 名称/来源/版本/规格；开关与卸载独立在右侧 */}
                        <div className="flex flex-col transition-colors hover:bg-secondary/40 md:flex-row md:items-center md:gap-2 md:pr-4">
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            aria-controls={panelId}
                            data-testid={`plugin-group-toggle-${plugin.id}`}
                            onClick={() => togglePluginCollapsed(plugin.id)}
                            className="flex w-full min-w-0 items-center justify-between gap-2 px-3.5 pb-2 pt-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 md:flex-1 md:px-4 md:py-3"
                          >
                            <span className="flex min-w-0 flex-1 items-center gap-2">
                              <span
                                data-slot="plugin-group-icon"
                                className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-border/60 bg-secondary/50 text-muted-foreground"
                              >
                                <PluginLogo
                                  icon={plugin.icon}
                                  className="size-4 object-contain"
                                />
                              </span>
                              <ChevronDown
                                data-slot="plugin-group-chevron"
                                className={cn(
                                  "size-4 shrink-0 text-muted-foreground transition-transform",
                                  collapsed && "-rotate-90",
                                )}
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">
                                    {cardTitle}
                                  </span>
                                  <PluginTierBadges tier={plugin.tier} reviewed={plugin.reviewed} />
                                  {plugin.version && (
                                    <span className="shrink-0 rounded-full bg-secondary/70 px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums leading-4 text-muted-foreground">
                                      v{plugin.version}
                                    </span>
                                  )}
                                </span>
                                <PluginSpecs
                                  size={plugin.size}
                                  builtin={plugin.builtin}
                                  sdkVersion={plugin.sdkVersion}
                                  minHostVersion={plugin.minHostVersion}
                                  compatibility={plugin.compatibility}
                                  className="mt-1"
                                />
                                {(() => {
                                  const missing = unresolvedRequiredDependencies(plugin.dependencies);
                                  if (missing.length === 0) return null;
                                  return (
                                    <span
                                      data-testid={`plugin-missing-deps-${plugin.id}`}
                                      className="mt-0.5 block text-[11px] leading-4 text-destructive"
                                    >
                                      {missingDependenciesSummary(missing, t)}
                                    </span>
                                  );
                                })()}
                              </span>
                            </span>
                          </button>

                          {/* 开关常驻；诊断与卸载收进行尾「⋯」菜单（内置插件保留诊断但没有卸载）。
                              窄屏时操作区另起一行右对齐，避免把标题和规格挤成竖排 */}
                          <div className="flex shrink-0 items-center justify-end gap-1 px-3.5 pb-2.5 md:px-0 md:pb-0">
                            <HeroSwitch
                              aria-label={plugin.name}
                              isSelected={plugin.enabled}
                              isDisabled={busyId === plugin.id}
                              onChange={(checked: boolean) =>
                                void toggle(plugin, checked)
                              }
                            >
                              {plugin.enabled
                                ? t("plugins.enabled")
                                : t("plugins.disabled")}
                            </HeroSwitch>

                            <PluginRowMenu
                              label={t("automation.more_actions")}
                              testId={`plugin-menu-button-${plugin.id}`}
                              onDiagnostics={() => setDiagnosticsPlugin(plugin)}
                              onUninstall={
                                plugin.transport === "http"
                                  ? () => {
                                      setListError(null);
                                      setPendingUninstall(plugin);
                                    }
                                  : undefined
                              }
                            />
                          </div>
                        </div>

                        {/* 折叠只隐藏、不卸载：保留插件设置草稿、授权勾选与全局未保存提示注册。 */}
                        <div id={panelId} hidden={collapsed} data-slot="plugin-group-body">
                            {(plugin.description || plugin.lastError) && (
                              <div className="space-y-1 border-t border-border/50 px-3.5 py-3 md:px-4">
                                {plugin.description && (
                                  <p className="text-xs leading-relaxed text-muted-foreground">
                                    {plugin.description}
                                  </p>
                                )}
                                {/* 崩溃 / 起不来：宿主把原因写在 lastError 里，用户得一眼看见为什么点了没反应 */}
                                {plugin.lastError && (
                                  <p className="text-xs text-destructive">
                                    {plugin.lastError}
                                  </p>
                                )}
                              </div>
                            )}

{/* 依赖区块：无依赖声明整块不出现（零占位）；有则列出每个依赖的解析状态 */}
                            {plugin.dependencies && plugin.dependencies.length > 0 && (
                              <div
                                data-testid={`plugin-deps-${plugin.id}`}
                                className="space-y-1.5 border-t border-border/50 px-3.5 py-3 md:px-4"
                              >
                                <h4 className="flex items-center gap-1.5 px-1.5 text-xs font-medium text-muted-foreground">
                                  {t("plugins.dep_title")}
                                  <span className="rounded-full bg-default/50 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                                    {plugin.dependencies.length}
                                  </span>
                                </h4>
                                <PluginDependenciesList dependencies={plugin.dependencies} />
                              </div>
                            )}

{/* 授权开关（K0 · F3）：声明 ≠ 授权，逐条开/关；没声明任何能力就整块不出现 */}
                            {/* key=plugin.id:epoch：换插件时整块重挂；权限确认允许后 epoch+1 重挂，摘要立刻变全开 */}
                            <PluginGrantsPanel key={`${plugin.id}:${grantsEpoch}`} pluginId={plugin.id} />

                            {/* 远程访问区块：停用插件也渲染，以便看到 disabled / unauthorized 状态；
                                启停、授权、schema 表单仍由卡片既有区块负责，这里不重复 */}
                            {plugin.permissions?.includes(REMOTE_ACCESS_PERMISSION) && (
                              <PluginRemoteAccessSection plugin={plugin} />
                            )}

                            {/* 选项：启用且有设置段时直接接在分组内；段自身的标题/说明就是这组选项的标签 */}
                            {plugin.enabled && (
                              <PluginSettingsPanel plugin={plugin} />
                            )}
                            <PluginTasksPanel pluginId={plugin.id} />
                            {/* 同步源区块收进插件分组内部：停用插件也按 permissions 渲染并给原因引导 */}
                            {plugin.permissions?.includes(SYNC_SOURCE_KIND) && (
                              <SyncSourcePluginSection plugin={plugin} />
                            )}
                        </div>
                      </section>
                    );
                  })}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <MirrorSettingsBar />
              {marketError && (
                <p role="alert" className="px-1.5 pb-1 pt-2 text-xs text-destructive">
                  {marketError}
                </p>
              )}
              {market === null ? (
                <p className="px-1.5 py-4 text-xs text-muted-foreground">
                  {t("common.loading")}
                </p>
              ) : (
                (() => {
                  const rows = market.filter((item) => {
                    if (marketFilter === "all") return true;
                    if (marketFilter === "bundle") return item.kind === "bundle";
                    if (
                      marketFilter === "official" ||
                      marketFilter === "community"
                    ) {
                      return (
                        item.kind !== "bundle" && item.tier === marketFilter
                      );
                    }
                    // 默认「忽略已安装」：插件包始终留在发现列表，只隐藏已装且最新的单插件；
                    // 搜索时用户主动找名字，已装的也要能搜到，可更新项也保留。
                    if (item.kind === "bundle") return true;
                    if (discovering || item.updateAvailable) return true;
                    const isInstalled = installed.has(item.id) || item.installed;
                    return !isInstalled;
                  });
                  if (rows.length === 0) {
                    return (
                      <p className="px-1.5 py-4 text-xs text-muted-foreground">
                        {discovering
                          ? t("plugins.market_empty_search")
                          : t("plugins.market_empty")}
                      </p>
                    );
                  }
                  return (
                    <div className="space-y-3 py-1.5">
                      {rows.map((item) => {
                        if (item.kind === "bundle") {
                          return renderBundleCard(item);
                        }
                        // 本机清单优先：卸载 / 启停后立刻正确，不等市场那份缓存
                        const local = installed.get(item.id);
                        const isInstalled = local !== undefined || item.installed;
                        const localVersion = local?.version ?? item.installedVersion;
                        // 本机已装条目优先用本机图标；未安装/缺本机图标时回落到市场代理图标，
                        // 再退回旧的 icon 名；加载失败由 PluginLogo 统一回退 Puzzle。
                        const icon = marketEntryIcon(item, local?.icon);
                        const incompatIssues = item.compatibility?.compatible === false
                          ? item.compatibility.issues
                          : undefined;
                        const blocked = item.compatibility?.compatible === false;
                        const installProgressState = installProgress[item.id];
                        const installedNote =
                          isInstalled && localVersion
                            ? item.updateAvailable && item.version
                              ? t(
                                  "plugins.market_installed_version_update",
                                  { from: localVersion, to: item.version },
                                )
                              : t("plugins.market_installed_version", {
                                  version: localVersion,
                                })
                            : null;
                        return (
                          <PluginListRow
                            key={item.id}
                            testId={`plugin-market-item-${item.id}`}
                            rowRole="button"
                            rowTabIndex={0}
                            rowOnClick={() => openDetail(item)}
                            rowOnKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                openDetail(item);
                              }
                            }}
                            className="cursor-pointer rounded-lg border border-border/60 transition-colors hover:bg-default/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                            icon={
                              <span
                                data-slot="plugin-row-icon"
                                className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
                              >
                                <PluginLogo
                                  icon={icon}
                                  className="size-4 object-contain"
                                />
                              </span>
                            }
                            name={item.name}
                            tier={item.tier}
                            reviewed={item.reviewed}
                            versionLabel={item.version ? `v${item.version}` : null}
                            specs={{
                              size: item.size,
                              sdkVersion: item.sdkVersion,
                              minHostVersion: item.minHostVersion,
                              compatibility: item.compatibility,
                            }}
                            installedNote={installedNote}
                            description={item.description || undefined}
                            action={
                              Object.keys(item.platforms).length === 0 ? (
                                <Button size="sm" variant="ghost" isDisabled>
                                  {t("plugins.market_unavailable")}
                                </Button>
                              ) : isInstalled && !item.updateAvailable ? (
                                <Button size="sm" variant="ghost" isDisabled>
                                  {t("plugins.market_installed")}
                                </Button>
                              ) : blocked ? (
                                <CompatBlockedInstallButton
                                  itemId={item.id}
                                  label={
                                    item.updateAvailable
                                      ? t("plugins.market_update")
                                      : t("plugins.market_install")
                                  }
                                  issues={incompatIssues}
                                />
                              ) : (
                                <InstallActionButton
                                  variant={
                                    item.updateAvailable
                                      ? "secondary"
                                      : "primary"
                                  }
                                  testId={`plugin-market-action-${item.id}`}
                                  installing={installingIds.has(item.id)}
                                  installingLabel={installProgressLabel(
                                    t,
                                    installProgressState,
                                    item.updateAvailable
                                      ? "plugins.market_updating"
                                      : "plugins.market_installing",
                                  )}
                                  progress={installProgressFraction(
                                    installProgressState,
                                  )}
                                  label={
                                    item.updateAvailable
                                      ? t("plugins.market_update")
                                      : t("plugins.market_install")
                                  }
                                  onPress={() => setPendingInstall(item)}
                                />
                              )
                            }
                          />
                        );
                      })}
                    </div>
                  );
                })()
              )}
            </>
          )}
        </div>
      </section>

      {/* 卸载确认（照 MCPServersSection / DataControl 那处 AlertDialog 用法） */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingUninstall !== null}
          onOpenChange={(open) => {
            if (!open) setPendingUninstall(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-lg">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.uninstall_confirm_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="text-sm text-muted-foreground">
                  {t("plugins.uninstall_confirm_body", {
                    name: pendingUninstall?.name ?? "",
                  })}
                </div>
                {listError && (
                  <div className="mt-2 break-all rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {listError}
                  </div>
                )}
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setPendingUninstall(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={
                    pendingUninstall !== null &&
                    busyId === pendingUninstall.id
                  }
                  onPress={() => void confirmUninstall()}
                >
                  {t("plugins.uninstall_confirm")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>

      {/* 本地上传未签名确认：选完包先弹这里，点头才带 acknowledgeUnsigned 上传。 */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingUpload !== null}
          onOpenChange={(open) => {
            if (!open) setPendingUpload(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-lg">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.upload_unsigned_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="text-sm text-muted-foreground">
                  {t("plugins.upload_unsigned_body", {
                    name: pendingUpload?.name ?? "",
                  })}
                </div>
                {listError && (
                  <div className="mt-2 break-all rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {listError}
                  </div>
                )}
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setPendingUpload(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={uploading}
                  onPress={() => void confirmUpload()}
                >
                  {t("plugins.upload_unsigned_confirm")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>

      {/* 安装确认：安装前亮出插件要申请的权限、要代抓的主机（最终以插件包 manifest 为准）。 */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingInstall !== null}
          onOpenChange={(open) => {
            if (!open) setPendingInstall(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-lg">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.install_confirm_title", {
                    name: pendingInstall?.name ?? "",
                  })}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="space-y-3 text-sm text-muted-foreground">
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-foreground">
                      {t("plugins.install_permissions")}
                    </div>
                    {pendingInstall && pendingInstall.permissions && pendingInstall.permissions.length > 0 ? (
                      <ul className="space-y-1">
                        {pendingInstall.permissions.map((perm) => (
                          <li
                            key={perm}
                            className="flex items-baseline justify-between gap-2"
                          >
                            <span className="text-foreground">
                              {describePermission(perm)}
                            </span>
                            <code className="text-[11px] text-muted-foreground">
                              {perm}
                            </code>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-xs">{t("plugins.install_none")}</span>
                    )}
                  </div>
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-foreground">
                      {t("plugins.install_hosts")}
                    </div>
                    {pendingInstall && pendingInstall.hosts && pendingInstall.hosts.length > 0 ? (
                      <ul className="space-y-1">
                        {pendingInstall.hosts.map((host) => (
                          <li
                            key={host}
                            className="flex items-baseline justify-between gap-2"
                          >
                            <span className="text-foreground">
                              {host === "*" ? t("plugin_grants.wildcard_host") : host}
                            </span>
                            {host === "*" && (
                              <code className="text-[11px] text-muted-foreground">
                                {host}
                              </code>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-xs">{t("plugins.install_none")}</span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground/70">
                    {t("plugins.install_manifest_hint")}
                  </p>
                </div>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setPendingInstall(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={
                    pendingInstall
                      ? installingIds.has(pendingInstall.id)
                      : false
                  }
                  onPress={() => {
                    const item = pendingInstall;
                    setPendingInstall(null);
                    if (item) void installFromMarketItem(item);
                  }}
                >
                  {t("actions.confirm")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>

      <PluginConsentDialog
        pending={pendingConsent}
        busy={busyId !== null}
        onConfirm={() => void confirmConsent()}
        onClose={() => setPendingConsent(null)}
      />
      <PluginDiagnosticsDialog
        plugin={diagnosticsPlugin}
        onClose={() => setDiagnosticsPlugin(null)}
      />
      {/* 插件详情：装之前先看 README。清单只给 readmeUrl，点开时按需拉取 */}
      <Modal>
        <Button className="hidden" aria-hidden />
        <Modal.Backdrop
          isOpen={detailItem !== null}
          onOpenChange={(open) => {
            if (!open) {
              setDetailItem(null);
              setDetailSource(undefined);
            }
          }}
        >
          <Modal.Container>
            <Modal.Dialog className="max-w-2xl">
              <Modal.Header>
                <div className="flex items-start gap-2.5">
                  <span
                    data-testid="plugin-detail-icon"
                    className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
                  >
                    <PluginLogo
                      icon={marketEntryIcon(
                        detailItem,
                        plugins?.find((p) => p.id === detailItem?.id)?.icon,
                        detailSource,
                      )}
                      className="size-4 object-contain"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Modal.Heading>{detailItem?.name}</Modal.Heading>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {detailItem?.version && (
                        <span className="tabular-nums">v{detailItem.version}</span>
                      )}
                      <PluginTierBadges tier={detailItem?.tier} reviewed={detailItem?.reviewed} />
                      {detailItem?.author && <span>{detailItem.author}</span>}
                      {isSafeHref(detailItem?.homepage) && (
                        <a
                          href={detailItem.homepage}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          <ExternalLink className="size-3" aria-hidden />
                          {t("plugins.detail_homepage")}
                        </a>
                      )}
                    </div>
                    {detailItem && (
                      <PluginSpecs
                        size={detailItem.size}
                        sdkVersion={detailItem.sdkVersion}
                        minHostVersion={detailItem.minHostVersion}
                        compatibility={detailItem.compatibility}
                        className="mt-1"
                      />
                    )}
                  </div>
                </div>
              </Modal.Header>
              <Modal.Body>
                <div className="max-h-[52vh] overflow-y-auto rounded-xl border border-border/50 bg-card/40 px-3.5 py-3">
                  {detailLoading ? (
                    <p className="text-sm text-muted-foreground">{t("plugins.detail_loading")}</p>
                  ) : detailFailed && !detailReadme.content ? (
                    <p className="text-sm text-muted-foreground">{t("plugins.detail_read_failed")}</p>
                  ) : (
                    <PluginReadme
                      content={detailReadme.content}
                      markdown={detailReadme.markdown}
                      baseUrl={detailItem?.readmeUrl}
                    />
                  )}
                </div>
              </Modal.Body>
              <Modal.Footer>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => setDetailItem(null)}
                >
                  {t("actions.close")}
                </Button>
              </Modal.Footer>
              <Modal.CloseTrigger />
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
      {/* 导入插件包：输入链接，后端拉取校验并长期记住；成功后直接打开该包的文件夹详情 */}
      <Modal>
        <Button className="hidden" aria-hidden />
        <Modal.Backdrop
          isOpen={importOpen}
          onOpenChange={(open) => {
            if (!open && !importing) {
              setImportOpen(false);
              setImportError(null);
            }
          }}
        >
          <Modal.Container>
            <Modal.Dialog className="max-w-lg">
              <Modal.Header>
                <Modal.Heading>{t("plugins.bundle_import_title")}</Modal.Heading>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {t("plugins.bundle_import_desc")}
                </p>
              </Modal.Header>
              <Modal.Body>
                <input
                  type="url"
                  autoFocus
                  value={importUrl}
                  disabled={importing}
                  placeholder={t("plugins.bundle_import_placeholder")}
                  aria-label={t("plugins.bundle_import_placeholder")}
                  onChange={(event) => setImportUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void submitImportBundle();
                  }}
                  className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary disabled:opacity-60"
                />
                {importError && (
                  <p
                    role="alert"
                    className="mt-2 break-all rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {importError}
                  </p>
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={importing}
                  onPress={() => {
                    setImportOpen(false);
                    setImportError(null);
                  }}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={importing || importUrl.trim() === ""}
                  onPress={() => void submitImportBundle()}
                >
                  {importing
                    ? t("plugins.bundle_importing")
                    : t("plugins.bundle_import_submit")}
                </Button>
              </Modal.Footer>
              <Modal.CloseTrigger />
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
      {/* 插件包安装确认：按插件列出将申请的权限与代抓主机；确认后才开始逐个安装（新装默认停用） */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingBundleInstall !== null}
          onOpenChange={(open) => {
            if (!open) setPendingBundleInstall(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-lg">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.bundle_install_confirm_title", {
                    name: pendingBundleInstall?.bundle.name ?? "",
                    count: pendingBundleInstall?.members.length ?? 0,
                  })}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="space-y-3 text-sm text-muted-foreground">
                  <p className="text-xs leading-relaxed">
                    {t("plugins.bundle_install_confirm_intro")}
                  </p>
                  <div className="max-h-[38vh] overflow-y-auto rounded-xl border border-border/50 bg-card/40">
                    <ul className="divide-y divide-border/40">
                      {(pendingBundleInstall?.members ?? []).map((res) => {
                        const plugin = res.plugin;
                        if (!plugin) return null;
                        const perms = plugin.permissions ?? [];
                        const hosts = plugin.hosts ?? [];
                        const permissionsText = perms
                          .map((perm) => {
                            const desc = describePermission(perm);
                            return desc === perm ? perm : `${desc}（${perm}）`;
                          })
                          .join("、");
                        const hostsText = hosts
                          .map((host) =>
                            host === "*"
                              ? t("plugin_grants.wildcard_host")
                              : host,
                          )
                          .join("、");
                        return (
                          <li
                            key={bundleMemberKey(res)}
                            className="px-3.5 py-2.5"
                          >
                            <div className="text-xs font-medium text-foreground">
                              {plugin.name}
                            </div>
                            {permissionsText && (
                              <div className="mt-1 break-words text-[11px] leading-relaxed">
                                <span className="text-muted-foreground/70">
                                  {t("plugins.install_permissions")}:
                                </span>{" "}
                                <span className="text-muted-foreground">
                                  {permissionsText}
                                </span>
                              </div>
                            )}
                            {hostsText && (
                              <div className="mt-0.5 break-words text-[11px] leading-relaxed">
                                <span className="text-muted-foreground/70">
                                  {t("plugins.install_hosts")}:
                                </span>{" "}
                                <span className="text-muted-foreground">
                                  {hostsText}
                                </span>
                              </div>
                            )}
                            {!permissionsText && !hostsText && (
                              <div className="mt-1 text-[11px] text-muted-foreground/70">
                                {t("plugins.install_none")}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                  <p className="text-[11px] text-muted-foreground/70">
                    {t("plugins.install_manifest_hint")}
                  </p>
                </div>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-11 sm:h-8"
                  onPress={() => setPendingBundleInstall(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  className="h-11 sm:h-8"
                  isDisabled={
                    pendingBundleInstall
                      ? bundleBusy[pendingBundleInstall.bundle.id] !==
                          undefined ||
                        bundleRecordBusyId === pendingBundleInstall.bundle.id
                      : false
                  }
                  onPress={confirmBundleInstall}
                >
                  {t("actions.confirm")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
      {/* 卸载插件包确认：默认仅移除包记录并保留已装插件，可改选同时卸载包内已装成员 */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingBundleUninstall !== null}
          onOpenChange={(open) => {
            if (!open) {
              setPendingBundleUninstall(null);
              setUninstallBundleMode("keep");
            }
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-md">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.bundle_uninstall_title", {
                    name: pendingBundleUninstall?.item.name ?? "",
                  })}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <RadioGroup
                  value={uninstallBundleMode}
                  onChange={(next: string) =>
                    setUninstallBundleMode(next as "keep" | "members")
                  }
                  aria-label={t("plugins.bundle_uninstall_title", {
                    name: pendingBundleUninstall?.item.name ?? "",
                  })}
                  className="flex flex-col gap-0 overflow-hidden rounded-xl border border-border/70 bg-card"
                >
                  <div
                    className={`px-3.5 py-3 transition-colors ${
                      uninstallBundleMode === "keep"
                        ? "bg-default/50"
                        : "hover:bg-default/30"
                    }`}
                  >
                    <Radio value="keep" className="w-full">
                      <Radio.Content className="w-full items-start gap-3">
                        <Radio.Control className="mt-0.5 border border-muted-foreground">
                          <Radio.Indicator />
                        </Radio.Control>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm leading-5 font-medium text-foreground">
                            {t("plugins.bundle_uninstall_keep")}
                          </div>
                          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {t("plugins.bundle_uninstall_keep_desc")}
                          </div>
                        </div>
                      </Radio.Content>
                    </Radio>
                  </div>
                  {hasUninstallMembers && (
                    <div
                      className={`border-t border-border/50 px-3.5 py-3 transition-colors ${
                        uninstallBundleMode === "members"
                          ? "bg-default/50"
                          : "hover:bg-default/30"
                      }`}
                    >
                      <Radio value="members" className="w-full">
                        <Radio.Content className="w-full items-start gap-3">
                          <Radio.Control className="mt-0.5 border border-muted-foreground">
                            <Radio.Indicator />
                          </Radio.Control>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm leading-5 font-medium text-foreground">
                              {t("plugins.bundle_uninstall_members", {
                                count:
                                  pendingBundleUninstall?.installedMembers
                                    .length ?? 0,
                              })}
                            </div>
                            <div className="mt-0.5 flex flex-wrap gap-y-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">
                              {(pendingBundleUninstall?.installedMembers ?? []).map(
                                (m, idx, arr) => (
                                  <span key={m.id} className="whitespace-nowrap">
                                    {m.name}
                                    {idx < arr.length - 1
                                      ? i18n.language?.startsWith("zh")
                                        ? "、"
                                        : ",\u00a0"
                                      : ""}
                                  </span>
                                ),
                              )}
                            </div>
                          </div>
                        </Radio.Content>
                      </Radio>
                    </div>
                  )}
                </RadioGroup>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-11 sm:h-8"
                  onPress={() => {
                    setPendingBundleUninstall(null);
                    setUninstallBundleMode("keep");
                  }}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant={
                    uninstallBundleMode === "members" && hasUninstallMembers
                      ? "danger"
                      : "primary"
                  }
                  className="h-11 sm:h-8"
                  onPress={() => void confirmUninstallBundle()}
                >
                  {uninstallBundleMode === "members" && hasUninstallMembers
                    ? t("plugins.bundle_uninstall_confirm_members")
                    : t("plugins.bundle_uninstall_confirm_keep")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
      {/* 移除导入来源确认：只断来源链接，不删安装记录与已装插件 */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={pendingRemoveSource !== null}
          onOpenChange={(open) => {
            if (!open) setPendingRemoveSource(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-md">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("plugins.bundle_remove_source_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {t("plugins.bundle_remove_source_desc")}
                </p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-11 sm:h-8"
                  onPress={() => setPendingRemoveSource(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  className="h-11 sm:h-8"
                  isDisabled={removingBundleUrl !== null}
                  onPress={() => void submitRemoveSource()}
                >
                  {t("plugins.bundle_remove_source_confirm")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </div>
  );
}
