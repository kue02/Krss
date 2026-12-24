import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Images, Play } from "lucide-react";
import { Chip } from "@heroui/react";
import { cn } from "@/lib/utils";
import { useIsR18 } from "@/hooks/useIsR18";
import { R18Blur } from "@/components/r18/R18Blur";
import { apiUrl } from "@/lib/server-url";
import { useAuthedImageUrl } from "@/lib/use-authed-image";
import { getEntryImages } from "@/lib/extract-images";
import { getProxiedImageUrl } from "@/lib/image-proxy";
import { isVideoThumbnail } from "@/lib/media-utils";
import { formatRelativeTime } from "@/lib/date-utils";
import {
  useLightboxStore,
  type LightboxGalleryItem,
} from "@/stores/lightbox-store";
import {
  useImageDimension,
  useImageDimensionsStore,
  useImageFailed,
} from "@/stores/image-dimensions-store";
import { FeedIcon } from "@/components/ui/feed-icon";
import { AuthedImage } from "@/components/ui/authed-image";
import { useEntrySourceJump } from "@/components/entry-list/entry-source-jump";
import { MachineTranslatedBadge } from "@/components/entry-list/machine-translated-badge";
import { useTranslationStore } from "@/stores/translation-store";
import { useAISettings } from "@/hooks/useAISettings";
import type { Entry, Feed } from "@/types/api";

interface PictureItemProps {
  entry: Entry;
  feed?: Feed;
  /** 网格模式：强制 1:1 正方格（图片视图设置里的「网格」） */
  square?: boolean;
  /** 图片视图里已加载的整条画廊：交给灯箱做「同条目内切图 → 切到头跳下一条目」 */
  gallery?: LightboxGalleryItem[];
  /** 52-4：点格子底部的「源名 / 图标」→ 第一栏选中该订阅（与文章卡片同一行为） */
  onSelectFeedFromEntry?: (feedId: string) => void;
  /**
   * 「多图叠加」关闭时，这一格展示的是条目里的某张原图（未代理）；
   * 缺省 = entry.thumbnailUrl（叠加开启时的封面图）。
   */
  imageUrl?: string;
  /** 这一格对应的图片在条目图集里的下标（点开灯箱从这张开始，缺省 0） */
  imageIndex?: number;
  /**
   * 「多图叠加」开启且条目有多图时 = 条目图片总数（> 1）：
   * 卡片渲染成照片一摞的叠层效果 + 右上角张数角标。
   */
  stackCount?: number;
}

