import { getProxiedImageUrl, toAbsoluteUrl } from "./image-proxy";
import { isSafeUrl } from "./url";

/**
 * Extract image URLs from HTML content.
 * Filters out data URIs and returns unique URLs.
 */
export function extractImagesFromHtml(html: string): string[] {
  if (!html) return [];

  const doc = new DOMParser().parseFromString(html, "text/html");
  const imgs = doc.querySelectorAll("img");

  const urls = new Set<string>();

  for (const img of imgs) {
    const src =
      img.src ||
      img.getAttribute("data-src") ||
      img.getAttribute("data-lazy-src");
    if (src && !src.startsWith("data:") && isSafeUrl(src)) {
      urls.add(src);
    }
  }

  return Array.from(urls);
}

/** 常见图床缩放/格式参数：同一张图的这些变体算同一张 */
const SIZE_QUERY_KEYS = new Set([
  "w",
  "width",
  "h",
  "height",
  "size",
  "quality",
  "q",
  "format",
  "fit",
  "crop",
  "resize",
  "auto",
  "dpr",
  "imageview2",
  "x-oss-process",
  "imwidth",
  "imheight",
  "imquality",
]);

/** 只影响格式/编码、不代表缩放变体的参数（如 ?format=jpg） */
const FORMAT_ONLY_QUERY_KEYS = new Set(["format"]);

/** `name=orig|original` 是原图标记：不进身份 key，也不算缩放 */
const ORIGINAL_NAME_VALUES = /^(orig|original)$/i;

/** `name=` 仅在这些取值下视为尺寸变体（Twitter/pbs 图床：small/medium/large） */
const SIZE_NAME_VALUES =
  /^(small|medium|large|thumb|thumbnail|tiny|mini|normal|\d+x\d+)$/i;

interface ImageIdentity {
  /** 同一张图（忽略协议、缩放参数、路径尺寸后缀）的身份 */
  key: string;
  /** 这个地址是否带缩放标记（尺寸参数 / 路径后缀） */
  resized: boolean;
}

/**
 * 给图片算一个「身份」：忽略协议、缩放查询参数、`-300x200` 这类路径尺寸后缀；
 * 同时标出它是不是缩放变体（原图优先逻辑用）。
 */
function analyzeImageIdentity(
  rawUrl: string,
  articleUrl?: string,
): ImageIdentity {
  const absolute = toAbsoluteUrl(rawUrl, articleUrl) ?? rawUrl;
  try {
    const parsed = new URL(absolute);
    let resized = false;

    let pathname = parsed.pathname;
    const strippedPath = pathname.replace(
      /[-_]\d{1,4}x\d{1,4}(\.[A-Za-z0-9]+)$/,
      "$1",
    );
    if (strippedPath !== pathname) {
      pathname = strippedPath;
      resized = true;
    }

    const keptParams: [string, string][] = [];
    parsed.searchParams.forEach((value, key) => {
      const lowerKey = key.toLowerCase();
      if (SIZE_QUERY_KEYS.has(lowerKey)) {
        if (!FORMAT_ONLY_QUERY_KEYS.has(lowerKey)) {
          resized = true;
        }
        return;
      }
      if (lowerKey === "name") {
        if (ORIGINAL_NAME_VALUES.test(value)) return;
        if (SIZE_NAME_VALUES.test(value)) {
          resized = true;
          return;
        }
      }
      keptParams.push([lowerKey, value]);
    });
    keptParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    const query = keptParams.length
      ? `?${new URLSearchParams(keptParams).toString()}`
      : "";
    const port = parsed.port ? `:${parsed.port}` : "";
    return {
      key: `${parsed.hostname.toLowerCase()}${port}${pathname}${query}`,
      resized,
    };
  } catch {
    return { key: `raw:${absolute}`, resized: false };
  }
}

export interface EntryImageSourceVariants {
  /** 缩略图优先（基线顺序）：封面 / 文章行 / 悬停列表等场景用，不改其它视图取图行为 */
  thumbnailFirst: string[];
  /** 同一张图有原图变体时取原图（占位顺序不变）：灯箱画廊 / 逐张展开用 */
  preferOriginal: string[];
}

/**
 * 条目的原始图片地址（不经过代理）的两套视图：
 * thumbnailUrl 排第一，随后是正文里的图片（按出现顺序）。
 *
 * 去重规则：
 * - 代理后等价的地址（相对路径 / 协议相对 / 绝对地址）算同一张，恢复
 *   基线 `getEntryImages` 的代理后去重行为；
 * - 明显是尺寸变体的同一张图（如缩略图 `photo-300.jpg` 与正文 `photo.jpg`、
 *   `?name=small` 与 `?name=orig`）只算一张，避免单图条目被误判成多图；
 * - `thumbnailFirst` 保留最先出现的地址（缩略图优先，与基线一致，不放大列表小图流量）；
 * - `preferOriginal` 在同一张图有未缩放/原图变体时改用原图（灯箱/画廊避免低清），
 *   顺序与张数两套完全一致。
 */
export function getEntryImageSourceVariants(
  thumbnailUrl?: string,
  content?: string,
  articleUrl?: string,
): EntryImageSourceVariants {
  const candidates: string[] = [];
  if (thumbnailUrl) candidates.push(thumbnailUrl);
  if (content) candidates.push(...extractImagesFromHtml(content));

  const order: string[] = [];
  const groups = new Map<string, { first: string; original?: string }>();

  for (const candidate of candidates) {
    const { key, resized } = analyzeImageIdentity(candidate, articleUrl);
    const existing = groups.get(key);
    if (!existing) {
      order.push(key);
      groups.set(key, {
        first: candidate,
        original: resized ? undefined : candidate,
      });
      continue;
    }
    if (!resized && existing.original === undefined) {
      existing.original = candidate;
    }
  }

  const thumbnailFirst: string[] = [];
  const preferOriginal: string[] = [];
  for (const key of order) {
    const group = groups.get(key);
    if (!group) continue;
    thumbnailFirst.push(group.first);
    preferOriginal.push(group.original ?? group.first);
  }
  return { thumbnailFirst, preferOriginal };
}

/**
 * 条目的原始图片地址（不经过代理）：
 * 默认缩略图优先（其它视图沿用）；传 `{ preferOriginal: true }` 时同图优先原图（灯箱/画廊）。
 */
export function getEntryImageSources(
  thumbnailUrl?: string,
  content?: string,
  articleUrl?: string,
  options?: { preferOriginal?: boolean },
): string[] {
  const variants = getEntryImageSourceVariants(
    thumbnailUrl,
    content,
    articleUrl,
  );
  return options?.preferOriginal
    ? variants.preferOriginal
    : variants.thumbnailFirst;
}

/**
 * Get all images for an entry, combining thumbnailUrl and content images.
 * All URLs are proxied through the backend to handle anti-bot protection.
 */
export function getEntryImages(
  thumbnailUrl?: string,
  content?: string,
  articleUrl?: string,
): string[] {
  return getEntryImageSources(thumbnailUrl, content, articleUrl).map((img) =>
    getProxiedImageUrl(img, articleUrl),
  );
}
