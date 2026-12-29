import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { apiUrl } from "@/lib/server-url";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useUISettingKey } from "@/hooks/useUISettings";
import { usePluginCatalogLite } from "@/plugins/usePluginCatalog";
import { PluginLogo } from "@/plugins/plugin-icon";
import { contentTypeMeta } from "@/lib/content-type-meta";
import {
  buildFeedBadgeCatalog,
  coversPlacement,
  FEED_BADGE_KEY_VIEW,
  feedBadgeTooltip,
  resolveFeedBadgeLayers,
  resolveFeedBadgeSettings,
  type FeedBadgeGlobalSettings,
  type FeedBadgeLayer,
  type FeedBadgePlacement,
} from "@/lib/feed-badges";
import { FeedIcon } from "@/components/ui/feed-icon";
import type {
  ContentType,
  Feed,
  FeedIconBadgeOverrides,
  FeedSyncSource,
} from "@/types/api";
import "./feed-icon-badges.css";

type AvatarFeedSlice = Pick<
  Feed,
  "iconPath" | "iconBadgePath" | "syncSource" | "pluginBadges" | "iconBadgeOverrides"
>;

interface FeedIconBadgesProps {
  /** 订阅对象（图标 / 同步源 / 通用插件徽标 / 订阅级覆盖） */
  feed?: AvatarFeedSlice;
  /** 单独传图标路径时覆盖 feed.iconPath（设置页 / 预览用） */
  iconPath?: string;
  /** 完整图片地址（打包进前端的示例图标 `/preview-icons/…`） */
  imageSrc?: string;
  /** 单独传同步源 / 旧图标徽标 / 通用插件徽标（调用点只拿到切片时用） */
  syncSource?: FeedSyncSource;
  iconBadgePath?: string;
  pluginBadges?: string[];
  /** 订阅级覆盖（编辑订阅即时保存时可直接传内存里的草稿） */
  overrides?: FeedIconBadgeOverrides | null;
  /** 视图角标类型（仅在 showViewBadge 时有意义） */
  contentType?: ContentType;
  showViewBadge?: boolean;
  placement?: FeedBadgePlacement;
  /** 头像边长 px（决定几何变量；角标本身固定 10px） */
  size?: number;
  /** 方形圆角（跟随 --ui-icon-radius）还是圆形（社交流） */
  rounded?: "square" | "circle";
  imageClassName?: string;
  placeholderClassName?: string;
  /** 无图 / 图片失败时的占位节点；缺省用 FeedIcon */
  fallback?: ReactNode;
  /** 未读标记被自定义到右下角时，角标排镜像到左下 */
  mirror?: boolean;
  /** 设置页预览用：覆盖全局设置（不读已保存的 UI 设置） */
  globalOverride?: FeedBadgeGlobalSettings;
  /** 角标层级额外类名（例如去掉 ring 或调整层叠） */
  stackClassName?: string;
  /** 头像容器类名 */
  className?: string;
  /** 头像图片额外 style（尺寸由组件控制） */
  style?: CSSProperties;
  /** 单枚徽标（不展开）点击头像时触发（例如条目跳源）；多枚徽标点击用于展开 */
  onAvatarClick?: () => void;
  /** 是否禁用角标（设置页表格可关闭只显示头像） */
  disableBadges?: boolean;
  /** 测试 / 预览用：直接指定可见徽标层，跳过全局设置过滤 */
  rawLayers?: FeedBadgeLayer[];
  /** 单枚徽标 / 无徽标时头像的 title（条目头像跳源提示等） */
  avatarTitle?: string;
}

