import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button, Chip, Dropdown, Label, Modal, Tabs } from "@heroui/react";
import type { Components } from "hast-util-to-jsx-runtime";
import {
  AtSign,
  Bell,
  BookOpenText,
  Compass,
  Download,
  ExternalLink,
  MessageCircle,
  MessagesSquare,
  MoreHorizontal,
  Package,
  Puzzle,
  Rss,
  Search,
  Upload,
  MonitorPlay,
} from "lucide-react";
import {
  fetchPluginMarket,
  fetchPlugins,
  installFromMarket,
  rescanPlugins,
  searchPluginMarket,
  setPluginEnabled,
  uninstallPlugin,
  uploadPlugin,
} from "@/plugins/api";
import type { MarketPlugin } from "@/plugins/api";
import type { PluginMeta } from "@/plugins/types";
import { PLUGIN_SETTINGS_SECTIONS } from "@/plugins/registry";
import { PLUGIN_CONTRIBUTIONS_QUERY_KEY } from "@/plugins/useContributions";
import { PLUGIN_VIEWS_QUERY_KEY } from "@/plugins/usePluginViews";
import { queryClient } from "@/lib/queryClient";
import { parseHtml } from "@/lib/parse-html";
import { HeroSwitch } from "@/components/ui/hero-switch";

/**
 * 插件图标：按插件 id 登记；未登记的（含社区/第三方插件）统一回落 Puzzle。
 * 市场里的新插件先按 id 命中这里，没登记就按 plugin.json 的 icon 名查下面的 ICON_NAMES。
 */
const PLUGIN_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  bark: Bell,
  rsshub: Rss,
  bilicomments: MessagesSquare,
  youtubecomments: MonitorPlay,
  zhihucomments: MessageCircle,
  githubavatar: AtSign,
  wechatread: BookOpenText,
};

/** registry.json 里 icon 用的名字 → lucide 组件（社区插件也能自己指定图标）。 */
const ICON_NAMES: Record<string, ComponentType<{ className?: string }>> = {
  bell: Bell,
  rss: Rss,
  "messages-square": MessagesSquare,
  youtube: MonitorPlay,
  "message-circle": MessageCircle,
  "at-sign": AtSign,
  "book-open-text": BookOpenText,
  "rss-icon": Rss,
  puzzle: Puzzle,
};

function pluginIcon(id: string, icon?: string): ComponentType<{ className?: string }> {
  return PLUGIN_ICONS[id] ?? (icon ? ICON_NAMES[icon] : undefined) ?? Puzzle;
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
};

/** 插件详情里的 README：后端已用 goldmark 转成 HTML，这里只消毒后渲染。 */
function PluginReadme({ html }: { html: string }) {
  const { t } = useTranslation();

  const content = useMemo(() => {
    if (!html) return null;
    try {
      return parseHtml(html, { components: README_COMPONENTS }).toContent();
    } catch {
      return null;
    }
  }, [html]);

  if (!content) {
    return (
      <p className="text-sm text-muted-foreground">{t("plugins.detail_empty")}</p>
    );
  }
  return (
    <div className="prose prose-sm max-w-none text-foreground dark:prose-invert">
      {content}
    </div>
  );
}

