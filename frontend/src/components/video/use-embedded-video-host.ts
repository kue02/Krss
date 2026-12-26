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

/**
 * 向上找最近的可滚动祖先（overflow-y: auto / scroll），作为 IntersectionObserver
 * 的 root；面板内滚动时视频滚出面板边界才算离开可视范围。找不到回退 null（视口）。
 */
function findScrollableAncestor(node: Element | null): HTMLElement | null {
  let el: Element | null = node?.parentElement ?? null;
  while (el) {
    const overflowY = getComputedStyle(el).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") {
      return el as HTMLElement;
    }
    el = el.parentElement;
  }
  return null;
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
 *   `detachEmbed`（符合口径升起小窗，否则清空会话）；会话与事件全部按 entryId 作用域化，
 *   同视图多条视频互不顶掉；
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

  const isSelf = entryId !== null && entryId === sessionId;

  // 续播位置：挂载时读一次（合并回宿主后 resumeFor 不再提供位置）。
  const resumeAt = useMemo(
    () => (entryId ? useVideoPlayerStore.getState().resumeFor(entryId) ?? 0 : 0),
    [entryId],
  );

  // 挂载登记 / 卸载注销。登记只跟 entryId 走：地址（带 token 的代理 URL）轮换、
  // poster / referer 变化不触发 detach → attach 抖动；新地址走 setSource 回填。
  useEffect(() => {
    const current = hostRef.current;
    if (!current || !entryId) return;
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
      useVideoPlayerStore.getState().detachEmbed(entryId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId]);

  // 媒体地址回填：代理 URL 带登录 token，轮换后 proxiedSrc 变化，把新地址补进会话。
  useEffect(() => {
    if (!entryId || !isSelf || !src) return;
    useVideoPlayerStore.getState().setSource(src, entryId);
  }, [src, isSelf, entryId]);

  // 滚出可视范围 → 升起小窗；卸载 / 切走由 cleanup 的 detachEmbed 兜底。
  useEffect(() => {
    if (!entryId) return;
    const node = containerRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") return;

    const checkHiddenAncestor = () => {
      if (ancestorIsHidden(node)) {
        useVideoPlayerStore.getState().floatEmbed(entryId);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            useVideoPlayerStore.getState().floatEmbed(entryId);
          }
        }
      },
      { root: findScrollableAncestor(node), rootMargin: "0px" },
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
