import { getProxiedImageUrl } from "./image-proxy";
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

/**
 * 条目的原始图片地址（不经过代理、不去重跨条目）：
 * thumbnailUrl 排第一，随后是正文里的图片（按出现顺序去重）。
 *
 * 与 `getEntryImages()` 使用同一顺序与去重规则，只是不套代理：
 * 「多图叠加」关闭时要把一个条目按图片展开成多个瀑布流格子，
 * 展开后的第 N 格必须与灯箱 `images[N]` 对得上。
 */
export function getEntryImageSources(
  thumbnailUrl?: string,
  content?: string,
): string[] {
  const images: string[] = [];

  // Add thumbnail first if it exists
  if (thumbnailUrl) {
    images.push(thumbnailUrl);
  }

  // Extract images from content
  if (content) {
    const contentImages = extractImagesFromHtml(content);
    for (const img of contentImages) {
      // Avoid duplicates
      if (!images.includes(img)) {
        images.push(img);
      }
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
  return getEntryImageSources(thumbnailUrl, content).map((img) =>
    getProxiedImageUrl(img, articleUrl),
  );
}
