import { useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Popover, type ButtonProps } from "@heroui/react";
import { ChevronsUpDown } from "lucide-react";
import { Ripple } from "m3-ripple";
import { useUISettingKey } from "@/hooks/useUISettings";
import { cn } from "@/lib/utils";
import { contentTypeMeta, recommendedMeta } from "@/lib/content-type-meta";
import { ViewIcon } from "@/components/automation/ViewIcon";
import { BookmarkIcon } from "@/components/ui/icons";
import { pluginViewKey, sortPluginViews } from "@/plugins/usePluginViews";
import type { PluginView } from "@/plugins/types";
import type { ContentType, ListViewType } from "@/types/api";
import type { AppearanceViewType } from "@/types/settings";
import { feedItemStyles, sidebarItemIconStyles } from "./styles";

interface ContentTypeSwitcherProps {
  contentType: ListViewType;
  counts: {
    article: number;
    picture: number;
    notification: number;
    social: number;
    video: number;
    podcast: number;
  };
  /** 推荐视图候选数（GET /api/entries/count?contentType=recommended）；固定排在最前，不受隐藏内容类型影响 */
  recommendedCount?: number;
  onSelect: (type: ListViewType) => void;
  /** 按外观设置顺序排列的一级视图（六种内容类型 + 收藏；收藏可排序/隐藏） */
  visibleViewTypes: AppearanceViewType[];
  /**
   * 56-28：插件注册的视图（`GET /api/plugins/views`，已停用的插件不在里面）。
   * 缺省空数组 —— 一个插件视图都没有时这一段整个不渲染，只保留内置视图入口。
   */
  pluginViews?: PluginView[];
  /** 正在显示的插件视图 key（`插件id:视图id`），用于高亮 */
  activePluginView?: string | null;
  onSelectPluginView?: (key: string) => void;
  /**
   * 收藏视图：虽然数据来自「自己的账号」而非订阅源，但用户要求它和内容类型
   * 是平等的一级视图，所以和内容类型共用同一份顺序 / 图标 / 高亮逻辑。
   * 不传回调就不渲染。
   */
  favoritesCount?: number;
  favoritesActive?: boolean;
  onSelectFavorites?: () => void;
}

/**
 * 内容类型 / 视图切换 —— 2026-12-23 重做成「当前视图条 + 视图面板」：
 *
 * - 入口不再把所有视图摊成一排分段胶囊（视图一多就挤爆 / 换行变高，
 *   只有 1–2 个视图时又把按钮拉成整条巨块）。现在只占一行 44px：
 *   当前视图的图标卡 + 名称 + 未读数，点击后（HeroUI Popover + Button）
 *   弹出两列「视图面板」，所有视图（含后续的推荐 / 收藏等）都在面板里按
 *   图标 + 名称 + 计数排列，面板高度有上限（超出内部滚动），视图再多也不会
 *   把侧栏撑高。
 * - 只有 1 个内置视图且没在看插件视图时退化成不可点的静态条（不显示展开
 *   符号），不会出现「点开只有自己」的多余交互；2 个及以上、或插件视图
 *   激活时保留可点击入口，方便切回内置视图。
 * - 插件视图（activePluginView 命中时）是当前的「实际视图」：触发条显示它的
 *   图标与名称，面板里的内置 tile 不再标成当前，避免同时出现两个选中态。
 * - 这里只放内置内容类型 / 收藏；插件视图仍归分隔线之后的「插件」分组（行样式与
 *   侧栏「保存的筛选视图」同一套 `feedItemStyles`）。
 *
 * 2026-12-24：设置里可选「之前样式 / 目前样式」（viewSwitcherStyle）。
 * 之前样式回退到原 Nextflux 分段胶囊（窄屏/视图特别多时单行横滑），
 * 目前样式就是上面的当前视图条 + 视图面板；两种样式共用同一套插件分组。
 */