/** 图片类徽标：加载失败回退到插件主图标 / 占位 */
function BadgeIcon({
  layer,
  onFallback,
}: {
  layer: FeedBadgeLayer;
  onFallback?: () => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [layer.iconUrl]);

  if (layer.source === "view") {
    const meta = contentTypeMeta[layer.contentType ?? "article"];
    const Icon = meta.icon;
    return <Icon className="size-[6.5px]" />;
  }
  if (layer.source === "sync") {
    return (
      <PluginLogo
        icon={layer.pluginIcon}
        className="size-full"
      />
    );
  }
  if (layer.iconUrl && !failed) {
    return (
      <img
        src={apiUrl(layer.iconUrl)}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        onError={() => {
          setFailed(true);
          onFallback?.();
        }}
      />
    );
  }
  if (layer.pluginIcon) {
    return <PluginLogo icon={layer.pluginIcon} className="size-full" />;
  }
  return <span className="sr-only">{t("feeds.sync_source_badge")}</span>;
}

/**
 * 订阅图标 + 右下角徽标摞（v7 定稿）。
 *
 * - 身份（同步源优先，其次旧图标徽标）整枚钉在头像右下角；其余往右紧叠，出头像右缘最多 6px，
 *   再多的徽标自动收紧步进（总宽锁死 16px）。
 * - 悬浮 / 聚焦 / 点击时身份不动，后层向左下汇成一列；订阅栏在下方垫白底小卡片，条目栏不垫。
 * - 全局开关 / 显示范围 / 逐徽标隐藏；订阅级覆盖可改开关、范围和逐徽标可见性。
 */
