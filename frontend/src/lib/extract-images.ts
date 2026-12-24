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

/** `name=` 仅在这些取值下视为尺寸变体（Twitter/pbs 图床：small/medium/large/orig） */
const SIZE_NAME_VALUES =
  /^(small|medium|large|orig|original|thumb|thumbnail|tiny|mini|normal|\d+x\d+)$/i;

/**
 * 给图片算一个「身份」：忽略协议、缩放查询参数、`-300x200` 这类路径尺寸后缀。
 * resized=true 表示这个地址本身带缩放标记（同身份里优先保留未缩放的原图）。
 */
function analyzeImageIdentity(
  rawUrl: string,
  articleUrl?: string,
): { key: string; resized: boolean } {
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
      if (
        SIZE_QUERY_KEYS.has(lowerKey) ||
        (lowerKey === "name" && SIZE_NAME_VALUES.test(value))
      ) {
        resized = true;
        return;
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

/**
 * 条目的原始图片地址（不经过代理）：
 * thumbnailUrl 排第一，随后是正文里的图片（按出现顺序）。
 *
 * 去重规则：
 * - 与 `getEntryImages()` 同源，保证「多图叠加关闭」时展开的第 N 格
 *   与灯箱 `images[N]` 一一对应；
 * - 代理后等价的地址（相对路径 / 协议相对 / 绝对地址）算同一张，恢复
 *   基线 `getEntryImages` 的代理后去重行为；
 * - 明显是尺寸变体的同一张图（如缩略图 `photo-300.jpg` 与正文 `photo.jpg`）
 *   只算一张，优先保留未带缩放标记的原图，避免单图条目被误判成多图。
 */
export function getEntryImageSources(
  thumbnailUrl?: string,
  content?: string,
  articleUrl?: string,
): string[] {
  const candidates: string[] = [];
  if (thumbnailUrl) candidates.push(thumbnailUrl);
  if (content) candidates.push(...extractImagesFromHtml(content));

  const images: string[] = [];
  const indexByKey = new Map<string, number>();
  const resizedByKey = new Map<string, boolean>();

  for (const candidate of candidates) {
    const { key, resized } = analyzeImageIdentity(candidate, articleUrl);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, images.length);
      resizedByKey.set(key, resized);
      images.push(candidate);
      continue;
    }
    // 同一张图的缩放变体：保留原图（未带尺寸后缀/参数的那张）
    if (resizedByKey.get(key) && !resized) {
      images[existingIndex] = candidate;
      resizedByKey.set(key, false);
    }
  }

  return images;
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