function ViewTriggerContent({
  icon,
  label,
  count,
  withChevron,
}: {
  icon: ReactNode;
  label: string;
  count?: number | null;
  withChevron: boolean;
}) {
  return (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-card text-primary shadow-nf">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium leading-none text-foreground">
        {label}
      </span>
      {typeof count === "number" ? (
        <span className="shrink-0 rounded-full bg-background/70 px-1.5 py-1 text-[0.625rem] font-semibold leading-none tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
      {withChevron ? (
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/80" />
      ) : null}
    </>
  );
}

const TRIGGER_CLASS =
  "flex h-11 w-full items-center gap-2 rounded-xl bg-secondary/50 px-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export function ContentTypeSwitcher({
  contentType,
  counts,
  recommendedCount = 0,
  onSelect,
  visibleViewTypes,
  pluginViews = [],
  activePluginView = null,
  onSelectPluginView,
  favoritesCount = 0,
  favoritesActive = false,
  onSelectFavorites,
}: ContentTypeSwitcherProps) {
  const { t } = useTranslation();
  const viewSwitcherStyle = useUISettingKey("viewSwitcherStyle");
  const isClassic = viewSwitcherStyle === "classic";
  const [open, setOpen] = useState(false);
  const boardTitleId = useId();

  // 按 plugin 排序（同一插件的视图挨在一起）：调用方传乱序也不会跳来跳去
  const sortedPluginViews = useMemo(
    () => sortPluginViews(pluginViews),
    [pluginViews],
  );
  const activePlugin = useMemo(
    () =>
      sortedPluginViews.find((view) => pluginViewKey(view) === activePluginView),
    [sortedPluginViews, activePluginView],
  );
  const pluginActive = activePlugin !== undefined;

  // 收藏未接入（没有回调）时不占位；接入后跟内容类型一起按配置顺序渲染。
  const visibleItems = visibleViewTypes.filter(
    (type) => type !== "favorites" || onSelectFavorites !== undefined,
  );
  const visibleCount = visibleItems.length;
  const totalViewCount = visibleCount + 1; // 固定内置推荐视图 + 可见内容类型/收藏
  const favoriteLabel = t("favorites.title");
  const recommendedActive = contentType === "recommended";
  const RecommendedIcon = recommendedMeta.icon;
  const activeMeta = recommendedActive
    ? recommendedMeta
    : contentTypeMeta[contentType as ContentType];
  const ActiveTypeIcon = activeMeta.icon;
  const activeIcon = favoritesActive ? (
    <BookmarkIcon className="size-[1.125rem]" />
  ) : (
    <ActiveTypeIcon className="size-[1.125rem]" />
  );
  const activeLabel = favoritesActive
    ? favoriteLabel
    : t(activeMeta.labelKey);
  const activeCount = favoritesActive
    ? favoritesCount
    : recommendedActive
      ? recommendedCount
      : (counts[contentType as ContentType] ?? 0);
  const contentActive = !pluginActive && !favoritesActive && !recommendedActive;
  const switchable = totalViewCount > 1 || pluginActive;
  // 之前样式的分段胶囊：默认 6 个视图按原样等分撑满；> 6 个改固定 44px 宽单行横滑，
  // 推荐固定占一档，再加收藏也不会把胶囊撑爆或挤成看不清的小块。
  const classicScrollable = totalViewCount > 6;
  const triggerLabel = t("content_type.switch_view_label", {
    // 名称里带上笔数，读屏聚焦触发条时不会漏掉未读计数
    name: pluginActive ? activePlugin.label : `${activeLabel} ${activeCount}`,
  });

  const handlePick = (type: ListViewType) => {
    setOpen(false);
    onSelect(type);
  };

  const handlePickFavorites = () => {
    setOpen(false);
    onSelectFavorites?.();
  };

  return (
    <div className="relative mb-1 mt-2 px-1">
      <div data-testid="view-switcher-builtin">
        {isClassic ? (
          <div
            data-testid="view-switcher-classic"
            data-layout={classicScrollable ? "rail" : "fit"}
            className={cn(
              "flex h-12 items-center gap-1 rounded-xl bg-secondary/50 p-1",
              classicScrollable
                ? "overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                : "overflow-hidden",
            )}
          >
            <button
              key="recommended"
              type="button"
              data-testid="view-switcher-classic-item"
              data-type="recommended"
              aria-label={`${t(recommendedMeta.labelKey)} ${recommendedCount}`}
              aria-pressed={!pluginActive && recommendedActive}
              title={t(recommendedMeta.labelKey)}
              onClick={() => handlePick("recommended")}
              className={cn(
                "relative flex h-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-ring",
                classicScrollable ? "w-11 shrink-0" : "shrink-0 grow",
                !pluginActive && recommendedActive
                  ? "bg-card text-foreground shadow-nf"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Ripple hoverOpacity={0} pressedOpacity={0.05} duration={100} />
              <RecommendedIcon
                className={cn(
                  "size-[1.125rem]",
                  !pluginActive && recommendedActive && "text-primary",
                )}
              />
              <div className="text-[0.625rem] font-medium leading-none tabular-nums">
                {recommendedCount}
              </div>
            </button>
            {visibleItems.map((type) => {
              if (type === "favorites") {
                if (!onSelectFavorites) return null;
                const isActive = !pluginActive && favoritesActive;
                return (
                  <button
                    key="favorites"
                    type="button"
                    data-testid="view-switcher-favorites"
                    data-type="favorites"
                    data-active={favoritesActive}
                    aria-label={`${favoriteLabel} ${favoritesCount}`}
                    aria-pressed={isActive}
                    title={favoriteLabel}
                    onClick={handlePickFavorites}
                    className={cn(
                      "relative flex h-full min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-ring",
                      classicScrollable ? "w-11 shrink-0" : "shrink-0 grow",
                      isActive
                        ? "bg-card text-foreground shadow-nf"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Ripple hoverOpacity={0} pressedOpacity={0.05} duration={100} />
                    <BookmarkIcon
                      className={cn(
                        "size-[1.125rem] shrink-0",
                        isActive && "text-primary",
                      )}
                    />
                    <div className="text-[0.625rem] font-medium leading-none tabular-nums">
                      {favoritesCount}
                    </div>
                  </button>
                );
              }
              const { icon: Icon, labelKey } = contentTypeMeta[type];
              const isActive = contentActive && contentType === type;
              const label = t(labelKey);
              const count = counts[type] ?? 0;
              return (
                <button
                  key={type}
                  type="button"
                  data-testid="view-switcher-classic-item"
                  data-type={type}
                  aria-label={`${label} ${count}`}
                  aria-pressed={isActive}
                  title={label}
                  onClick={() => handlePick(type)}
                  className={cn(
                    "relative flex h-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-ring",
                    classicScrollable ? "w-11 shrink-0" : "shrink-0 grow",
                    isActive
                      ? "bg-card text-foreground shadow-nf"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Ripple hoverOpacity={0} pressedOpacity={0.05} duration={100} />
                  <Icon
                    className={cn("size-[1.125rem]", isActive && "text-primary")}
                  />
                  <div className="text-[0.625rem] font-medium leading-none tabular-nums">
                    {count}
                  </div>
                </button>
              );
            })}
          </div>
        ) : null}

        {!isClassic && !switchable ? (
          <div className={cn(TRIGGER_CLASS, "cursor-default")}>
            <ViewTriggerContent
              icon={activeIcon}
              label={activeLabel}
              count={activeCount}
              withChevron={false}
            />
          </div>
        ) : null}

        {!isClassic && switchable ? (
          <Popover.Root isOpen={open} onOpenChange={setOpen}>
            <Popover.Trigger
              render={(triggerProps) => {
                const { className: triggerClassName, ...rest } = triggerProps;
                // HeroUI 的 Trigger render 参数按原生元素标注；交给 HeroUI Button 渲染，
                // 去掉 onClick 的 HTMLElement 类型冲突（运行时属性原样透传）
                const buttonProps = rest as unknown as ButtonProps;
                return (
                  <Button
                    {...buttonProps}
                    type="button"
                    aria-label={triggerLabel}
                    data-testid="view-switcher-trigger"
                    className={cn(
                      TRIGGER_CLASS,
                      "hover:bg-secondary/70",
                      triggerClassName,
                    )}
                  >
                    <ViewTriggerContent
                      icon={
                        pluginActive ? (
                          <ViewIcon
                            icon={activePlugin.icon}
                            className="size-[1.125rem] -translate-y-0 text-primary"
                          />
                        ) : (
                          activeIcon
                        )
                      }
                      label={pluginActive ? activePlugin.label : activeLabel}
                      count={pluginActive ? null : activeCount}
                      withChevron
                    />
                  </Button>
                );
              }}
            />
            <Popover.Content
              placement="bottom start"
              className="w-[17rem] max-w-[calc(100vw-2rem)] p-1.5"
            >
              <div
                data-testid="view-switcher-board"
                className="flex flex-col gap-1"
              >
                <div
                  id={boardTitleId}
                  className="px-1.5 pb-0.5 pt-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground"
                >
                  {t("content_type.switch_view")}
                </div>
                <div
                  role="group"
                  aria-labelledby={boardTitleId}
                  className="grid max-h-[min(60vh,18rem)] grid-cols-2 gap-1 overflow-y-auto overscroll-contain"
                >
                  <button
                    type="button"
                    data-testid="view-switcher-board-item"
                    data-type="recommended"
                    aria-pressed={!pluginActive && recommendedActive}
                    onClick={() => handlePick("recommended")}
                    className={cn(
                      "relative flex min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                      !pluginActive && recommendedActive
                        ? "bg-secondary/70"
                        : "hover:bg-item-hover",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-[10px] transition-colors",
                        !pluginActive && recommendedActive
                          ? "bg-card text-primary shadow-nf"
                          : "bg-secondary/60 text-muted-foreground",
                      )}
                    >
                      <RecommendedIcon className="size-[1.125rem]" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate text-[0.8125rem] font-medium leading-none text-foreground">
                        {t(recommendedMeta.labelKey)}
                      </span>
                      <span className="text-[0.625rem] leading-none tabular-nums text-muted-foreground">
                        {recommendedCount}
                      </span>
                    </span>
                  </button>
                  {visibleItems.map((type) => {
                    if (type === "favorites") {
                      if (!onSelectFavorites) return null;
                      const isActive = !pluginActive && favoritesActive;
                      return (
                        <button
                          key="favorites"
                          type="button"
                          data-testid="view-switcher-board-item"
                          data-type="favorites"
                          aria-pressed={isActive}
                          onClick={handlePickFavorites}
                          className={cn(
                            "relative flex min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                            isActive
                              ? "bg-secondary/70"
                              : "hover:bg-item-hover",
                          )}
                        >
                          <span
                            className={cn(
                              "flex size-8 shrink-0 items-center justify-center rounded-[10px] transition-colors",
                              isActive
                                ? "bg-card text-primary shadow-nf"
                                : "bg-secondary/60 text-muted-foreground",
                            )}
                          >
                            <BookmarkIcon className="size-[1.125rem]" />
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="truncate text-[0.8125rem] font-medium leading-none text-foreground">
                              {favoriteLabel}
                            </span>
                            <span className="text-[0.625rem] leading-none tabular-nums text-muted-foreground">
                              {favoritesCount}
                            </span>
                          </span>
                        </button>
                      );
                    }
                    const meta = contentTypeMeta[type];
                    const Icon = meta.icon;
                    const isActive = contentActive && contentType === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        data-testid="view-switcher-board-item"
                        data-type={type}
                        aria-pressed={isActive}
                        onClick={() => handlePick(type)}
                        className={cn(
                          "relative flex min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                          isActive
                            ? "bg-secondary/70"
                            : "hover:bg-item-hover",
                        )}
                      >
                        <span
                          className={cn(
                            "flex size-8 shrink-0 items-center justify-center rounded-[10px] transition-colors",
                            isActive
                              ? "bg-card text-primary shadow-nf"
                              : "bg-secondary/60 text-muted-foreground",
                          )}
                        >
                          <Icon className="size-[1.125rem]" />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="truncate text-[0.8125rem] font-medium leading-none text-foreground">
                            {t(meta.labelKey)}
                          </span>
                          <span className="text-[0.625rem] leading-none tabular-nums text-muted-foreground">
                            {counts[type]}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </Popover.Content>
          </Popover.Root>
        ) : null}
      </div>

      {sortedPluginViews.length > 0 && (
        <div
          data-testid="view-switcher-plugin"
          className="mt-1.5 border-t border-border/60 pt-1.5"
        >
          <div className="px-2.5 text-[0.625rem] font-medium uppercase tracking-wider text-muted-foreground/70">
            {t("sidebar.plugin_views")}
          </div>
          <div className="mt-0.5 space-y-px">
            {sortedPluginViews.map((view) => {
              const key = pluginViewKey(view);
              return (
                <button
                  key={key}
                  type="button"
                  data-testid="view-switcher-plugin-item"
                  data-plugin={view.plugin}
                  data-active={activePluginView === key}
                  className={cn(feedItemStyles, "pl-2.5")}
                  title={`${view.label} · ${view.plugin}`}
                  onClick={() => onSelectPluginView?.(key)}
                >
                  <span className={sidebarItemIconStyles}>
                    <ViewIcon icon={view.icon} />
                  </span>
                  <span className="grow truncate">{view.label}</span>
                  <span className="shrink-0 truncate text-[0.6875rem] text-muted-foreground/70">
                    {view.plugin}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
