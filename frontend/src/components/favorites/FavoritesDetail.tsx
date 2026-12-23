import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button } from "@heroui/react";
import { ExternalLink, FileText, LoaderCircle, Music2, Play, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFavorite, useRemoveFavorite, useUpdateFavoriteKind } from "@/hooks/useFavorites";
import { useUISettingKey } from "@/hooks/useUISettings";
import { showToast } from "@/stores/toast-store";
import { toAbsoluteUrl } from "@/lib/image-proxy";
import { isDirectVideoUrl } from "@/lib/video-embed";
import { BackIcon, BookmarkIcon } from "@/components/ui/icons";
import { Select } from "@/components/ui/select";
import { ArticleIframe, resolveIframeSrc } from "@/components/ui/article-iframe";
import { ArticleVideo } from "@/components/ui/article-video";
import { PluginPanel } from "@/plugins/PluginPanel";
import type { FavoriteItem, FavoriteKind } from "@/types/favorites";
import {
  FAVORITE_KIND_ORDER,
  favoriteKindBadgeClass,
  favoriteKindGradient,
  favoriteSourceGradient,
  favoriteSourceMeta,
  formatFavoriteDate,
} from "./favorites-meta";

interface FavoritesDetailProps {
  favoriteId: string | null;
  onClose: () => void;
  onOpenSources: () => void;
  onBack?: () => void;
  isMobile?: boolean;
}

function isFavoriteKind(value: string): value is FavoriteKind {
  return value === "video" || value === "article" || value === "music" || value === "other";
}

function isBilibiliUrl(url: string): boolean {
  try {
    const host = new URL(url, window.location.origin).hostname.toLowerCase();
    return (
      host === "player.bilibili.com" ||
      host === "bilibili.com" ||
      host.endsWith(".bilibili.com") ||
      host === "b23.tv"
    );
  } catch {
    return false;
  }
}

/**
 * 收藏详情（桌面第三栏 / 移动端滑出页）。
 *
 * 按内容形态（kind）呈现：视频直接内嵌播放器、音乐显示音乐卡、文章/其他显示图文版式；
 * 形态同步时自动识别，也可在元信息行里手动标注（自动 → 视频 / 文章 / 音乐 / 其他）。
 * 详情底部挂 entry.detail.footer 插件面板，评论类插件按原站 URL 命中后就能作用在收藏上。
 */
