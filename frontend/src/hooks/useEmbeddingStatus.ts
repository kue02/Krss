import { useCallback, useEffect, useRef, useState } from "react";
import { getEmbeddingStatus } from "@/api";
import type { EmbeddingStatus } from "@/types/settings";

/**
 * 语义检索索引状态（issue #23）的共享缓存。
 * 设置页状态卡 / 搜索弹窗语义档 / 正文「找相似」按钮共用，15 秒内不重复请求；
 * 不用 react-query，避免只为一份状态去扩大量既有测试的 react-query mock。
 */
let cache: {
  data?: EmbeddingStatus;
  error?: string;
  fetchedAt: number;
  inFlight?: Promise<EmbeddingStatus>;
} = { fetchedAt: 0 };

const CACHE_TTL = 15 * 1000;

export function useEmbeddingStatus(options?: {
  /** 有值则按该间隔轮询（设置页展开状态卡 / 重建进度） */
  refetchInterval?: number | false;
  enabled?: boolean;
}) {
  const enabled = options?.enabled ?? true;
  const refetchInterval = options?.refetchInterval ?? false;
  const [data, setData] = useState<EmbeddingStatus | undefined>(cache.data);
  const [isLoading, setIsLoading] = useState(enabled && !cache.data);
  const [isError, setIsError] = useState(!cache.data && Boolean(cache.error));
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const load = useCallback(async (force: boolean) => {
    if (
      !force &&
      cache.data &&
      Date.now() - cache.fetchedAt < CACHE_TTL
    ) {
      setData(cache.data);
      setIsError(false);
      setIsLoading(false);
      return;
    }
    if (!cache.data) setIsLoading(true);
    try {
      let request = cache.inFlight;
      if (!request) {
        request = getEmbeddingStatus();
        cache.inFlight = request;
      }
      const next = await request;
      cache.data = next;
      cache.error = undefined;
      cache.fetchedAt = Date.now();
      if (activeRef.current) {
        setData(next);
        setIsError(false);
        setIsLoading(false);
      }
    } catch (err) {
      cache.error = err instanceof Error ? err.message : "error";
      if (activeRef.current) {
        setIsError(true);
        setIsLoading(false);
      }
    } finally {
      cache.inFlight = undefined;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load(false);
    if (refetchInterval) {
      const timer = window.setInterval(() => void load(true), refetchInterval);
      return () => window.clearInterval(timer);
    }
  }, [enabled, refetchInterval, load]);

  return {
    data,
    isLoading: enabled && isLoading,
    isError,
    refetch: () => load(true),
  };
}

/** 语义检索当前是否可直接用于搜索 / 找相似（已配置且就绪、索引非空、不需要重建）。 */
export function isEmbeddingUsable(
  status: { configured?: boolean; ready?: boolean; embedded?: number; needsRebuild?: boolean } | undefined,
): boolean {
  return Boolean(
    status?.configured &&
      status.ready &&
      !status.needsRebuild &&
      (status.embedded ?? 0) > 0,
  );
}
