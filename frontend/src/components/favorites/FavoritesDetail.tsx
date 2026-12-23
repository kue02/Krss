import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button } from "@heroui/react";
import { ExternalLink, FileText, LoaderCircle, Music2, Play, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFavorite, useRemoveFavorite, useUpdateFavoriteKind } from "@/hooks/useFavorites";
import { showToast } from "@/stores/toast-store";
import { BackIcon, BookmarkIcon } from "@/components/ui/icons";
import { Select } from "@/components/ui/select";
import type { FavoriteKind } from "@/types/favorites";
import {
  FAVORITE_KIND_ORDER,
  favoriteKindBadgeClass,
  favoriteSourceMeta,
  formatFavoriteDate,
} from "./favorites-meta";
import {
  FavoriteArticleView,
  FavoriteMusicView,
  FavoriteOtherView,
  FavoriteVideoView,
} from "./FavoriteViews";

interface FavoritesDetailProps {
  favoriteId: string | null;
  onClose: () => void;
  onBack?: () => void;
  isMobile?: boolean;
}

function isFavoriteKind(value: string): value is FavoriteKind {
  return value === "video" || value === "article" || value === "music" || value === "other";
}

/**
 * 收藏详情（桌面第三栏 / 移动端滑出页）。
 *
 * 按内容形态（kind）复用现有视图来加载内容本体，不再把用户赶去原站：
 * - 视频 → 视频视图（应用内 B站原生播放器 / 内嵌播放器 / 直链播放器）；
 * - 音乐 → 播客视图（封面 + 播客播放器面板）；
 * - 文章 → 正文阅读视图（按需抓取全文，ArticleProse 排版）；
 * - 其他 → 社交/图文卡片式展示。
 * 各视图底部统一挂 entry.detail.footer 插件面板，评论类插件按原站 URL 命中。
 */
export function FavoritesDetail({
  favoriteId,
  onClose,
  onBack,
  isMobile,
}: FavoritesDetailProps) {
  const { t } = useTranslation();
  const { data: item, isLoading, isError } = useFavorite(favoriteId);
  const removeMutation = useRemoveFavorite();
  const kindMutation = useUpdateFavoriteKind();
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
  const kindOptions = [
    { value: "auto", label: t("favorites.kind_auto") },
    ...FAVORITE_KIND_ORDER.map((value) => ({
      value,
      label: t(`favorites.kind_${value}`),
    })),
  ];

  const kindView =
    kind === "video" ? (
      <FavoriteVideoView item={item} />
    ) : kind === "music" ? (
      <FavoriteMusicView item={item} />
    ) : kind === "article" ? (
      <FavoriteArticleView item={item} />
    ) : (
      <FavoriteOtherView item={item} />
    );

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
        <div className="mx-auto w-full max-w-3xl px-5 pt-5 sm:px-7">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("rounded px-1.5 py-0.5 font-medium", meta.badgeClass)}>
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
            {item.author && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <span className="text-muted-foreground/40">·</span>
                {item.authorUrl ? (
                  <a
                    href={item.authorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate hover:text-foreground hover:underline"
                  >
                    {item.author}
                  </a>
                ) : (
                  <span className="truncate">{item.author}</span>
                )}
              </span>
            )}
            {savedLabel && (
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground/40">·</span>
                <span>{t("favorites.saved_at", { date: savedLabel })}</span>
              </span>
            )}
            {publishedLabel && (
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground/40">·</span>
                <span>{t("favorites.published_at", { date: publishedLabel })}</span>
              </span>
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
        </div>

        {kindView}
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
