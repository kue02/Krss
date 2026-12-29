import { useTranslation } from "react-i18next";
import { isSafeUrl } from "@/lib/url";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ExternalLinkIcon } from "./comments-icons";

const SORT_LABEL_KEY: Record<string, string> = {
  hot: "comments.sort_hot",
  new: "comments.sort_new",
};

interface CommentHeaderProps {
  total?: number;
  providerLabel?: string;
  sorts: string[];
  activeSort: string;
  onSortChange: (sort: string) => void;
  entryUrl?: string;
}

export function CommentHeader({
  total,
  providerLabel,
  sorts,
  activeSort,
  onSortChange,
  entryUrl,
}: CommentHeaderProps) {
  const { t, i18n } = useTranslation();
  const visibleSorts = sorts.filter((sort) => sort === "hot" || sort === "new");
  const countLabel =
    typeof total === "number" && total > 0
      ? new Intl.NumberFormat(i18n?.language || "zh-CN").format(total)
      : undefined;
  const originalSafe = entryUrl && isSafeUrl(entryUrl) ? entryUrl : undefined;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 className="text-base font-semibold text-foreground">
        {countLabel ? t("comments.title_with_count", { count: countLabel }) : t("comments.title")}
        {providerLabel ? (
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {providerLabel}
          </span>
        ) : null}
      </h2>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {visibleSorts.length > 1 && (
          <SegmentedControl
            value={activeSort}
            onValueChange={onSortChange}
            ariaLabel={t("comments.title")}
            options={visibleSorts.map((sort) => ({
              value: sort,
              label: t(SORT_LABEL_KEY[sort] ?? "comments.sort_hot"),
            }))}
          />
        )}
        {originalSafe && (
          <a
            href={originalSafe}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("comments.view_original_aria")}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3.5" />
            {t("comments.view_original")}
          </a>
        )}
      </div>
    </div>
  );
}