export function FavoritesDetail({
  favoriteId,
  onClose,
  onOpenSources,
  onBack,
  isMobile,
}: FavoritesDetailProps) {
  const { t } = useTranslation();
  const { data: item, isLoading, isError } = useFavorite(favoriteId);
  const removeMutation = useRemoveFavorite();
  const kindMutation = useUpdateFavoriteKind();
  const extraHosts = useUISettingKey("iframeVideoHosts") ?? [];
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleRemove = async () => {
    if (!item) return;
    setConfirmOpen(false);
    try {
      await removeMutation.mutateAsync(item.id);
      showToast(t("favorites.removed"));
      onClose();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t("favorites.remove_failed"),
      );
    }
  };

  const handleKindChange = async (next: string) => {
    if (!item) return;
    const value: FavoriteKind | "auto" =
      next === "auto" ? "auto" : isFavoriteKind(next) ? next : "other";
    try {
      await kindMutation.mutateAsync({ id: item.id, kind: value });
      showToast(t("favorites.kind_updated"));
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t("favorites.kind_update_failed"),
      );
    }
  };

  if (!favoriteId) {
    return (
      <div className="flex h-full items-center justify-center bg-background px-6">
        <div className="flex max-w-xs flex-col items-center gap-3 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-secondary/60 text-muted-foreground">
            <BookmarkIcon className="size-6" />
          </div>
          <div className="text-sm font-medium">{t("favorites.select_item")}</div>
          <div className="text-xs leading-relaxed text-muted-foreground">
            {t("favorites.select_item_desc")}
          </div>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-background text-muted-foreground">
        <LoaderCircle className="size-5 animate-spin" />
      </div>
    );
  }

  if (isError || !item) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <div className="text-sm text-muted-foreground">
          {t("favorites.not_found")}
        </div>
        {onBack ? (
          <Button size="sm" variant="secondary" onPress={onBack}>
            {t("actions.back")}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onPress={onClose}>
            {t("actions.close")}
          </Button>
        )}
      </div>
    );
  }

  const meta = favoriteSourceMeta[item.source];
  const savedLabel = formatFavoriteDate(item.savedAt);
  const publishedLabel = formatFavoriteDate(item.publishedAt);
  const kind: FavoriteKind = item.kind ?? "other";
  const kindLabel = t(`favorites.kind_${kind}`);
  const isBilibili = isBilibiliUrl(item.url);
  const directSrc =
    kind === "video" && isDirectVideoUrl(item.url)
      ? toAbsoluteUrl(item.url, undefined)
      : null;
  const iframeSrc =
    kind === "video" && !directSrc
      ? resolveIframeSrc(item.url, extraHosts, { bilibiliPlayer: "external" })
      : null;
  const kindOptions = [
    { value: "auto", label: t("favorites.kind_auto") },
    ...FAVORITE_KIND_ORDER.map((value) => ({
      value,
      label: t(`favorites.kind_${value}`),
    })),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        className={cn(
          "flex h-14 shrink-0 items-center gap-2 border-b border-border/45 bg-background/88 px-3 backdrop-blur-xl",
          isMobile && "h-auto min-h-14 pt-[env(safe-area-inset-top)]",
        )}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label={t("actions.back")}
            className="-ml-1 flex size-10 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-item-hover"
          >
            <BackIcon className="size-4" />
          </button>
        )}
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">
          {t("favorites.detail_title")}
        </div>
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-item-hover"
        >
          <ExternalLink className="size-3.5" />
          <span>{t("favorites.open_original")}</span>
        </a>
        <Button
          size="sm"
          variant="danger-soft"
          isDisabled={removeMutation.isPending}
          onPress={() => setConfirmOpen(true)}
          className="h-8 shrink-0 rounded-full px-2.5 text-xs"
        >
          {removeMutation.isPending ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="size-3.5" />
          )}
          <span>{t("favorites.unbookmark")}</span>
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <article className="mx-auto w-full max-w-3xl px-5 py-5 sm:px-7">
          <FavoriteKindMedia
            item={item}
            kind={kind}
            kindLabel={kindLabel}
            directSrc={directSrc}
            iframeSrc={iframeSrc}
            isBilibili={isBilibili}
          />

          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "rounded px-1.5 py-0.5 font-medium",
                meta.badgeClass,
              )}
            >
              {meta.label}
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium",
                favoriteKindBadgeClass[kind],
              )}
            >
              {kind === "video" ? (
                <Play className="size-3 fill-current" />
              ) : kind === "music" ? (
                <Music2 className="size-3" />
              ) : kind === "article" ? (
                <FileText className="size-3" />
              ) : (
                <BookmarkIcon className="size-3" />
              )}
              {kindLabel}
            </span>
            {item.folder && (
              <span className="rounded bg-secondary/70 px-1.5 py-0.5">
                {t("favorites.folder_label", { name: item.folder })}
              </span>
            )}
            {savedLabel && (
              <span>{t("favorites.saved_at", { date: savedLabel })}</span>
            )}
            {publishedLabel && (
              <span>· {t("favorites.published_at", { date: publishedLabel })}</span>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">{t("favorites.kind_label")}</span>
            <Select
              value={item.kindSource === "manual" ? item.kind : "auto"}
              onChange={(value) => void handleKindChange(value)}
              options={kindOptions}
              disabled={kindMutation.isPending}
              ariaLabel={t("favorites.kind_label")}
              className="w-28"
            />
            <span className="text-[0.6875rem] text-muted-foreground/80">
              {item.kindSource === "manual"
                ? t("favorites.kind_source_manual")
                : t("favorites.kind_source_auto")}
            </span>
          </div>

          <h1 className="mt-3 text-xl font-bold leading-snug tracking-tight text-foreground">
            {item.title || item.url}
          </h1>

          {item.author && (
            <div className="mt-2 text-sm text-muted-foreground">
              {item.authorUrl ? (
                <a
                  href={item.authorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-foreground hover:underline"
                >
                  {item.author}
                </a>
              ) : (
                item.author
              )}
            </div>
          )}

          {item.summary ? (
            <p className="mt-4 whitespace-pre-wrap break-words text-[0.9375rem] leading-7 text-foreground/85">
              {item.summary}
            </p>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">
              {t("favorites.no_summary")}
            </p>
          )}

          <div className="mt-8 rounded-xl border border-border/60 bg-secondary/30 p-4">
            <div className="text-sm text-muted-foreground">
              {t("favorites.origin_hint", { source: meta.label })}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                <ExternalLink className="size-3.5" />
                {t("favorites.open_original")}
              </a>
              {!onOpenSources ? null : (
                <Button size="sm" variant="secondary" onPress={onOpenSources}>
                  {t("favorites.manage_sources")}
                </Button>
              )}
            </div>
          </div>

          {/* 插件面板：评论类插件按原站 URL 命中，收藏里的视频/文章同样能看评论。 */}
          <PluginPanel
            surface="entry.detail.footer"
            entry={{
              id: `favorite:${item.id}`,
              title: item.title,
              url: item.url,
            }}
          />
        </article>
      </div>

      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={confirmOpen}
          onOpenChange={(next) => !next && setConfirmOpen(false)}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-md">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("favorites.unbookmark_confirm_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="text-sm text-muted-foreground">
                  {t("favorites.unbookmark_confirm_desc")}
                </div>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setConfirmOpen(false)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onPress={() => void handleRemove()}
                >
                  {t("favorites.unbookmark")}
                </Button>
              </AlertDialog.Footer>
              <AlertDialog.CloseTrigger />
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </div>
  );
}

/** 按内容形态渲染详情顶部：视频播放器 / 音乐卡 / 图文封面。 */
function FavoriteKindMedia({
  item,
  kind,
  kindLabel,
  directSrc,
  iframeSrc,
  isBilibili,
}: {
  item: FavoriteItem;
  kind: FavoriteKind;
  kindLabel: string;
  directSrc: string | null;
  iframeSrc: string | null;
  isBilibili: boolean;
}) {
  const { t } = useTranslation();

  if (kind === "video") {
    if (directSrc) {
      return (
        <div className="mb-5 overflow-hidden rounded-2xl">
          <ArticleVideo
            src={directSrc}
            poster={item.coverUrl}
            showSource={false}
            className="my-0"
          />
        </div>
      );
    }
    if (iframeSrc) {
      return (
        <div className="mb-5 overflow-hidden rounded-2xl">
          <ArticleIframe
            src={item.url}
            bilibiliPlayer="external"
            allowPopups={!isBilibili}
            className="my-0"
          />
        </div>
      );
    }
    return <FavoriteCover item={item} kind={kind} />;
  }

  if (kind === "music") {
    return (
      <div
        className={cn(
          "mb-5 flex items-center gap-4 overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br p-4",
          favoriteKindGradient.music,
        )}
      >
        <div className="relative size-20 shrink-0 overflow-hidden rounded-xl bg-secondary/70">
          {item.coverUrl ? (
            <img
              src={item.coverUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="size-full object-cover"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-emerald-600 dark:text-emerald-300">
              <Music2 className="size-8" />
            </div>
          )}
          <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-black/55 text-white">
            <Music2 className="size-3" />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[0.6875rem] font-medium text-muted-foreground">
            {t("favorites.music_card_label")} · {kindLabel}
          </div>
          <div className="mt-1 line-clamp-2 text-sm font-semibold leading-snug">
            {item.title || item.url}
          </div>
          {item.author && (
            <div className="mt-1 truncate text-xs text-muted-foreground">
              {item.author}
            </div>
          )}
        </div>
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >
          <ExternalLink className="size-3.5" />
          {t("favorites.listen_original")}
        </a>
      </div>
    );
  }

  return <FavoriteCover item={item} kind={kind} />;
}

/** 图文/其他/无法内嵌的视频：封面或形态渐变占位。 */
function FavoriteCover({ item, kind }: { item: FavoriteItem; kind: FavoriteKind }) {
  if (item.coverUrl) {
    return (
      <div className="mb-5 overflow-hidden rounded-2xl bg-secondary/60">
        <img
          src={item.coverUrl}
          alt=""
          referrerPolicy="no-referrer"
          className="max-h-[320px] w-full object-cover"
        />
      </div>
    );
  }
  const Icon =
    kind === "video" ? Play : kind === "article" ? FileText : kind === "music" ? Music2 : BookmarkIcon;
  return (
    <div
      className={cn(
        "mb-5 flex h-24 items-center justify-center rounded-2xl bg-gradient-to-br text-muted-foreground",
        favoriteSourceGradient(item.source),
        favoriteKindGradient[kind],
      )}
    >
      <Icon className="size-7 opacity-50" />
    </div>
  );
}
