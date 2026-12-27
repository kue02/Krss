import {
  useState,
  type ButtonHTMLAttributes,
  type ComponentType,
} from "react";
import { useTranslation } from "react-i18next";
import { Popover } from "@heroui/react";
import {
  AlignJustify,
  ChevronDown,
  Images,
  LayoutGrid,
  LayoutList,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import {
  setUISetting,
  useUISettingActions,
  useUISettingKey,
  type ArticleLayout,
  type NotificationLayout,
} from "@/hooks/useUISettings";
import { normalizeVideoLayout } from "@/lib/video-grid-layout";
import { cn } from "@/lib/utils";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { FileTextIcon } from "@/components/ui/icons";

/**
 * 条目栏（第二栏）桌面标题行的「查看选项」复合按钮 + 弹层。
 *
 * 取代原来紧跟标题的四颗循环圆钮（文章 / 通知 / 图片 / 视频各自的档位切换）：
 * 触发按钮只显示当前档位图标 + 下拉箭头，点开后在一张面板里按「密度 / 打开文章」
 * 分组调整；点选即生效、不关闭面板，便于连续微调。面板文案复用既有 `appearance_view.*`，
 * 新增的只有标题 / 区块名 / 底部入口少量键（见 locale）。
 *
 * 布局档位的可见性与顺序沿用 `EntryListHeader` 已收到的 `order`（实验开关过滤后的档位），
 * 本组件不再重复判断实验开关；当前档位不在 order 里时不高亮，但其它档仍可点选。
 */

/** 面板覆盖的四类视图（与 EntryListHeader 既有四组布局 props 一一对应） */
export type EntryViewOptionsView =
  | "article"
  | "notification"
  | "picture"
  | "video";

type PictureLayout = "grid" | "hover";

/** 示意图种类：每种布局档位一张内联 SVG 简笔骨架（viewBox 48×30） */
type ThumbKind =
  | "three-columns"
  | "inoreader-rows"
  | "thumbnail-rows"
  | "timeline"
  | "cards"
  | "picture-grid"
  | "picture-hover"
  | "video-grid"
  | "video-list"
  | "push-right"
  | "push-bottom"
  | "push-down"
  | "push-none";

/** 触发按钮图标：lucide 图标与项目自绘图标共用的最小签名 */
type TriggerIcon = LucideIcon | ComponentType<{ className?: string }>;

/** 各视图的档位注册表：标签前缀、示意图、触发按钮图标 */
const VIEW_CONFIG: Record<
  EntryViewOptionsView,
  {
    labelPrefix: string;
    thumbs: Record<string, ThumbKind>;
    triggerIcons: Record<string, TriggerIcon>;
  }
> = {
  article: {
    labelPrefix: "appearance_view.article_layout",
    thumbs: {
      list: "three-columns",
      inoreader: "inoreader-rows",
      rows: "thumbnail-rows",
    },
    triggerIcons: {
      list: LayoutList,
      inoreader: AlignJustify,
      rows: FileTextIcon,
    },
  },
  notification: {
    labelPrefix: "appearance_view.notification_layout",
    thumbs: {
      timeline: "timeline",
      cards: "cards",
    },
    triggerIcons: {
      timeline: LayoutList,
      cards: LayoutGrid,
    },
  },
  picture: {
    labelPrefix: "appearance_view.picture_layout",
    thumbs: {
      grid: "picture-grid",
      hover: "picture-hover",
    },
    triggerIcons: {
      grid: LayoutGrid,
      hover: Images,
    },
  },
  video: {
    labelPrefix: "appearance_view.video_layout",
    thumbs: {
      grid: "video-grid",
      list: "video-list",
    },
    triggerIcons: {
      grid: LayoutGrid,
      list: LayoutList,
    },
  },
};

/** 「打开文章」推入方向四档（仅文章视图渲染） */
const PUSH_DIRECTIONS = ["right", "bottom", "down", "none"] as const;

/**
 * 档位示意图：全部用 `currentColor` 描/填，条目线压 45–55% 透明度，
 * 强调色块（正文面板 / 缩略图）走 `text-primary`。随主题与用户主题色自适应，不硬编码色值。
 */
function LayoutThumb({ kind, active }: { kind: ThumbKind; active: boolean }) {
  const ink = active ? "text-primary" : "text-foreground/60";
  const lineOpacity = 0.5;
  return (
    <svg
      viewBox="0 0 48 30"
      aria-hidden="true"
      className={cn("size-7", ink)}
      fill="none"
    >
      {kind === "three-columns" && (
        <>
          <rect x="3" y="5" width="6" height="20" rx="1.5" fill="currentColor" opacity={lineOpacity} />
          <rect x="13" y="6" width="13" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          <rect x="13" y="11" width="13" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          <rect x="13" y="16" width="9" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          <rect x="29" y="6" width="16" height="18" rx="2" fill="currentColor" opacity={0.12} />
          <rect x="31" y="9" width="12" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          <rect x="31" y="14" width="8" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
        </>
      )}
      {kind === "inoreader-rows" && (
        <>
          {[7, 14, 21].map((y) => (
            <g key={y}>
              <circle cx="6" cy={y + 1} r="1.4" fill="currentColor" opacity={lineOpacity} />
              <rect x="10" y={y} width="18" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
              <rect x="31" y={y} width="11" height="2.5" rx="1" fill="currentColor" opacity={0.3} />
            </g>
          ))}
        </>
      )}
      {kind === "thumbnail-rows" && (
        <>
          {[7, 18].map((y) => (
            <g key={y}>
              <rect x="4" y={y} width="9" height="8" rx="1.5" fill="currentColor" opacity={0.25} />
              <rect x="17" y={y + 1} width="16" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
              <rect x="17" y={y + 5} width="10" height="2" rx="1" fill="currentColor" opacity={0.3} />
            </g>
          ))}
        </>
      )}
      {kind === "timeline" && (
        <>
          <line x1="24" y1="4" x2="24" y2="26" stroke="currentColor" strokeWidth="1.5" opacity={lineOpacity} />
          <rect x="6" y="6" width="13" height="7" rx="1.5" fill="currentColor" opacity={0.18} />
          <rect x="29" y="16" width="13" height="7" rx="1.5" fill="currentColor" opacity={0.18} />
          <circle cx="24" cy="9.5" r="1.6" fill="currentColor" />
          <circle cx="24" cy="19.5" r="1.6" fill="currentColor" />
        </>
      )}
      {kind === "cards" && (
        <>
          <rect x="9" y="8" width="22" height="14" rx="2" fill="currentColor" opacity={0.14} />
          <rect x="15" y="5" width="22" height="14" rx="2" fill="currentColor" opacity={0.25} />
        </>
      )}
      {kind === "picture-grid" && (
        <>
          {[5, 26].map((x) =>
            [5, 17].map((y) => (
              <rect
                key={`${x}-${y}`}
                x={x}
                y={y}
                width="16"
                height="9"
                rx="1.5"
                fill="currentColor"
                opacity={0.22}
              />
            )),
          )}
        </>
      )}
      {kind === "picture-hover" && (
        <>
          {[5, 26].map((x) =>
            [5, 17].map((y) => (
              <rect
                key={`${x}-${y}`}
                x={x}
                y={y}
                width="12"
                height="8"
                rx="1.5"
                fill="currentColor"
                opacity={0.18}
              />
            )),
          )}
          <rect x="15" y="6" width="20" height="16" rx="2" fill="currentColor" opacity={0.3} />
        </>
      )}
      {kind === "video-grid" && (
        <>
          {[5, 26].map((x) =>
            [5, 17].map((y) => (
              <g key={`${x}-${y}`}>
                <rect x={x} y={y} width="16" height="9" rx="1.5" fill="currentColor" opacity={0.18} />
                <path d={`M${x + 6.5} ${y + 2.6} L${x + 10.5} ${y + 4.5} L${x + 6.5} ${y + 6.4} Z`} fill="currentColor" opacity={lineOpacity} />
              </g>
            )),
          )}
        </>
      )}
      {kind === "video-list" && (
        <>
          {[6, 18].map((y) => (
            <g key={y}>
              <rect x="4" y={y} width="12" height="8" rx="1.5" fill="currentColor" opacity={0.2} />
              <path d={`M9  ${y + 2.4} L12.5 ${y + 4} L9 ${y + 5.6} Z`} fill="currentColor" opacity={lineOpacity} />
              <rect x="20" y={y + 1} width="16" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
              <rect x="20" y={y + 5} width="10" height="2" rx="1" fill="currentColor" opacity={0.3} />
            </g>
          ))}
        </>
      )}
      {kind === "push-right" && (
        <>
          <rect x="3" y="6" width="12" height="18" rx="1.5" fill="currentColor" opacity={lineOpacity} />
          <rect x="26" y="6" width="16" height="18" rx="2" fill="currentColor" opacity={0.14} />
          <path d="M21 15 L26 15 M23.5 12.5 L26 15 L23.5 17.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {kind === "push-bottom" && (
        <>
          <rect x="6" y="4" width="16" height="10" rx="1.5" fill="currentColor" opacity={lineOpacity} />
          <rect x="26" y="14" width="16" height="10" rx="2" fill="currentColor" opacity={0.14} />
          <path d="M34 12 L34 17 M31.5 14.5 L34 17 L36.5 14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {kind === "push-down" && (
        <>
          {[6, 13, 20].map((y) => (
            <rect key={y} x="10" y={y} width="28" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          ))}
        </>
      )}
      {kind === "push-none" && (
        <>
          {[6, 13, 20].map((y) => (
            <rect key={y} x="10" y={y} width="20" height="2.5" rx="1" fill="currentColor" opacity={lineOpacity} />
          ))}
        </>
      )}
    </svg>
  );
}

interface EntryViewOptionsProps {
  /** 当前条目栏所属视图；决定档位集合、生效 setter 与深链落点 */
  view: EntryViewOptionsView;
  /** 当前生效的布局档位（与调用方传入的既有 props 同步） */
  current: string;
  /** 可见档位顺序（实验开关过滤后的 order；缺省回退到该视图注册表全量） */
  order: readonly string[];
}

export function EntryViewOptions({
  view,
  current,
  order,
}: EntryViewOptionsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const actions = useUISettingActions();

  // 「打开文章」区块仅文章视图有；推入方向 / 覆盖开关读当前设置，直接写回。
  const pushDirection = useUISettingKey("articlePushDirection");
  const coverList = useUISettingKey("articleCoverList");

  const config = VIEW_CONFIG[view];
  const options = order.length > 0 ? order : Object.keys(config.thumbs);
  const TriggerIcon = config.triggerIcons[current] ?? LayoutList;

  /** 点选布局档位：按视图走既有 setter（文章沿用自动预设推入方向/覆盖） */
  const pickLayout = (value: string) => {
    switch (view) {
      case "article":
        actions.setArticleLayout(value as ArticleLayout);
        break;
      case "notification":
        setUISetting("notificationLayout", value as NotificationLayout);
        break;
      case "picture":
        actions.setPictureLayout(value as PictureLayout);
        break;
      case "video":
        setUISetting("videoLayout", normalizeVideoLayout(value));
        break;
    }
  };

  /** 底部入口：关闭面板并把设置弹窗深链到「外观 → 视图」当前视图面板 */
  const openAppearanceSettings = () => {
    useSettingsModalStore.getState().openAppearance(view);
    setOpen(false);
  };

  const directionOptions = PUSH_DIRECTIONS;

  return (
    <Popover.Root isOpen={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={(renderProps) => {
          // HeroUI Trigger 的 render 入参按原生 div 标注；交给原生 button 渲染，
          // 去掉类型冲突（运行时属性原样透传），与 ContentTypeSwitcher 同一写法。
          const triggerProps =
            renderProps as unknown as ButtonHTMLAttributes<HTMLButtonElement>;
          return (
            <button
              type="button"
              {...triggerProps}
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-label={t("entry.view_options")}
              title={t("entry.view_options")}
              data-testid="entry-view-options-trigger"
              className="flex h-7 items-center gap-1 rounded-lg px-2 text-foreground transition-colors duration-150 hover:bg-item-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <TriggerIcon className="size-4" />
              <ChevronDown
                className={cn(
                  "size-3 text-muted-foreground transition-transform duration-150",
                  open && "rotate-180",
                )}
              />
            </button>
          );
        }}
      />
      <Popover.Content
        placement="bottom start"
        className="w-[336px] max-w-[calc(100vw-24px)] rounded-2xl border border-border/60 bg-popover p-0 shadow-nf-md"
      >
        <Popover.Dialog className="p-0">
          <div className="px-4 pb-2 pt-3.5 text-[15px] font-bold text-foreground">
            {t("entry.view_options")}
          </div>

          <div className="divide-y divide-border/50">
            {/* 密度：当前视图的布局档位 */}
            <section>
              <div className="px-4 pb-2 pt-1.5 text-[13px] text-muted-foreground">
                {t("entry.view_options_density")}
              </div>
              <div
                className={cn(
                  "grid gap-2 px-4 pb-3",
                  options.length > 2 ? "grid-cols-4" : "grid-cols-2",
                )}
              >
                {options.map((value) => {
                  const active = value === current;
                  const label = t(`${config.labelPrefix}_${value}`);
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-pressed={active}
                      aria-label={label}
                      data-testid={`view-option-${value}`}
                      onClick={() => pickLayout(value)}
                      className="group flex flex-col items-center gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[10px]"
                    >
                      <span
                        className={cn(
                          "flex h-11 w-full items-center justify-center rounded-[10px] border transition-colors duration-150",
                          active
                            ? "border-primary ring-2 ring-primary/20 bg-primary/5"
                            : "border-border/70 bg-background/50 group-hover:bg-secondary/60",
                        )}
                      >
                        <LayoutThumb
                          kind={config.thumbs[value] ?? "three-columns"}
                          active={active}
                        />
                      </span>
                      <span
                        className={cn(
                          "text-xs leading-none",
                          active
                            ? "font-semibold text-primary"
                            : "text-muted-foreground",
                        )}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 打开文章：仅文章视图 —— 推入方向 + 正文覆盖条目栏 */}
            {view === "article" && (
              <section>
                <div className="px-4 pb-2 pt-2 text-[13px] text-muted-foreground">
                  {t("entry.view_options_open_article")}
                </div>
                <div className="grid grid-cols-4 gap-2 px-4 pb-3">
                  {directionOptions.map((direction) => {
                    const active = pushDirection === direction;
                    const label = t(
                      `appearance_view.article_push_direction_${direction}`,
                    );
                    return (
                      <button
                        key={direction}
                        type="button"
                        role="radio"
                        aria-pressed={active}
                        aria-label={label}
                        data-testid={`push-direction-${direction}`}
                        onClick={() => actions.setArticlePushDirection(direction)}
                        className="group flex flex-col items-center gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[10px]"
                      >
                        <span
                          className={cn(
                            "flex h-11 w-full items-center justify-center rounded-[10px] border transition-colors duration-150",
                            active
                              ? "border-primary ring-2 ring-primary/20 bg-primary/5"
                              : "border-border/70 bg-background/50 group-hover:bg-secondary/60",
                          )}
                        >
                          <LayoutThumb
                            kind={
                              direction === "right"
                                ? "push-right"
                                : direction === "bottom"
                                  ? "push-bottom"
                                  : direction === "down"
                                    ? "push-down"
                                    : "push-none"
                            }
                            active={active}
                          />
                        </span>
                        <span
                          className={cn(
                            "text-xs leading-none",
                            active
                              ? "font-semibold text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {/* 「向下」= 条目栏与正文合为一列，覆盖开关无意义，整行隐藏（与设置页同口径） */}
                {pushDirection !== "down" && (
                  <div className="flex items-center justify-between gap-3 border-t border-border/50 px-4 py-3">
                    <span className="text-[13px] text-foreground">
                      {t("appearance_view.article_cover_list")}
                    </span>
                    <HeroSwitch
                      isSelected={coverList}
                      onChange={actions.setArticleCoverList}
                      aria-label={t("appearance_view.article_cover_list")}
                    />
                  </div>
                )}
              </section>
            )}
          </div>

          <button
            type="button"
            onClick={openAppearanceSettings}
            data-testid="entry-view-options-open-settings"
            className="flex w-full items-center gap-2 border-t border-border/50 px-4 py-3 text-left text-[13px] font-medium text-primary transition-colors hover:bg-item-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SlidersHorizontal className="size-4 shrink-0" />
            {t("entry.layout_and_appearance")}
          </button>
        </Popover.Dialog>
      </Popover.Content>
    </Popover.Root>
  );
}
