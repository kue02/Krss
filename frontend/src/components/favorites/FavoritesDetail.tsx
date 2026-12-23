import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button } from "@heroui/react";
import { ExternalLink, LoaderCircle, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFavorite, useRemoveFavorite } from "@/hooks/useFavorites";
import { showToast } from "@/stores/toast-store";
import { BackIcon, BookmarkIcon } from "@/components/ui/icons";
import {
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

/**
 * 收藏详情（桌面第三栏 / 移动端滑出页）。
 *
 * 只读展示：标题、封面、摘要、来源、作者、收藏夹、收藏/发布时间；
 * 两个动作：打开原站、取消收藏（先回原平台取消成功再删本地）。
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
          {item.coverUrl ? (
            <div className="mb-5 overflow-hidden rounded-2xl bg-secondary/60">
              <img
                src={item.coverUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="max-h-[320px] w-full object-cover"
              />
            </div>
          ) : (
            <div
              className={cn(
                "mb-5 flex h-24 items-center justify-center rounded-2xl bg-gradient-to-br text-muted-foreground",
                favoriteSourceGradient(item.source),
              )}
            >
              <BookmarkIcon className="size-7 opacity-50" />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "rounded px-1.5 py-0.5 font-medium",
                meta.badgeClass,
              )}
            >
              {meta.label}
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