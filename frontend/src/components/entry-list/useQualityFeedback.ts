import { useCallback, useState } from "react";
import { submitQualityFeedback } from "@/api";
import { queryClient } from "@/lib/queryClient";
import { useQualityStore } from "@/stores/quality-store";
import type {
  QualityFeedbackAction,
  QualityFeedbackRequest,
  QualityFeedbackResponse,
} from "@/types/settings";

/**
 * 质量判定纠错：调用 POST /api/ai/quality/feedback，成功后用响应里的 item 就地写回
 * 质量标签缓存，并刷新依赖打分结果的列表 / 计数 / 未读 / 视图计数查询。
 *
 * 失败时不抛给调用方，统一返回 null，由 UI 层弹错误提示；进行中的动作由 busy 标识，
 * 按钮据此禁用防重复提交。
 */
function invalidateDependentQueries() {
  void queryClient.invalidateQueries({ queryKey: ["entries"] });
  void queryClient.invalidateQueries({ queryKey: ["entries", "count"] });
  void queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
  void queryClient.invalidateQueries({ queryKey: ["viewCounts"] });
}

type FeedbackExtra = Partial<
  Omit<QualityFeedbackRequest, "entryId" | "action">
>;

export function useQualityFeedback(entryId: string) {
  const [busy, setBusy] = useState<QualityFeedbackAction | null>(null);

  const apply = useCallback(
    async (
      action: QualityFeedbackAction,
      extra?: FeedbackExtra,
    ): Promise<QualityFeedbackResponse | null> => {
      setBusy(action);
      try {
        const res = await submitQualityFeedback({ entryId, action, ...extra });
        useQualityStore.getState().setLabel(entryId, res.item);
        invalidateDependentQueries();
        return res;
      } catch {
        return null;
      } finally {
        setBusy(null);
      }
    },
    [entryId],
  );

  return { busy, apply };
}
