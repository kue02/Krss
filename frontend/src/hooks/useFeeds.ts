import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  listFeeds,
  deleteFeed,
  updateFeed,
  updateFeedType,
  updateFeedAI,
  updateFeedProxy,
} from "@/api";
import type { ContentType, ProxyMode } from "@/types/api";
import { PROXY_SOURCES_QUERY_KEY } from "@/hooks/useProxySources";

export function useFeeds() {
  return useQuery({
    queryKey: ["feeds"],
    queryFn: () => listFeeds(),
  });
}

export function useDeleteFeed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteFeed(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
      queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
    },
  });
}

export function useUpdateFeed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      id: string;
      title: string;
      folderId?: string;
      summaryPromptReminder?: string;
      sortOrder?: number;
    }) =>
      updateFeed(payload.id, {
        title: payload.title,
        folderId: payload.folderId,
        summaryPromptReminder: payload.summaryPromptReminder,
        sortOrder: payload.sortOrder,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
    },
  });
}

export function useUpdateFeedType() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { id: string; type: ContentType }) =>
      updateFeedType(payload.id, payload.type),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
    },
  });
}

/** 分类批量设置：把一个分类下所有订阅的覆盖项一次写完（逐条走同一个接口，并发） */
export function useUpdateFeedsOverrides() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      feedIds: string[];
      autoTranslate?: boolean | null;
      autoSummary?: boolean | null;
      /** null = 跟随全局；true / false = 覆盖 */
      qualityAutoScore?: boolean | null;
      readerMode?: boolean | null;
      /** undefined = 不修改（请求里不带该字段，后端保持原值） */
      isR18?: boolean;
      /** undefined = 不修改（不调用代理接口） */
      proxyMode?: "inherit" | "proxy" | "direct";
    }) => {
      await Promise.all(
        payload.feedIds.map((id) =>
          updateFeedAI(id, {
            autoTranslate: payload.autoTranslate,
            autoSummary: payload.autoSummary,
            qualityAutoScore: payload.qualityAutoScore,
            readerMode: payload.readerMode,
            isR18: payload.isR18,
          }),
        ),
      );
      if (payload.proxyMode !== undefined) {
        const mode: ProxyMode = payload.proxyMode;
        await Promise.all(
          payload.feedIds.map((id) => updateFeedProxy(id, { mode })),
        );
      }
      return payload.feedIds.length;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
      // 代理改动后，代理来源一览 / 文件夹树也要一起刷新（与 useUpdateFeedProxy 保持一致）
      queryClient.invalidateQueries({ queryKey: PROXY_SOURCES_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useUpdateFeedAI() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      id: string;
      autoTranslate?: boolean | null;
      autoSummary?: boolean | null;
      qualityAutoScore?: boolean | null;
      readerMode?: boolean | null;
      isR18?: boolean | null;
    }) =>
      updateFeedAI(payload.id, {
        autoTranslate: payload.autoTranslate,
        autoSummary: payload.autoSummary,
        qualityAutoScore: payload.qualityAutoScore,
        readerMode: payload.readerMode,
        isR18: payload.isR18,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
    },
  });
}
