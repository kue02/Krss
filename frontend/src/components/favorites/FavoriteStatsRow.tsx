import { useTranslation } from "react-i18next";
import type { ComponentType, ReactNode } from "react";
import {
  Apple,
  Bot,
  Container,
  Globe,
  Grid2x2,
  Monitor,
  Scale,
  Smartphone,
  SquareTerminal,
  Star,
  Terminal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/date-utils";
import type { FavoriteStats } from "@/types/favorites";

interface PlatformMeta {
  label: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
}

/** 平台标识 → 展示名与图标（与宿主/插件约定的确定性标识对齐）。 */
const PLATFORM_META: Record<string, PlatformMeta> = {
  macos: { label: "macOS", icon: Apple },
  mac: { label: "macOS", icon: Apple },
  windows: { label: "Windows", icon: Grid2x2 },
  win: { label: "Windows", icon: Grid2x2 },
  linux: { label: "Linux", icon: Terminal },
  ios: { label: "iOS", icon: Smartphone },
  android: { label: "Android", icon: Bot },
  docker: { label: "Docker", icon: Container },
  web: { label: "Web", icon: Globe },
  cli: { label: "CLI", icon: SquareTerminal },
};

function platformMeta(platform: string): PlatformMeta {
  const trimmed = platform.trim();
  return PLATFORM_META[trimmed.toLowerCase()] ?? { label: trimmed, icon: Monitor };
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
 * 收藏条目紧凑属性行。
 * 上排单行：语言 / 星标 / 更新时间 / 最新版本；
 * 下排标签：协议（带天平图标与浅底）+ 支持平台（带平台图标与浅底），
 * 标签多时只在第二排内部换行，不会把上排主属性挤散。
 * 没有协议与平台信息时保持单行；最新版本是外链，点击阻止冒泡。
 */
export function FavoriteStatsRow({ stats, className }: FavoriteStatsRowProps) {
  const { t } = useTranslation();

  if (!stats) return null;

  const topItems: ReactNode[] = [];
  const bottomItems: ReactNode[] = [];

  if (stats.language?.trim()) {
    topItems.push(
      <span key="language" className="inline-flex min-w-0 items-center gap-1">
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

  if (stats.hasStars) {
    topItems.push(
      <span key="stars" className="inline-flex shrink-0 items-center gap-1 tabular-nums">
        <Star className="size-3 shrink-0 fill-current" aria-hidden />
        {compactNumber.format(stats.stars ?? 0)}
      </span>,
    );
  }

  if (stats.updatedAt) {
    topItems.push(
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
    topItems.push(
      <span key="release" className="min-w-0 shrink truncate">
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

  if (stats.license?.trim()) {
    bottomItems.push(
      <span
        key="license"
        data-license={stats.license.trim()}
        className="inline-flex items-center gap-1 rounded bg-foreground/[0.06] px-1.5 py-px text-[10px] font-medium leading-[1.4] text-foreground/75"
      >
        <Scale className="size-2.5 shrink-0" aria-hidden />
        {stats.license.trim()}
      </span>,
    );
  }

  const platforms = Array.from(
    new Set(
      (stats.platforms ?? [])
        .map((platform) => platformMeta(platform))
        .filter((meta) => meta.label),
    ),
  );
  for (const meta of platforms) {
    const Icon = meta.icon;
    bottomItems.push(
      <span
        key={`platform:${meta.label}`}
        data-platform={meta.label}
        className="inline-flex items-center gap-1 rounded bg-foreground/[0.055] px-1.5 py-px text-[10px] leading-[1.4] text-muted-foreground"
      >
        <Icon className="size-2.5 shrink-0" aria-hidden />
        {meta.label}
      </span>,
    );
  }

  if (bottomItems.length > 0) {
    return (
      <div
        className={cn(
          "space-y-1 text-[11px] leading-[1.45] text-muted-foreground",
          className,
        )}
      >
        {topItems.length > 0 && (
          <div className="flex items-center gap-x-2.5 overflow-hidden whitespace-nowrap">
            {topItems}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">{bottomItems}</div>
      </div>
    );
  }

  if (topItems.length === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] leading-[1.45] text-muted-foreground",
        className,
      )}
    >
      {topItems}
    </div>
  );
}
