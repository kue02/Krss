import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * 设置页的共用视觉原语（与「外观」页同一套语言）。
 *
 * 外观页里这三件套原本是文件内私有组件；数据控制 / AI 页重设计时抽到这里，
 * 让三个设置页共用同一份分区卡片、分组小标题与设置行，避免各写一套、慢慢漂移。
 * 外观页暂时保留自己的私有实现（行为零变化），后续可平滑切到这份。
 */

/**
 * 「长说明」判定阈值（字符数，中英文自适应）。
 * 超过阈值即视为一段偏长的解释性文字：不内联铺开，改为标题/标签旁的问号 Tooltip，
 * 让界面更干净。阈值集中在此，日后要调只改这一处。
 */
export const LONG_HINT_THRESHOLD = 30;

/** 是否属于「长说明」（超过 {@link LONG_HINT_THRESHOLD} 个字符） */
export function isLongHint(text?: string | null): boolean {
  return !!text && text.length > LONG_HINT_THRESHOLD;
}

/**
 * 标题 / 标签旁的小问号：鼠标悬浮或键盘 focus 时，用 Tooltip 显示完整说明。
 *
 * 复用项目既有的 Radix Tooltip（@/components/ui/tooltip，与 EntryContentHeader 同款），
 * 自带 TooltipProvider 以便在独立渲染（如各设置页单测）时也能工作。
 */
export function InfoHint({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t("common.more_info")}
            className={cn(
              "inline-flex shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              className,
            )}
          >
            <CircleHelp className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent className="z-[300] max-w-[16rem] whitespace-normal break-words rounded-lg text-left leading-relaxed">
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** 分区卡片：图标 + 标题 + 描述 + 右侧操作，下面装设置行（纯展示，无状态） */
export function SectionCard({
  icon,
  title,
  description,
  action,
  children,
  className,
  inlineAction = false,
  descriptionMode = "auto",
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** 标题、描述与右侧操作强制同一行；描述过长时由调用方自行精简 */
  inlineAction?: boolean;
  /** 描述呈现方式：auto=按长度（长说明转问号 Tooltip），inline=始终内联，tooltip=始终问号 */
  descriptionMode?: "auto" | "inline" | "tooltip";
}) {
  const showDescTooltip =
    !!description &&
    (descriptionMode === "tooltip" ||
      (descriptionMode === "auto" && isLongHint(description)));
  const showDescInline =
    !!description &&
    !showDescTooltip &&
    (descriptionMode === "inline" || descriptionMode === "auto");
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border border-border/60 bg-card/30 shadow-nf-sm",
        className,
      )}
    >
      <div
        className={cn(
          "flex justify-between gap-3 border-b border-border/50 px-4 py-3.5",
          inlineAction ? "flex-nowrap items-center" : "flex-wrap",
          showDescInline && !inlineAction ? "items-start" : "items-center",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 gap-3",
            inlineAction && "flex-1",
            showDescInline && !inlineAction ? "items-start" : "items-center",
          )}
        >
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-[var(--radius)] bg-primary/10 text-primary",
              showDescInline && !inlineAction && "mt-0.5",
            )}
          >
            {icon}
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">
              {title}
              {showDescTooltip && (
                <InfoHint className="ml-1 align-middle" text={description!} />
              )}
            </h2>
            {showDescInline && (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {description}
              </p>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children != null && <div className="px-3 py-1.5">{children}</div>}
    </section>
  );
}

/** 分区里的子分组小标题 */
export function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-1 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
      {children}
    </div>
  );
}

/** 设置行：左侧说明 + 右侧控件（DOM 契约：label 与控件同为根节点子元素） */
export function SettingRow({
  label,
  children,
  disabled = false,
  hint,
  hintMode = "auto",
}: {
  label: string;
  children: ReactNode;
  /** 该行当前不生效（如「滚动标已读」关了之后的「已读判定」）：整行变淡且不可交互 */
  disabled?: boolean;
  hint?: string;
  /** hint 呈现方式：auto=按长度（长说明转问号 Tooltip），inline=始终内联，tooltip=始终问号 */
  hintMode?: "auto" | "inline" | "tooltip";
}) {
  const showHintTooltip =
    !!hint &&
    (hintMode === "tooltip" || (hintMode === "auto" && isLongHint(hint)));
  const showHintInline =
    !!hint && !showHintTooltip && (hintMode === "inline" || hintMode === "auto");
  return (
    <div
      className={cn(
        "flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 py-2.5",
        disabled && "opacity-60",
      )}
      aria-disabled={disabled || undefined}
    >
      <div className="text-sm text-foreground">
        {label}
        {showHintTooltip && (
          <InfoHint className="ml-1 align-middle" text={hint!} />
        )}
        {showHintInline && (
          <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>
        )}
      </div>
      <div
        className={cn(
          "flex items-center gap-2",
          disabled && "pointer-events-none",
        )}
      >
        {children}
      </div>
    </div>
  );
}
