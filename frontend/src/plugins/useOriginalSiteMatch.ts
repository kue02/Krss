import { useQuery } from "@tanstack/react-query";
import { fetchOriginalSiteMatch } from "./api";

/**
 * 查询条目原文是否由已启用插件的 `OriginalSiteRenderer` 接管（查看原文入口发现用）。
 *
 * 口径：
 * - 命中 → iframe 走同源 `/api/entries/:id/original-site`；
 * - 未命中 / 接口失败 / 尚未回包 → 回退直接嵌原 URL，阅读不被这个查询阻塞；
 * - 查询在条目详情加载时即发起（不是等点开「查看原文」才请求），配合 staleTime 让
 *   用户点开原文时缓存基本已热，避免 iframe 先加载原 URL 再切同源代理导致的二次加载。
 */
export function useOriginalSiteMatch(url?: string | null) {
  return useQuery({
    queryKey: ["original-site-match", url ?? ""],
    queryFn: () => fetchOriginalSiteMatch(url as string),
    enabled: Boolean(url),
    staleTime: 5 * 60 * 1000,
    // 匹配查询失败不阻塞阅读：错误视同未命中，回落直接嵌原 URL。
    retry: false,
  });
}
