import { useEffect, useState } from "react";

import { getDecisionLabels, type DecisionLabel } from "@/api";
import type { Entry } from "@/types/api";

interface UseDecisionLabelsOptions {
  entries: Entry[];
  enabled: boolean;
  /** 视图 / 列表切换时重置轮询 */
  resetKey?: string | number;
}

const BATCH_SIZE = 50;
const POLL_INTERVAL_MS = 5000;
const MAX_POLL_MS = 60_000;

/**
 * 「值得读」视图的阅读判定标签数据来源。
 *
 * 只读地批量拉 `GET /api/ai/decision/labels?entryIds=...`（只取当前可见条目 id），
 * 返回 `entryId → 判定标签`；未判定的条目不在返回值里，分组时按「普通」归组。
 *
 * 判定是异步的：刚入库 / 刚保存画像的条目可能还没有标签，先立即拉一次，再短轮询
 * 一段时间捕捉判定完成，之后自动停止。禁止每项单独请求。
 */
export function useDecisionLabels({
  entries,
  enabled,
  resetKey,
}: UseDecisionLabelsOptions): Record<string, DecisionLabel> {
  const [labels, setLabels] = useState<Record<string, DecisionLabel>>({});

  useEffect(() => {
    if (!enabled) return;
    let alive = true;

    const run = async (): Promise<void> => {
      if (entries.length === 0) return;
      const ids = Array.from(new Set(entries.map((entry) => entry.id)));
      const next: Record<string, DecisionLabel> = {};
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const slice = ids.slice(i, i + BATCH_SIZE);
        try {
          const items = await getDecisionLabels(slice);
          if (!alive) return;
          for (const item of items) next[item.entryId] = item;
        } catch {
          // 读失败静默：下一轮再试，分组维持现状
        }
      }
      if (alive) setLabels(next);
    };

    void run();
    const interval = window.setInterval(() => {
      void run();
    }, POLL_INTERVAL_MS);
    const stop = window.setTimeout(() => {
      window.clearInterval(interval);
    }, MAX_POLL_MS);

    return () => {
      alive = false;
      window.clearInterval(interval);
      window.clearTimeout(stop);
    };
  }, [enabled, resetKey, entries]);

  return labels;
}
