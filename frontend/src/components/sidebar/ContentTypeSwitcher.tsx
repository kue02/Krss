import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover } from "@heroui/react";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { contentTypeMeta } from "@/lib/content-type-meta";
import { ViewIcon } from "@/components/automation/ViewIcon";
import { pluginViewKey, sortPluginViews } from "@/plugins/usePluginViews";
import type { PluginView } from "@/plugins/types";
import type { ContentType } from "@/types/api";
import { feedItemStyles, sidebarItemIconStyles } from "./styles";

interface ContentTypeSwitcherProps {
  contentType: ContentType;
  counts: {
    article: number;
    picture: number;
    notification: number;
    social: number;
    video: number;
    podcast: number;
  };
  onSelect: (type: ContentType) => void;
  visibleContentTypes: ContentType[];
  /**
   * 56-28：插件注册的视图（`GET /api/plugins/views`，已停用的插件不在里面）。
   * 缺省空数组 —— 一个插件视图都没有时这一段整个不渲染，只保留内置视图入口。
   */
  pluginViews?: PluginView[];
  /** 正在显示的插件视图 key（`插件id:视图id`），用于高亮 */
  activePluginView?: string | null;
  onSelectPluginView?: (key: string) => void;
}

/**
 * 内容类型 / 视图切换 —— 2026-12-23 重做成「当前视图条 + 视图面板」：
 *
 * - 入口不再把所有视图摊成一排分段胶囊（视图一多就挤爆 / 换行变高，
 *   只有 1–2 个视图时又把按钮拉成整条巨块）。现在只占一行 44px：
 *   当前视图的图标卡 + 名称 + 未读数，点击后弹出两列「视图面板」，
 *   所有视图（含后续的推荐 / 收藏等）都在面板里按图标 + 名称 + 计数排列，
 *   面板高度有上限（超出内部滚动），视图再多也不会把侧栏撑高。
 * - 只有 1 个视图时退化成不可点的静态条（不显示展开符号），不会出现
 *   「点开只有自己」的多余交互；2 个及以上才出现切换入口。
 * - 这里只放内置内容类型；插件视图仍归分隔线之后的「插件」分组（行样式与
 *   侧栏「保存的筛选视图」同一套 `feedItemStyles`）。
 */

function ViewTriggerContent({
  icon: Icon,
  label,
  count,
  withChevron,
}: {
  icon: typeof contentTypeMeta.article.icon;
  label: string;
  count: number;
  withChevron: boolean;
}) {
  return (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-card text-primary shadow-nf">
        <Icon className="size-[1.125rem]" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium leading-none text-foreground">
        {label}
      </span>
      <span className="shrink-0 rounded-full bg-background/70 px-1.5 py-1 text-[0.625rem] font-semibold leading-none tabular-nums text-muted-foreground">
        {count}
      </span>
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
  onSelect,
  visibleContentTypes,
  pluginViews = [],
  activePluginView = null,
  onSelectPluginView,
}: ContentTypeSwitcherProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  // 按 plugin 排序（同一插件的视图挨在一起）：调用方传乱序也不会跳来跳去
  const sortedPluginViews = useMemo(
    () => sortPluginViews(pluginViews),
    [pluginViews],
  );

  const visible = visibleContentTypes;
  const activeMeta = contentTypeMeta[contentType];
  const activeLabel = t(activeMeta.labelKey);
  const activeCount = counts[contentType] ?? 0;
  const switchable = visible.length > 1;
  const triggerLabel = t("content_type.switch_view_label", {
    name: activeLabel,
  });

  const handlePick = (type: ContentType) => {
    setOpen(false);
    onSelect(type);
  };

  return (
    <div className="relative mb-1 mt-2 px-1">
      <div data-testid="view-switcher-builtin">
        {visible.length > 0 && !switchable ? (
          <div className={cn(TRIGGER_CLASS, "cursor-default")}>
            <ViewTriggerContent
              icon={activeMeta.icon}
              label={activeLabel}
              count={activeCount}
              withChevron={false}
            />
          </div>
        ) : null}

        {switchable ? (
          <Popover.Root isOpen={open} onOpenChange={setOpen}>
            <Popover.Trigger<"button">
              render={(triggerProps) => {
                const { className: triggerClassName, ...rest } = triggerProps;
                return (
                  <button
                    {...rest}
                    type="button"
                    aria-label={triggerLabel}
                    data-testid="view-switcher-trigger"
                    className={cn(
                      TRIGGER_CLASS,
                      "hover:bg-secondary/70 data-[pressed]:bg-secondary/70",
                      triggerClassName,
                    )}
                  >
                    <ViewTriggerContent
                      icon={activeMeta.icon}
                      label={activeLabel}
                      count={activeCount}
                      withChevron
                    />
                  </button>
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
                <div className="px-1.5 pb-0.5 pt-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground">
                  {t("content_type.switch_view")}
                </div>
                <div className="grid max-h-[min(60vh,18rem)] grid-cols-2 gap-1 overflow-y-auto overscroll-contain">
                  {visible.map((type) => {
                    const meta = contentTypeMeta[type];
                    const Icon = meta.icon;
                    const isActive = contentType === type;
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
                        {isActive ? (
                          <Check
                            className="absolute right-1.5 top-1.5 size-3 text-primary"
                            aria-hidden="true"
                          />
                        ) : null}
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