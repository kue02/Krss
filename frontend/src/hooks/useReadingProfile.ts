import { useEffect, useState } from "react";

import { getReadingProfile, type ReadingProfile } from "@/api";

interface UseReadingProfileResult {
  data: ReadingProfile | null;
  /** 拉取失败（区别于「画像未配置」：失败时不引导用户去填写） */
  failed: boolean;
}

/**
 * 阅读画像（想看 / 不想看两段）。只在「值得读」视图里拉；
 * 空画像 = 不判定，列表据此区分两种空态。
 *
 * 与 useDecisionLabels 一致用本地状态 + effect（不挂 react-query），
 * 避免在没有 QueryClientProvider 的测试 / 轻量渲染路径里抛错。
 */
export function useReadingProfile(enabled: boolean): UseReadingProfileResult {
  const [data, setData] = useState<ReadingProfile | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setFailed(false);
    void getReadingProfile()
      .then((profile) => {
        if (alive) {
          setData(profile);
          setFailed(false);
        }
      })
      .catch(() => {
        // 读失败：记为 failed（不当作画像为空），下一次进入再拉
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [enabled]);

  return { data, failed };
}
