import type { SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Chip } from "@heroui/react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQualityStore } from "@/stores/quality-store";
import { cn } from "@/lib/utils";

/** 质量分 → HeroUI Chip 语义色：≥75 好（绿）/ 40–74 中（黄）/ <40 差（红）。 */
export type QualityTone = "success" | "warning" | "danger";
export function qualityTone(score: number): QualityTone {
  if (score >= 75) return "success";
  if (score >= 40) return "warning";
  return "danger";
}

/**
 * 徽章嵌在可点卡片里：这一下既不能开详情，也不能触发卡片长按菜单 / 选中。
 * Chip 渲染成 <span>（默认），不会造成 <button> 嵌套。
 */
function stopCardInteraction(event: SyntheticEvent) {
  event.stopPropagation();
}

function WarningChip({ label }: { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Chip size="sm" variant="soft" color="warning" className="h-5 px-2">
            <Chip.Label className="text-[11px] leading-[14px] font-medium">
              {label}
            </Chip.Label>
          </Chip>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * 文章上的 AI 质量标记（issue #12 阶段二 B）：已打分才显示，未打分返回 null。
 * 质量分徽章（语义分档）+ 分类 Chip + 疑似推广 / 疑似标题党警示 Chip。
 */
export function QualityBadges({
  entryId,
  className,
}: {
  entryId: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const label = useQualityStore((state) => state.labels[entryId]);
  if (!label || label.error) return null;

  const category = label.category?.trim();
  return (
    <span
      data-entry-quality=""
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      onClick={stopCardInteraction}
      onPointerDown={stopCardInteraction}
      onTouchStart={stopCardInteraction}
    >
      <Chip
        size="sm"
        variant="soft"
        color={qualityTone(label.quality)}
        className="h-5 px-2"
      >
        <Chip.Label className="text-[11px] leading-[14px] font-medium tabular-nums">
          {t("entry.quality_score", { score: label.quality })}
        </Chip.Label>
      </Chip>
      {category ? (
        <Chip size="sm" variant="soft" color="default" className="h-5 px-2">
          <Chip.Label className="text-[11px] leading-[14px] font-medium">
            {category}
          </Chip.Label>
        </Chip>
      ) : null}
      {label.isAd ? <WarningChip label={t("entry.quality_ad")} /> : null}
      {label.isClickbait ? (
        <WarningChip label={t("entry.quality_clickbait")} />
      ) : null}
    </span>
  );
}
