import { useEffect, useRef, type RefObject } from "react";
import { stripHtml } from "@/lib/html-utils";
import {
  configureEntryBriefClient,
  requestEntryBrief,
  resetEntryBriefClient,
} from "@/services/entry-brief-client";
import type { Entry } from "@/types/api";

/**
 * 条目页「一句话摘要」的列表接入层：只负责**可见性**——
 * 观察列表里进入视口（带 300px 提前量）的 `[data-entry-id]` 行，
 * 把「有文字可总结」的条目交给 `entry-brief-client` 排队。
 *
 * 挂载点：EntryList（聊天式列表 / 通知 / 文章列表共用的那一份）。
 * 不在正文页挂；图片瀑布流与视频网格不调用本钩子（列表里也不渲染 EntryBriefLine）。
 */

/** 视口预热距离：与滚动预载 400px 略近，避免快速划过整屏时白跑模型 */
const BRIEF_ROOT_MARGIN = "300px 0px";

interface UseListBriefsOptions {
  /** 当前列表里的条目（按列表顺序，顺序即优先级） */
  entries: Entry[];
  /** 总开关：当前列表激活 + AI 设置开启 + 已配置可用模型 */
  enabled: boolean;
  /** 目标语言（= ai.summary_language；切换会清掉前端缓存） */
  targetLanguage: string;
  /** 滚动容器（null = 文档滚动） */
  intersectionRoot: HTMLElement | null;
  /** 列表视口节点（观察它里面的 `[data-entry-id]` 行） */
  contentRootRef: RefObject<HTMLElement | null>;
  /** 换列表 / 换视图时变，用来把排队与轮询撤掉（后端已生成的结果仍留在缓存里） */
  resetKey: string;
}

/** 纯图片 / 空帖没有可总结的文字：不请求、不占骨架（后端也会跳过）。 */
export function entryHasBriefText(entry: Entry): boolean {
  if (entry.title?.trim()) return true;
  if (!entry.content) return false;
  return stripHtml(entry.content).trim().length > 0;
}

export function useListBriefs({
  entries,
  enabled,
  targetLanguage,
  intersectionRoot,
  contentRootRef,
  resetKey,
}: UseListBriefsOptions): void {
  const entriesRef = useRef(entries);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // 配置调度器（启用状态 + 语言）；必须在观察器与重置 effect 之前
  useEffect(() => {
    configureEntryBriefClient({ enabled, language: targetLanguage });
  }, [enabled, targetLanguage]);

  // 换列表 / 换视图：停掉排队与轮询（旧回调靠 client 内部的 generation 自我作废）
  useEffect(() => {
    resetEntryBriefClient();
    return () => {
      resetEntryBriefClient();
    };
  }, [resetKey, enabled]);

  const observedRef = useRef<{
    node: HTMLElement | null;
    root: HTMLElement | null;
    key: string;
    observer?: IntersectionObserver;
    observedNodes: WeakSet<Element>;
  } | null>(null);

  useEffect(() => {
    const node = contentRootRef.current;
    const current = observedRef.current;
    const key = `${resetKey}\u0000${enabled ? "1" : "0"}\u0000${targetLanguage}`;
    const sameTarget =
      current !== null &&
      current.node === node &&
      current.root === intersectionRoot &&
      current.key === key;

    if (!enabled || !node || typeof IntersectionObserver === "undefined") {
      if (current) {
        current.observer?.disconnect();
        observedRef.current = null;
      }
      return;
    }

    // 目标没变：只补挂新渲染出来的行（条目/分页是异步到的）
    if (sameTarget && current) {
      const observer = current.observer;
      if (observer) {
        for (const row of node.querySelectorAll<HTMLElement>("[data-entry-id]")) {
          if (current.observedNodes.has(row)) continue;
          current.observedNodes.add(row);
          observer.observe(row);
        }
      }
      return;
    }

    current?.observer?.disconnect();
    const observedNodes = new WeakSet<Element>();
    const observer = new IntersectionObserver(
      (items) => {
        for (const item of items) {
          if (!item.isIntersecting) continue;
          const id = (item.target as HTMLElement).dataset.entryId;
          if (!id) continue;
          const entry = entriesRef.current.find(
            (candidate) => candidate.id === id,
          );
          if (!entry || !entryHasBriefText(entry)) continue;
          requestEntryBrief(id);
        }
      },
      {
        root: intersectionRoot,
        rootMargin: BRIEF_ROOT_MARGIN,
        threshold: 0,
      },
    );

    for (const row of node.querySelectorAll<HTMLElement>("[data-entry-id]")) {
      observedNodes.add(row);
      observer.observe(row);
    }
    observedRef.current = {
      node,
      root: intersectionRoot,
      key,
      observer,
      observedNodes,
    };
  });

  useEffect(
    () => () => {
      observedRef.current?.observer?.disconnect();
      observedRef.current = null;
    },
    [],
  );
}