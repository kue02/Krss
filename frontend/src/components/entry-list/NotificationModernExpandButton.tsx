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
 * - 去掉整条背景、描边、投影与「展开/收起」文字，只保留一个更大的箭头；
 * - 收起态用整宽向下收束的透明三角渐变盖在内容下沿（上沿透明 → 尖端融进背景），
 *   让上方内容像是被三角的整宽透明覆盖；箭头本身也带由实到透的渐变；
 * - 展开态的收起箭头放在正文下方，不遮挡正文。
 */
export function NotificationModernExpandButton({
  entryId,
  expanded,
  onToggle,
}: NotificationModernExpandButtonProps) {
  const { t } = useTranslation();
  const Arrow = expanded ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-notification-expand={entryId}
      data-notification-expand-variant="modern"
      aria-expanded={expanded}
      aria-label={expanded ? t("timeline.collapse") : t("timeline.expand_short")}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        "group/expand relative mx-auto flex w-full items-center justify-center bg-transparent p-0",
        "text-foreground/55 transition-colors duration-200 hover:text-foreground/75 active:opacity-80",
        expanded ? "mt-2 h-8" : "-mt-2.5 h-10",
      )}
    >
      {!expanded && (
        <span
          aria-hidden="true"
          data-notification-expand-veil=""
          className="pointer-events-none absolute inset-0 opacity-85 transition-opacity duration-200 group-hover/expand:opacity-100"
          style={{
            clipPath: "polygon(0 0, 100% 0, 50% 100%)",
            background:
              "linear-gradient(to bottom, transparent 0%, color-mix(in oklab, var(--background) 62%, transparent) 55%, color-mix(in oklab, var(--background) 94%, transparent) 100%)",
          }}
        />
      )}
      <span
        aria-hidden="true"
        className="relative inline-flex shrink-0"
        style={{
          maskImage:
            "linear-gradient(to bottom, rgba(0, 0, 0, 0.95) 15%, rgba(0, 0, 0, 0.25) 90%)",
          WebkitMaskImage:
            "linear-gradient(to bottom, rgba(0, 0, 0, 0.95) 15%, rgba(0, 0, 0, 0.25) 90%)",
        }}
      >
        <Arrow className="size-5" />
      </span>
    </button>
  );
}