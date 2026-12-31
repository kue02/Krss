import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/date-utils";
import type { FavoriteStats } from "@/types/favorites";

/** 平台标识 → 展示名（与宿主/插件约定的确定性标识对齐）。 */
const PLATFORM_LABELS: Record<string, string> = {
  macos: "macOS",
  mac: "macOS",
  windows: "Windows",
  win: "Windows",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
  docker: "Docker",
  web: "Web",
  cli: "CLI",
};

function platformLabel(platform: string): string {
  const key = platform.trim().toLowerCase();
  return PLATFORM_LABELS[key] ?? platform.trim();
}

/** 星标数缩写（1.2k / 3.4k）。 */
const compactNumber = new Intl.NumberFormat("zh-CN", {
  notation: "compact",
  maximumFractionDigits: 1,
});

interface FavoriteStatsRowProps {
  stats?: FavoriteStats;
  className?: string;
}

/**
 * 收藏条目紧凑属性行：语言 · 星标 · 协议 · 更新时间 · 最新版本。
 * 没有 stats 或字段全空时不渲染；各项缺失即不占位，移动端 flex-wrap 不溢出。
 * 最新版本是外链，点击阻止冒泡，避免触发卡片打开。
 */
export function FavoriteStatsRow({ stats, className }: FavoriteStatsRowProps) {
  const { t } = useTranslation();

  if (!stats) return null;

  const items: ReactNode[] = [];

  if (stats.language?.trim()) {
    items.push(
      <span key="language" className="inline-flex items-center gap-1">
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{
            backgroundColor: stats.languageColor?.trim()
              ? stats.languageColor
              : "currentColor",
            opacity: stats.languageColor?.trim() ? 1 : 0.6,
          }}
        />
        <span className="truncate">{stats.language}</span>
      </span>,
    );
  }

  const platforms = Array.from(
    new Set(
      (stats.platforms ?? [])
        .map((platform) => platformLabel(platform))
        .filter(Boolean),
    ),
  );
  if (platforms.length > 0) {
    items.push(
      <span
        key="platforms"
        className="inline-flex flex-wrap items-center gap-1"
        aria-label={t("favorites.stats_platforms")}
      >
        {platforms.map((label) => (
          <span
            key={label}
            className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-foreground/80"
          >
            {label}
          </span>
        ))}
      </span>,
    );
  }

  if (stats.hasStars) {
    items.push(
      <span key="stars" className="inline-flex items-center gap-1 tabular-nums">
        <Star className="size-3 shrink-0 fill-current" aria-hidden />
        {compactNumber.format(stats.stars ?? 0)}
      </span>,
    );
  }

  if (stats.license?.trim()) {
    items.push(
      <span key="license" className="truncate">
        {stats.license}
      </span>,
    );
  }

  if (stats.updatedAt) {
    items.push(
      <span
        key="updated"
        className="inline-flex shrink-0 items-center gap-1"
        title={new Date(stats.updatedAt).toLocaleString()}
      >
        {t("favorites.stats_updated", {
          time: formatRelativeTime(stats.updatedAt, t),
        })}
      </span>,
    );
  }

  if (stats.latestRelease?.trim()) {
    const releaseNode = (
      <span className="inline-flex items-center gap-1">
        {stats.latestRelease}
      </span>
    );
    items.push(
      <span key="release" className="shrink-0">
        {stats.latestReleaseUrl ? (
          <a
            href={stats.latestReleaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="underline-offset-2 hover:underline"
          >
            {releaseNode}
          </a>
        ) : (
          releaseNode
        )}
      </span>,
    );
  }

  if (items.length === 0) return null;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground",
        className,
      )}
    >
      {items}
    </div>
  );
}
