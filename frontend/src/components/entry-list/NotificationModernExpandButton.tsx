import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

interface NotificationModernExpandButtonProps {
  entryId: string;
  expanded: boolean;
  onToggle: () => void;
}

/**
 * 通知视图「新样式」的展开/收起控件：
 * 只保留「展开」两个字 + 一个下拉三角形（去掉「全文」），
 * 宽度与卡片正文区一致、水平居中，带一点轻微投影，不再左对齐当小字链接。
 */
export function NotificationModernExpandButton({
  entryId,
  expanded,
  onToggle,
}: NotificationModernExpandButtonProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-notification-expand={entryId}
      data-notification-expand-variant="modern"
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        "mx-auto mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg",
        "border border-border/50 bg-card/85 py-1.5",
        "text-[12px] font-medium leading-none text-foreground/75",
        "shadow-[0_1px_4px_rgba(15,23,42,0.08)]",
        "transition-colors duration-200 hover:bg-card hover:text-foreground",
        "active:scale-[0.995]",
      )}
    >
      <span>{expanded ? t("timeline.collapse") : t("timeline.expand_short")}</span>
      {expanded ? (
        <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
      )}
    </button>
  );
}