function FeedIconBadgesView({
  feed,
  iconPath,
  imageSrc,
  syncSource,
  iconBadgePath,
  pluginBadges,
  overrides,
  contentType,
  showViewBadge = false,
  placement = "entry",
  size = 20,
  rounded = "square",
  imageClassName,
  placeholderClassName,
  fallback,
  mirror = false,
  globalOverride,
  stackClassName,
  className,
  style,
  onAvatarClick,
  disableBadges = false,
  rawLayers,
  avatarTitle,
}: FeedIconBadgesProps) {
  const { t } = useTranslation();
  const plugins = usePluginCatalogLite();
  const uid = useId();
  const settingsEnabled = useUISettingKey("feedIconBadges");
  const settingsScope = useUISettingKey("feedIconBadgeScope");
  const settingsHidden = useUISettingKey("feedIconBadgeHidden");
  const unreadStyle = useUISettingKey("unreadStyle");
  const unreadBadge = useUISettingKey("unreadBadge");
  const [iconFailed, setIconFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focusVisible, setFocusVisible] = useState(false);
  const [portalRect, setPortalRect] = useState<{ left: number; top: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLSpanElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const hoverHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressHoverRef = useRef(false);

  useEffect(() => {
    setIconFailed(false);
  }, [iconPath, imageSrc]);

  const resolvedFeed = useMemo<AvatarFeedSlice>(
    () => ({
      iconPath: iconPath ?? feed?.iconPath,
      iconBadgePath: iconBadgePath ?? feed?.iconBadgePath,
      syncSource: syncSource ?? feed?.syncSource,
      pluginBadges: pluginBadges ?? feed?.pluginBadges,
      iconBadgeOverrides: overrides !== undefined ? overrides : feed?.iconBadgeOverrides,
    }),
    [
      feed,
      iconPath,
      iconBadgePath,
      syncSource,
      pluginBadges,
      overrides,
    ],
  );

  const globalSettings: FeedBadgeGlobalSettings = useMemo(
    () =>
      globalOverride ?? {
        enabled: settingsEnabled ?? true,
        scope: settingsScope ?? "sidebar",
        hidden: settingsHidden ?? [],
      },
    [globalOverride, settingsEnabled, settingsScope, settingsHidden],
  );

  const effective = useMemo(
    () =>
      resolveFeedBadgeSettings(
        resolvedFeed.iconBadgeOverrides,
        globalSettings,
      ),
    [resolvedFeed.iconBadgeOverrides, globalSettings],
  );

  const candidates = useMemo(() => {
    if (rawLayers) return rawLayers;
    return resolveFeedBadgeLayers(
      {
        iconBadgePath: resolvedFeed.iconBadgePath,
        syncSource: resolvedFeed.syncSource,
        pluginBadges: resolvedFeed.pluginBadges,
      },
      {
        plugins,
        contentType,
        showView: showViewBadge,
        t,
      },
    );
  }, [
    rawLayers,
    resolvedFeed.iconBadgePath,
    resolvedFeed.syncSource,
    resolvedFeed.pluginBadges,
    plugins,
    contentType,
    showViewBadge,
    t,
  ]);

  const mirrorByUnread =
    mirror ||
    (unreadStyle !== "dim" &&
      unreadBadge?.content !== "dot" &&
      unreadBadge?.placement === "bottom-right");

  const canShowByGlobal =
    !disableBadges &&
    effective.enabled &&
    coversPlacement(effective.scope, placement);

  const visibleLayers = useMemo(() => {
    if (rawLayers) return canShowByGlobal ? rawLayers : [];
    if (!canShowByGlobal) return [];
    return candidates.filter((layer) => effective.isVisible(layer.key));
  }, [rawLayers, canShowByGlobal, candidates, effective]);

  const multi = visibleLayers.length > 1;
  const step =
    visibleLayers.length > 1
      ? Math.min(3, 6 / (visibleLayers.length - 1))
      : 3;

  const expanded = multi && visibleLayers.length > 1 && (open || hovered || focusVisible);

  const clearHoverHide = useCallback(() => {
    if (hoverHideTimer.current !== null) {
      clearTimeout(hoverHideTimer.current);
      hoverHideTimer.current = null;
    }
  }, []);

  const scheduleHoverHide = useCallback(() => {
    if (open) return;
    clearHoverHide();
    hoverHideTimer.current = setTimeout(() => {
      hoverHideTimer.current = null;
      setHovered(false);
    }, 160);
  }, [open, clearHoverHide]);

  useEffect(() => {
    return () => clearHoverHide();
  }, [clearHoverHide]);

  useEffect(() => {
    if (!expanded) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || overlayRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setHovered(false);
      setFocusVisible(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        suppressHoverRef.current = true;
        setOpen(false);
        setHovered(false);
        setFocusVisible(false);
        // focus-visible 也会展开：Esc 收起时把焦点移出头像，否则键盘用户按完 Esc 仍然看到展开态。
        if (rootRef.current?.contains(document.activeElement)) {
          rootRef.current.blur();
        }
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (!expanded) {
      setPortalRect(null);
      return;
    }
    const updateRect = () => {
      const node = rootRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      setPortalRect((prev) =>
        prev && prev.left === rect.left && prev.top === rect.top
          ? prev
          : { left: rect.left, top: rect.top },
      );
    };
    updateRect();
    window.addEventListener("scroll", updateRect, true);
    window.addEventListener("resize", updateRect);
    return () => {
      window.removeEventListener("scroll", updateRect, true);
      window.removeEventListener("resize", updateRect);
    };
  }, [expanded]);

  useEffect(() => {
    if (!multi) {
      setOpen(false);
      setHovered(false);
      setFocusVisible(false);
    }
  }, [multi]);

  const handlePointerEnter = useCallback(() => {
    if (!multi || suppressHoverRef.current) return;
    clearHoverHide();
    setHovered(true);
  }, [multi, clearHoverHide]);

  const handlePointerLeave = useCallback(() => {
    if (!multi) return;
    suppressHoverRef.current = false;
    scheduleHoverHide();
  }, [multi, scheduleHoverHide]);

  const handleFocus = useCallback(
    (event: React.FocusEvent<HTMLSpanElement>) => {
      if (!multi) return;
      let visible = false;
      try {
        visible = event.currentTarget.matches(":focus-visible");
      } catch {
        visible = false;
      }
      if (visible) setFocusVisible(true);
    },
    [multi],
  );

  const handleBlur = useCallback(() => {
    setFocusVisible(false);
  }, []);

  const toggleOpen = useCallback(() => {
    if (open) {
      // 指针仍停在头像/浮层上时，Esc 或再次点击收起后不能被 hover 立刻重新展开
      suppressHoverRef.current = true;
      setHovered(false);
      setFocusVisible(false);
      setOpen(false);
      return;
    }
    suppressHoverRef.current = false;
    setOpen(true);
  }, [open]);

  const handleActivate = useCallback(() => {
    if (multi) {
      toggleOpen();
      return;
    }
    onAvatarClick?.();
  }, [multi, toggleOpen, onAvatarClick]);

  const handleClick = useCallback(
    (event: React.MouseEvent) => {
      if (multi) {
        // 多枚角标：头像区点击优先用于展开 / 钉住，不触发下层行选中 / 跳源
        event.stopPropagation();
        event.preventDefault();
        toggleOpen();
        return;
      }
      if (onAvatarClick) {
        event.stopPropagation();
        event.preventDefault();
        onAvatarClick();
      }
    },
    [multi, toggleOpen, onAvatarClick],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        handleActivate();
      } else if (event.key === "Escape") {
        suppressHoverRef.current = true;
        setOpen(false);
        setHovered(false);
        setFocusVisible(false);
        if (rootRef.current?.contains(document.activeElement)) {
          rootRef.current.blur();
        }
      }
    },
    [handleActivate],
  );

  const resolvedSrc = imageSrc ?? (resolvedFeed.iconPath ? apiUrl(`/icons/${resolvedFeed.iconPath}`) : null);
  const showImage = Boolean(resolvedSrc) && !iconFailed;
  const isCircle = rounded === "circle";
  const label = visibleLayers.length
    ? t("feeds.feed_badge_stack_label", {
        items: visibleLayers
          .map((layer) => feedBadgeTooltip(layer, t))
          .join("、"),
      })
    : undefined;
  const singleBadgeLabel =
    !multi && visibleLayers.length === 1
      ? feedBadgeTooltip(visibleLayers[0]!, t)
      : undefined;
  const badgeDescriptions = visibleLayers
    .map((layer) =>
      [feedBadgeTooltip(layer, t), layer.description?.trim()].filter(Boolean).join("："),
    )
    .join("；");

  const cssVars = {
    "--fb-avsize": `${size}px`,
    "--fb-step": `${step}px`,
    "--fb-maxi": Math.max(0, visibleLayers.length - 1),
    ...style,
  } as CSSProperties;

  const avatarVisual = showImage ? (
    <img
      src={resolvedSrc ?? undefined}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setIconFailed(true)}
      className={cn(
        "krss-fb-avatar-img shrink-0 object-cover",
        isCircle && "rounded-full",
        imageClassName,
      )}
      style={
        isCircle ? undefined : { borderRadius: "var(--ui-icon-radius, 8px)" }
      }
    />
  ) : (
    fallback ?? (
      <FeedIcon
        className={cn(
          "krss-fb-avatar-fallback shrink-0 text-muted-foreground",
          isCircle && "rounded-full",
          placeholderClassName,
        )}
      />
    )
  );

  const portalStyleVars = Object.fromEntries(
    Object.entries(style ?? {}).filter(([key]) => key.startsWith("--")),
  );

  const badgeStack = (isPortal: boolean) => (
    <span
      id={isPortal ? undefined : `${uid}-badges`}
      className={cn(
        "krss-fb-stack",
        isPortal && "krss-fb-portal-stack",
        stackClassName,
      )}
      role={isPortal ? undefined : "group"}
      aria-label={isPortal ? undefined : label}
    >
      {visibleLayers.map((layer, index) => {
        const tooltip = feedBadgeTooltip(layer, t);
        const isImageLayer =
          (layer.source === "icon" || layer.source === "plugin") &&
          Boolean(layer.iconUrl);
        return (
          <Tooltip key={layer.key}>
            <TooltipTrigger asChild>
              <span
                data-badge-key={layer.key}
                data-badge-source={layer.source}
                aria-label={tooltip}
                className={cn(
                  "krss-fb-chip",
                  layer.source === "sync" && "krss-fb-chip--sync",
                  layer.source === "view" && "krss-fb-chip--view",
                  isImageLayer && "krss-fb-chip--img",
                )}
                style={{ "--fb-i": index } as CSSProperties}
              >
                <BadgeIcon layer={layer} />
              </span>
            </TooltipTrigger>
            <TooltipContent
              side="right"
              sideOffset={6}
              className="z-[100003] max-w-64 rounded-xl px-3 py-2 text-left"
            >
              <div className="font-medium leading-snug">{tooltip}</div>
              {layer.description && (
                <div className="mt-0.5 text-[11px] font-normal leading-snug text-muted-foreground">
                  {layer.description}
                </div>
              )}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </span>
  );

  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <span
        ref={rootRef}
        data-slot="feed-icon-badges"
        data-placement={placement}
        data-open={open ? "true" : undefined}
        data-portal-active={expanded ? "true" : undefined}
        data-badge-count={visibleLayers.length}
        className={cn(
          "krss-fb-avatar",
          placement === "sidebar" && "krss-fb-avatar--sidebar",
          multi && "krss-fb-avatar--multi",
          mirrorByUnread && "krss-fb-avatar--mirror",
          className,
        )}
        style={cssVars}
        role={multi ? "button" : undefined}
        tabIndex={multi ? 0 : undefined}
        aria-label={multi ? label : (singleBadgeLabel ?? avatarTitle)}
        aria-description={visibleLayers.length ? badgeDescriptions : undefined}
        aria-expanded={multi ? expanded : undefined}
        aria-controls={multi ? `${uid}-badges` : undefined}
        title={!multi && visibleLayers.length === 0 ? avatarTitle : undefined}
        onClick={multi || onAvatarClick ? handleClick : undefined}
        onKeyDown={multi ? handleKeyDown : undefined}
        onMouseEnter={multi ? handlePointerEnter : undefined}
        onMouseLeave={multi ? handlePointerLeave : undefined}
        onFocus={multi ? handleFocus : undefined}
        onBlur={multi ? handleBlur : undefined}
      >
        {avatarVisual}
        {visibleLayers.length > 0 && badgeStack(false)}
      </span>
      {expanded &&
        portalRect &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={overlayRef}
            data-slot="feed-icon-badges-overlay"
            data-placement={placement}
            data-badge-count={visibleLayers.length}
            data-focus-visible={focusVisible ? "true" : undefined}
            aria-hidden="true"
            className={cn(
              "krss-fb-portal",
              placement === "sidebar" && "krss-fb-portal--sidebar",
              mirrorByUnread && "krss-fb-portal--mirror",
            )}
            style={
              {
                ...portalStyleVars,
                left: portalRect.left,
                top: portalRect.top,
                "--fb-avsize": `${size}px`,
                "--fb-chip": "10px",
                "--fb-step": `${step}px`,
                "--fb-maxi": Math.max(0, visibleLayers.length - 1),
              } as CSSProperties
            }
            onMouseEnter={handlePointerEnter}
            onMouseLeave={handlePointerLeave}
            onClick={handleClick}
          >
            {placement === "sidebar" && (
              <>
                <span className="krss-fb-portal-card" />
                <span className="krss-fb-portal-avatar">{avatarVisual}</span>
              </>
            )}
            {badgeStack(true)}
          </div>,
          document.body,
        )}
    </TooltipProvider>
  );
}

export function FeedIconBadges(props: FeedIconBadgesProps) {
  return <FeedIconBadgesView {...props} />;
}

export { buildFeedBadgeCatalog, FEED_BADGE_KEY_VIEW };
