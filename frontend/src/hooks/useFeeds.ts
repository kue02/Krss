import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { listFeeds, deleteFeed, updateFeed, updateFeedType , updateFeedAI } from "@/api";
import type { ContentType } from "@/types/api";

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
      readerMode?: boolean | null;
    }) => {
      await Promise.all(
        payload.feedIds.map((id) =>
          updateFeedAI(id, {
            autoTranslate: payload.autoTranslate,
            autoSummary: payload.autoSummary,
            readerMode: payload.readerMode,
          }),
        ),
      );
      return payload.feedIds.length;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feeds"] });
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