/** 行尾「⋯」菜单：把卸载这类破坏性操作收起来，卡片上只留开关。 */
function PluginRowMenu({
  label,
  onUninstall,
}: {
  label: string;
  onUninstall: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={label}
        className="inline-flex size-7 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground data-[pressed]:bg-secondary"
      >
        <MoreHorizontal className="size-4" />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu aria-label={label} onAction={() => onUninstall()}>
          <Dropdown.Item
            key="uninstall"
            id="uninstall"
            textValue={t("plugins.uninstall")}
            variant="danger"
          >
            <Label>{t("plugins.uninstall")}</Label>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/**
 * 设置 → 插件。
 *
 * 一页两个页签：**已安装**（清单、启停、卸载、各自的设置段）与**发现**（插件市场里的
 * 全部插件，可搜索、可安装、可更新）。
 *
 * 「已安装」的清单 / 启停 / 崩溃原因全走 API；设置段是**代码**，随前端包发，按插件 id
 * 在 `plugins/registry.tsx` 登记，没登记的插件只显示卡片（不报错，只是这段还没做）；
 * 停用后设置段与自动化动作一并消失 —— 这里只管界面，动作失效由后端 dispatch 保证。
 *
 * 视觉上沿用设置页那张分区卡：整页一张卡，卡头左侧是页签、右侧是当前页签的操作，
 * 卡内每个插件是一个**细边框分组**（图标/名称/版本/说明 + 右侧开关与卸载）；启用且有
 * 设置段的插件，在分组内用一条分隔线直接接设置段，不再另套底色面板。
 *
 * 没有「内置 / 外部」这类来源标识：插件就是插件，用户不需要知道它是怎么被打包的。
 */
export function PluginsSettings() {
  const { t } = useTranslation();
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
  // 卸载二次确认：点「卸载」先落到这里，确认后才真调 DELETE
  const [pendingUninstall, setPendingUninstall] = useState<PluginMeta | null>(
    null,
  );
  // 发现页：市场清单、搜索词、正在安装的插件 id
  const [market, setMarket] = useState<MarketPlugin[] | null>(null);
  const [marketQuery, setMarketQuery] = useState("");
  const [installingId, setInstallingId] = useState<string | null>(null);
  // 详情弹窗：存整条市场项而不是 id —— 弹窗要读 readmeHtml / homepage，
  // 只存 id 的话市场清单刷新一次（如安装完重拉）弹窗内容就跟着变空了。
  const [detailItem, setDetailItem] = useState<MarketPlugin | null>(null);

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
        if (alive) setMarket(list);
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
    setMarket(q ? await searchPluginMarket(q) : await fetchPluginMarket());
  }, [marketQuery]);

  const installPackage = useCallback(async (file: File) => {
    setUploading(true);
    setListError(null);
    try {
      setPlugins(await uploadPlugin(file));
      // 新插件可能带界面贡献与视图；与启停/重扫同一套失效口径。
      void queryClient.invalidateQueries({
        queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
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
    }
  }, [refreshMarket, t]);

  // 安装 / 更新一个市场插件：后端下载→校验→安装；完成后刷新本地清单与市场状态。
  const installFromMarketItem = useCallback(
    async (item: MarketPlugin) => {
      setInstallingId(item.id);
      setMarketError(null);
      try {
        setPlugins(await installFromMarket(item.id, item.version));
        void queryClient.invalidateQueries({
          queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
        });
        void queryClient.invalidateQueries({
          queryKey: PLUGIN_VIEWS_QUERY_KEY,
        });
        // 重新拉市场，更新「已安装 / 可更新」标记
        await refreshMarket();
      } catch (e: unknown) {
        setMarketError(
          t("plugins.install_failed", {
            reason: e instanceof Error ? e.message : String(e),
          }),
        );
      } finally {
        setInstallingId(null);
      }
    },
    [refreshMarket, t],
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

  const toggle = useCallback(async (plugin: PluginMeta, next: boolean) => {
    setBusyId(plugin.id);
    setListError(null);
    try {
      // PATCH 直接回整份清单：启停后不用再补一次 GET，也不会出现「勾了但卡片还是旧的」
      setPlugins(await setPluginEnabled(plugin.id, next));
      // 56-4：启停改的正是「哪些插件在生效」，所以界面贡献跟着变 —— 不失效的话
      // 停用插件后它的右键菜单项会挂在那儿，点了才发现后端已经拒绝。
      void queryClient.invalidateQueries({
        queryKey: PLUGIN_CONTRIBUTIONS_QUERY_KEY,
      });
      // 56-28：停用插件的视图立刻从切换器消失；若正开着它的视图，路由钩子会把
      // `?view=` 摘掉并回落内置视图（不会白屏）。
      void queryClient.invalidateQueries({ queryKey: PLUGIN_VIEWS_QUERY_KEY });
    } catch (e: unknown) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, []);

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

  // 发现页里「已装 / 可更新」的判断以本机清单为准，后端 marketState 只做兜底：
  // 刚在已安装页卸载或启停过，市场那份缓存还可能是旧的。
  const installed = useMemo(() => {
    const map = new Map<string, PluginMeta>();
    for (const p of plugins ?? []) map.set(p.id, p);
    return map;
  }, [plugins]);

  const installedCount = plugins?.length ?? 0;
  // 发现页只列「还能装或能更新」的（已装且最新的一律不列，避免一屏都是已安装），
  // 搜索时例外：用户主动搜某个名字，已装的也要能搜到、看到版本。
  const discovering = marketQuery.trim() !== "";

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-2xl border border-border/60 bg-card/30 shadow-nf-sm">
        {/* 卡头：左页签、右操作 —— 两个页签共用一张卡，不叠卡片 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/50 px-4 py-3">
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

          <div className="flex flex-wrap items-center justify-end gap-2">
            {tab === "installed" ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    // 清空 value：同一个包重选一次也要能触发 onChange
                    event.target.value = "";
                    if (file) void installPackage(file);
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  isDisabled={rescanning || uploading}
                  onPress={() => void rescan()}
                >
                  {rescanning ? t("plugins.rescanning") : t("plugins.rescan")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  className="shrink-0"
                  isDisabled={uploading || rescanning}
                  onPress={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-4" />
                  {uploading ? t("plugins.uploading") : t("plugins.add_plugin")}
                </Button>
              </>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="search"
                    value={marketQuery}
                    placeholder={t("plugins.market_search_placeholder")}
                    aria-label={t("plugins.market_search")}
                    onChange={(event) => setMarketQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void runMarketSearch();
                    }}
                    className="h-8 w-44 rounded-md border border-border bg-background pl-7 pr-2 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onPress={() => void runMarketSearch()}
                >
                  {t("plugins.market_search")}
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="px-3 py-2">
          {tab === "installed" ? (
            <>
              {listError && pendingUninstall === null && (
                <p role="alert" className="px-1.5 pb-1 pt-2 text-xs text-destructive">
                  {listError}
                </p>
              )}

              {!plugins ? (
                <p className="px-1.5 py-4 text-xs text-muted-foreground">
                  {t("common.loading")}
                </p>
              ) : plugins.length === 0 ? (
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
                  {plugins.map((plugin) => {
                    const Section = PLUGIN_SETTINGS_SECTIONS[plugin.id];
                    const Icon = PLUGIN_ICONS[plugin.id] ?? Puzzle;
                    return (
                      <div
                        key={plugin.id}
                        data-testid={`plugin-item-${plugin.id}`}
                        className="rounded-lg border border-border/60"
                      >
                        {/* 卡头：图标 + 名称/版本/说明/错误 + 右侧开关与卸载 */}
                        <div className="flex flex-wrap items-start justify-between gap-3 p-3.5">
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                              <Icon className="size-4" aria-hidden />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                <h3 className="text-sm font-medium text-foreground">
                                  {plugin.name}
                                </h3>
                                {plugin.version && (
                                  <span className="text-[11px] tabular-nums text-muted-foreground/70">
                                    v{plugin.version}
                                  </span>
                                )}
                              </div>

                              {plugin.description && (
                                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                                  {plugin.description}
                                </p>
                              )}

                              {/* 崩溃 / 起不来：宿主把原因写在 lastError 里，用户得一眼看见为什么点了没反应 */}
                              {plugin.lastError && (
                                <p className="mt-1 text-xs text-destructive">
                                  {plugin.lastError}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* 开关常驻；卸载是破坏性操作，收进行尾「⋯」菜单，卡片上不再占一行按钮 */}
                          <div className="flex shrink-0 items-start gap-1">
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

                            {/* 只有外部进程插件能卸载：编译进二进制的内置插件不给入口 */}
                            {plugin.transport === "http" && (
                              <PluginRowMenu
                                label={t("automation.more_actions")}
                                onUninstall={() => {
                                  setListError(null);
                                  setPendingUninstall(plugin);
                                }}
                              />
                            )}
                          </div>
                        </div>

                        {/* 选项：启用且有设置段时直接接在分组内，用一条分隔线与卡头分开；
                            段自身的标题/说明就是这组选项的标签，不再另加小标题或底色面板 */}
                        {plugin.enabled && Section && (
                          <div className="border-t border-border/50 px-3.5 py-3">
                            <Section />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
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
                  const rows = market.filter(
                    (item) => discovering || !item.installed || item.updateAvailable,
                  );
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
                        // 本机清单优先：卸载 / 启停后立刻正确，不等市场那份缓存
                        const local = installed.get(item.id);
                        const isInstalled = local !== undefined || item.installed;
                        const localVersion = local?.version ?? item.installedVersion;
                        const Icon = pluginIcon(item.id, item.icon);
                        const tier =
                          item.tier && item.tier !== "official" ? item.tier : null;
                        return (
                          <div
                            key={item.id}
                            data-testid={`plugin-market-item-${item.id}`}
                            className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/60 p-3.5"
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                <Icon className="size-4" aria-hidden />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                  <h3 className="text-sm font-medium text-foreground">
                                    {item.name}
                                  </h3>
                                  {/* 来源只标「非官方」：官方就是官方，不需要标签；
                                      社区 / 第三方要让人知道这不是官方维护的 */}
                                  {tier && (
                                    <Chip
                                      size="sm"
                                      variant="tertiary"
                                      className="border border-border text-muted-foreground"
                                    >
                                      {t(
                                        tier === "community"
                                          ? "plugins.tier_community"
                                          : "plugins.tier_thirdparty",
                                      )}
                                    </Chip>
                                  )}
                                  {item.version && (
                                    <span className="text-[11px] tabular-nums text-muted-foreground/70">
                                      v{item.version}
                                    </span>
                                  )}
                                  {/* 已装版本单独标出来：只有「可更新」时才有意义 ——
                                      不显示的话用户看不出自己装的是哪一版、更新会从哪跳到哪 */}
                                  {isInstalled && localVersion && (
                                    <span className="text-[11px] tabular-nums text-muted-foreground/70">
                                      {item.updateAvailable
                                        ? t("plugins.market_installed_version_update", {
                                            from: localVersion,
                                            to: item.version,
                                          })
                                        : t("plugins.market_installed_version", {
                                            version: localVersion,
                                          })}
                                    </span>
                                  )}
                                </div>
                                {item.description && (
                                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                                    {item.description}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {/* 详情入口常驻：装与不装的人都可能想先看看 README 再决定 */}
                              <Button
                                size="sm"
                                variant="ghost"
                                onPress={() => setDetailItem(item)}
                              >
                                {t("plugins.detail_open")}
                              </Button>
                              {Object.keys(item.platforms).length === 0 ? (
                                <Button size="sm" variant="ghost" isDisabled>
                                  {t("plugins.market_unavailable")}
                                </Button>
                              ) : isInstalled && !item.updateAvailable ? (
                                <Button size="sm" variant="ghost" isDisabled>
                                  {t("plugins.market_installed")}
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant={item.updateAvailable ? "secondary" : "primary"}
                                  isDisabled={installingId !== null}
                                  onPress={() => void installFromMarketItem(item)}
                                >
                                  <Download className="size-4" />
                                  {installingId === item.id
                                    ? t("plugins.market_updating")
                                    : item.updateAvailable
                                      ? t("plugins.market_update")
                                      : t("plugins.market_install")}
                                </Button>
                              )}
                            </div>
                          </div>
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

      {/* 插件详情：装之前先看 README。内容全部来自市场清单，不额外请求 */}
      <Modal>
        <Button className="hidden" aria-hidden />
        <Modal.Backdrop
          isOpen={detailItem !== null}
          onOpenChange={(open) => {
            if (!open) setDetailItem(null);
          }}
        >
          <Modal.Container>
            <Modal.Dialog className="max-w-2xl">
              <Modal.Header>
                <Modal.Heading>{detailItem?.name}</Modal.Heading>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {detailItem?.version && (
                    <span className="tabular-nums">v{detailItem.version}</span>
                  )}
                  {detailItem?.author && <span>{detailItem.author}</span>}
                  {detailItem?.homepage && (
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
              </Modal.Header>
              <Modal.Body>
                <div className="max-h-[52vh] overflow-y-auto rounded-xl border border-border/50 bg-card/40 px-3.5 py-3">
                  <PluginReadme html={detailItem?.readmeHtml ?? ""} />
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
    </div>
  );
}
