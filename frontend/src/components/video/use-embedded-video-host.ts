import { useEffect, useMemo, useRef, type RefObject } from "react";
import {
  buildVideoSession,
  useVideoPlayerStore,
  type VideoSourceKind,
} from "@/stores/video-player-store";
import type { EntryVideoHost } from "@/components/ui/entry-video-context";

/**
 * 判断元素祖先链上是否有被隐藏的容器（`inert` / `aria-hidden="true"`）。
 * 移动端详情滑出后会延迟卸载：期间详情面板被标成 inert，元素并未离开 DOM，
 * 纯 IntersectionObserver 感知不到，这里补一条祖先隐藏判定。
 */
function ancestorIsHidden(node: Element | null): boolean {
  let el: Element | null = node;
  while (el) {
    if (el.hasAttribute("inert")) return true;
    if (el.getAttribute("aria-hidden") === "true") return true;
    el = el.parentElement;
  }
  return false;
}

interface UseEmbeddedVideoHostOptions {
  host: EntryVideoHost | null;
  kind: VideoSourceKind;
  /** 已过代理、可在小窗重载的媒体地址 */
  src?: string;
  poster?: string;
  referer?: string;
  /** 宿主容器 ref（由调用方持有，挂到外层节点上供可视范围观察） */
  containerRef: RefObject<HTMLDivElement | null>;
}

/**
 * 非视频视图内嵌播放器的小窗接入：
 *
 * - 挂载时把条目描述登记进全局视频 store（`attachEmbed`），卸载 / 条目被切走时
 *   `detachEmbed`（符合口径升起小窗，否则清空会话）；
 * - IntersectionObserver 观察容器：滚出可视范围且符合口径时 `floatEmbed` 升起小窗；
 * - 小窗接管本条目时暂停内嵌 `<video>`，避免双声；
 * - 返回挂载时的续播位置（小窗交回宿主续播用）。
 *
 * 宿主为 null（视频详情 VideoDetail 自带登记、或纯展示场景）时不接 store。
 */
export function useEmbeddedVideoHost({
  host,
  kind,
  src,
  poster,
  referer,
  containerRef,
}: UseEmbeddedVideoHostOptions) {
  const sessionId = useVideoPlayerStore((s) => s.session?.entryId ?? null);
  const floating = useVideoPlayerStore((s) => s.floating);

  const entryId = host?.entry.id ?? null;
  const hostRef = useRef(host);
  hostRef.current = host;

  // 续播位置：挂载时读一次（合并回宿主后 resumeFor 不再提供位置）。
  const resumeAt = useMemo(
    () => (entryId ? useVideoPlayerStore.getState().resumeFor(entryId) ?? 0 : 0),
    [entryId],
  );

  // 挂载登记 / 卸载注销。
  useEffect(() => {
    const current = hostRef.current;
    if (!current) return;
    const session = buildVideoSession({
      entry: current.entry,
      feed: current.feed,
      kind,
      src,
      poster,
      referer,
      resumeAt,
      returnHref: current.returnHref,
    });
    useVideoPlayerStore.getState().attachEmbed(session, current.view ?? "article");
    return () => {
      useVideoPlayerStore.getState().detachEmbed();
    };
  }, [entryId, kind, src, poster, referer, resumeAt]);

  const isSelf = entryId !== null && entryId === sessionId;

  // 滚出可视范围 → 升起小窗；卸载 / 切走由 cleanup 的 detachEmbed 兜底。
  useEffect(() => {
    if (!entryId) return;
    const node = containerRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") return;

    const checkHiddenAncestor = () => {
      if (ancestorIsHidden(node)) {
        useVideoPlayerStore.getState().floatEmbed();
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            useVideoPlayerStore.getState().floatEmbed();
          }
        }
      },
      { rootMargin: "0px" },
    );
    observer.observe(node);

    // 移动端详情滑出后延迟卸载：期间祖先被标 inert / aria-hidden，补一次判定。
    const attrObserver = new MutationObserver(checkHiddenAncestor);
    attrObserver.observe(node.ownerDocument.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "aria-hidden"],
    });

    return () => {
      observer.disconnect();
      attrObserver.disconnect();
    };
  }, [entryId, containerRef]);

  // 小窗接管本条目时暂停内嵌播放器，避免双声。
  useEffect(() => {
    if (!isSelf || !floating) return;
    const video = containerRef.current?.querySelector("video");
    video?.pause();
  }, [isSelf, floating, containerRef]);

  return { resumeAt, isSelf };
}
