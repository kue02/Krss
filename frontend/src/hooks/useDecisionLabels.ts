import { useEffect, useRef, useState } from "react";

import { getDecisionLabels, type DecisionLabel } from "@/api";
import type { Entry } from "@/types/api";

interface UseDecisionLabelsOptions {
  entries: Entry[];
  enabled: boolean;
  /** 视图 / 列表切换时重置轮询 */
  resetKey?: string | number;
}

interface UseDecisionLabelsResult {
  labels: Record<string, DecisionLabel>;
  /** 至少完成过一次拉取（用于避免「正在判定」提示在首批标签回来前闪现） */
  loaded: boolean;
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
}: UseDecisionLabelsOptions): UseDecisionLabelsResult {
  const [labels, setLabels] = useState<Record<string, DecisionLabel>>({});
  const [loaded, setLoaded] = useState(false);
  // 轮询窗口以视图 / 列表会话（resetKey）为起点固定：翻页、重拉 entries 只重启拉取节奏，
  // 不把 60s 截止时间往后推。
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    startedAtRef.current = null;
    setLabels({});
    setLoaded(false);
  }, [enabled, resetKey]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;

    const run = async (): Promise<void> => {
      if (entries.length === 0) {
        if (alive) setLoaded(true);
        return;
      }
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
      if (alive) {
        setLabels(next);
        setLoaded(true);
      }
    };

    if (startedAtRef.current === null) startedAtRef.current = Date.now();
    const startedAt = startedAtRef.current;
    void run();

    let interval = 0;
    if (Date.now() - startedAt < MAX_POLL_MS) {
      interval = window.setInterval(() => {
        if (Date.now() - startedAt >= MAX_POLL_MS) {
          window.clearInterval(interval);
          return;
        }
        void run();
      }, POLL_INTERVAL_MS);
    }

    return () => {
      alive = false;
      if (interval) window.clearInterval(interval);
    };
  }, [enabled, resetKey, entries]);

  return { labels, loaded };
}