// Default 3:4 vertical aspect ratio for uncached images
const DEFAULT_RATIO = 3 / 4;
export const PictureItem = memo(function PictureItem({
  entry,
  feed,
  square = false,
  gallery,
  onSelectFeedFromEntry,
  imageUrl,
  imageIndex = 0,
  stackCount,
}: PictureItemProps) {
  const { t } = useTranslation();
  const openLightbox = useLightboxStore((state) => state.open);
  const setDimension = useImageDimensionsStore((state) => state.setDimension);
  const markFailed = useImageDimensionsStore((state) => state.markFailed);

  // 这一格展示的图：缺省是封面缩略图；多图叠加关闭时由父组件按图片铺开逐格传入
  const imageSrc = imageUrl ?? entry.thumbnailUrl;
  // Get cached dimension from store
  const cachedDimension = useImageDimension(imageSrc);
  const isFailed = useImageFailed(imageSrc);
  // 网格模式一律 1:1（等高正方格），瀑布流模式用缓存的真实比例
  const aspectRatio = square ? 1 : (cachedDimension?.ratio ?? DEFAULT_RATIO);
  const isVideo = isVideoThumbnail(imageSrc);
  const authedThumbnail = useAuthedImageUrl(
    imageSrc ? getProxiedImageUrl(imageSrc, entry.url ?? undefined) : undefined,
  );

  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [iconError, setIconError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  // 按「哪张图加载完了」记状态：同一格子复用成别的图片时自动回到未加载态
  const imageLoaded = Boolean(imageSrc) && loadedSrc === imageSrc;

  const showIcon = feed?.iconPath && !iconError;
  /* 52-4：底部来源行的图标 + 源名可点（行为与文章卡片同一份） */
  const { sourceProps } = useEntrySourceJump(feed, onSelectFeedFromEntry);
  const r18 = useIsR18(entry.feedId);

  /**
   * 条目的全部图片（代理后的 URL，顺序与灯箱一致）。
   * 点击开灯箱、多图叠加的背面叠层都从这里取。
   */
  const entryImages = useMemo(
    () =>
      getEntryImages(entry.thumbnailUrl, entry.content, entry.url ?? undefined),
    [entry.thumbnailUrl, entry.content, entry.url],
  );
  const stacked = Boolean(stackCount && stackCount > 1);
  const stackTotal = stacked ? (stackCount ?? 0) : 0;
  /**
   * 背面叠层最多露两张（第 2、3 张图）。
   * R18 保护时不放真实图片（避免未模糊的图层泄漏内容），只露纯色卡边。
   */
  const stackLayerImages = stacked
    ? [entryImages[1], entryImages[2]].map((src) => (r18 ? undefined : src))
    : [];

  /**
   * 标题译文：与列表卡片同一套读法（`EntryListItem.tsx:417` 范式）：
   * 目标语言取 AI 设置的摘要语言；有译文标题就用译文，否则回退原文。
   * 这里只读 store、不主动翻译 —— 主动翻译由 PictureMasonry 挂的 `useListTitleTranslations` 负责。
   */
  const { data: aiSettings } = useAISettings();
  const targetLanguage = aiSettings?.summaryLanguage ?? "zh-CN";
  const translation = useTranslationStore((state) =>
    targetLanguage
      ? (state.getTranslation(entry.id, targetLanguage) ??
        state.getTranslation(entry.id, targetLanguage, true))
      : undefined,
  );
  const translationStatus = useTranslationStore((state) =>
    targetLanguage ? state.getStatus?.(entry.id, targetLanguage) : undefined,
  );
  const displayTitle = translation?.title ?? entry.title;
  // 摘要徽章只在「确实已翻好」时展示（列表槽 = 标题 + 摘要，故用 summary 变体）
  const summaryBadgeState = translationStatus?.summary?.state;

  /**
   * 缓存命中的图片不会再触发 onLoad（浏览器直接给 complete=true），
   * 于是真实宽高永远没被记录 → 所有格子都退回默认 3:4 → 瀑布流看着「一样高」。
   * 挂载时补记一次，保证「缓存图」也参与不规则排布（2026-09-17 用户反馈）。
   */
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !imageSrc) return;
    if (img.complete && img.naturalWidth && img.naturalHeight) {
      setDimension(imageSrc, img.naturalWidth, img.naturalHeight);
      setLoadedSrc(imageSrc);
    }
  }, [setDimension, imageSrc]);

  const handleImageLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const img = e.currentTarget;
      if (img.naturalWidth && img.naturalHeight && imageSrc) {
        // Save dimensions to store (which also persists to IndexedDB)
        setDimension(imageSrc, img.naturalWidth, img.naturalHeight);
        setLoadedSrc(imageSrc);
      }
    },
    [imageSrc, setDimension],
  );

  const handleClick = useCallback(() => {
    // Open lightbox (for both image and video)
    // Note: markAsRead is handled inside Lightbox to avoid race condition
    // when unreadOnly filter is enabled (item would disappear before lightbox opens)
    if (entryImages.length > 0) {
      const start = Math.min(Math.max(0, imageIndex), entryImages.length - 1);
      openLightbox(entry, feed, entryImages, start, gallery);
    }
  }, [entry, feed, gallery, openLightbox, entryImages, imageIndex]);

  const publishedAt = entry.publishedAt
    ? formatRelativeTime(entry.publishedAt, t)
    : null;

  if (!imageSrc || isFailed) {
    return null;
  }

  return (
    <div className="p-1 sm:p-1.5">
      <div
        className={cn(
          "group relative cursor-pointer",
          // 叠层从主卡片底下探出来：给外层留出两张背层的位置
          stacked && "pb-3",
        )}
        onClick={handleClick}
        data-testid="picture-item"
        data-stack-count={stacked ? stackTotal : undefined}
      >
        {stacked && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-0"
          >
            {/* 第 3 张起的最底层：更窄、探得更低 */}
            {stackTotal >= 3 && (
              <div
                data-testid="picture-stack-layer"
                className="absolute inset-x-4 bottom-0 top-4 overflow-hidden bg-secondary shadow-sm transition-transform duration-200 ease-out group-hover:translate-y-1 motion-reduce:transition-none"
              >
                {stackLayerImages[1] && (
                  <AuthedImage
                    src={stackLayerImages[1]}
                    alt=""
                    draggable={false}
                    loading="lazy"
                    data-testid="picture-stack-layer-image"
                    className="size-full object-cover opacity-80"
                  />
                )}
              </div>
            )}
            {/* 第 2 张的背层：紧贴主卡片下方 */}
            <div
              data-testid="picture-stack-layer"
              className="absolute inset-x-2 bottom-1 top-2 overflow-hidden bg-secondary shadow-sm transition-transform duration-200 ease-out group-hover:translate-y-0.5 motion-reduce:transition-none"
            >
              {stackLayerImages[0] && (
                <AuthedImage
                  src={stackLayerImages[0]}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  data-testid="picture-stack-layer-image"
                  className="size-full object-cover opacity-90"
                />
              )}
            </div>
          </div>
        )}
        <div className="relative z-10 overflow-hidden bg-card shadow-sm transition-shadow hover:shadow-md">
          <R18Blur active={r18}>
          {/* Image container with aspect ratio */}
          <div
            className="relative overflow-hidden bg-secondary"
            style={{ aspectRatio }}
          >
            <img
              ref={imgRef}
              src={authedThumbnail}
              alt={entry.title || ""}
              className={cn(
                "size-full object-cover transition-opacity duration-300",
                imageLoaded ? "opacity-100" : "opacity-0",
              )}
              loading="lazy"
              onLoad={handleImageLoad}
              onError={() => imageSrc && markFailed(imageSrc)}
            />
            {!imageLoaded && (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="size-6 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-muted-foreground/60" />
              </div>
            )}
            {/* 多图叠加：张数角标（点击整卡后进灯箱左右切换） */}
            {stacked && (
              <Chip
                size="sm"
                variant="tertiary"
                data-testid="picture-stack-badge"
                className="pointer-events-none absolute right-2 top-2 z-10 gap-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm [--chip-bg:rgba(0,0,0,0.6)]"
              >
                <Images className="size-3" aria-hidden />
                <Chip.Label className="px-0 tabular-nums">{stackTotal}</Chip.Label>
              </Chip>
            )}
            {/* Video play icon overlay */}
            {isVideo && imageLoaded && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Play className="size-12 fill-white text-white drop-shadow-lg" />
              </div>
            )}

            {/*
              译文优先的标题遮罩：绝对定位覆盖在图片底部，**不占布局高度**——
              格子高度完全由外层 aspectRatio 决定，加这一层不会把格子撑高（瀑布流很敏感）。
              - pointer-events-none：点击穿透到外层 handleClick，仍能打开灯箱；
              - line-clamp-2 + text-xs：长标题最多两行不溢出；
              - 深色渐变底 + 白字：避免在图片上读不清（不用 text-foreground）；
              - 空标题不渲染，不留空占位。
            */}
            {displayTitle && (
              <div
                data-testid="picture-item-title"
                className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2 text-xs text-white"
              >
                <div className="flex items-start gap-1">
                  <span className="line-clamp-2 flex-1">{displayTitle}</span>
                  {summaryBadgeState === "done" && (
                    <span className="mt-0.5 inline-flex shrink-0 items-center rounded bg-black/40 px-1">
                      <MachineTranslatedBadge
                        state="done"
                        service={translationStatus?.summary?.service}
                        provider={translationStatus?.summary?.provider}
                        model={translationStatus?.summary?.model}
                        variant="summary"
                        className="text-white/80"
                      />
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex h-10 items-center px-2 text-xs text-muted-foreground">
            {/* Unread indicator */}
            <div
              className={cn(
                "mr-1.5 size-1.5 shrink-0 rounded-full bg-orange-500 transition-all duration-200",
                entry.read && "mr-0 w-0",
              )}
            />
            {showIcon ? (
              <img
                src={apiUrl(`/icons/${feed.iconPath}`)}
                alt=""
                {...sourceProps}
                className={cn(
                  "mr-1.5 size-4 shrink-0 rounded-[var(--ui-icon-radius,4px)] object-contain",
                  sourceProps?.className,
                )}
                onError={() => setIconError(true)}
              />
            ) : (
              <span
                {...sourceProps}
                className={cn(
                  "mr-1.5 flex size-4 shrink-0 items-center justify-center",
                  sourceProps?.className,
                )}
              >
                <FeedIcon className="size-4 text-muted-foreground/50" />
              </span>
            )}
            <span
              {...sourceProps}
              className={cn("truncate", sourceProps?.className)}
            >
              {feed?.title || t("entry.unknown_feed")}
            </span>
            {publishedAt && (
              <>
                <span className="mx-1.5 text-muted-foreground/50">·</span>
                <span className="shrink-0">{publishedAt}</span>
              </>
            )}
          </div>
          </R18Blur>
        </div>
      </div>
    </div>
  );
});