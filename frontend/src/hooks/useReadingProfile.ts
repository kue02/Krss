import { useEffect, useState } from "react";

import { getReadingProfile, type ReadingProfile } from "@/api";

/**
 * 阅读画像（想看 / 不想看两段）。只在「值得读」视图里拉；
 * 空画像 = 不判定，列表据此区分两种空态。
 *
 * 与 useDecisionLabels 一致用本地状态 + effect（不挂 react-query），
 * 避免在没有 QueryClientProvider 的测试 / 轻量渲染路径里抛错。
 */
export function useReadingProfile(enabled: boolean) {
  const [data, setData] = useState<ReadingProfile | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void getReadingProfile()
      .then((profile) => {
        if (alive) setData(profile);
      })
      .catch(() => {
        // 读失败静默：空态按「画像为空」处理，下一次进入再拉
      });
    return () => {
      alive = false;
    };
  }, [enabled]);

  return { data };
}
