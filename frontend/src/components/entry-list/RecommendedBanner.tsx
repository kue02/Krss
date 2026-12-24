import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rescoreDecisions } from "@/api";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import type { EntryListParams, RecommendationMeta } from "@/types/api";

/** 每次会话只自动触发一次后台重判（模块级去重 + sessionStorage 双保险）。 */
const RESCORE_SESSION_KEY = "krss:recommended-rescore-triggered";
const rescoreTriggered = new Set<string>();

function hasTriggeredRescore() {
  if (rescoreTriggered.has("once")) return true;
  try {
    return sessionStorage.getItem(RESCORE_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markRescoreTriggered() {
  rescoreTriggered.add("once");
  try {
    sessionStorage.setItem(RESCORE_SESSION_KEY, "1");
  } catch {
    // sessionStorage 不可用（隐私模式等）时只靠模块级去重。
  }
}

/** 画像有进展（已判定 / 已清空）后复位去重，让自动重学后的新画像能再次触发一次重判。 */
function clearRescoreTriggered() {
  rescoreTriggered.delete("once");
  try {
    sessionStorage.removeItem(RESCORE_SESSION_KEY);
  } catch {
    // ignore
  }
}

interface RecommendedBannerProps {
  recommendation?: RecommendationMeta;
}

/**
 * 推荐视图顶部轻提示条：
 * - 画像为空（冷启动）：说明仍在自动学习，走基础排序；
 * - 画像已生成但尚未判定：后台触发一次重判，显示「正在判定」；
 * - 已判定：按画像 + 反馈排序，展示已判定 x/y。
 * 只在推荐视图渲染；普通视图不挂。
 */
export function RecommendedBanner({ recommendation }: RecommendedBannerProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const openProfile = useSettingsModalStore((state) => state.openWithTab);

  const profileEmpty = recommendation?.profileEmpty ?? true;
  const decided = recommendation?.decided ?? 0;
  const candidateTotal = recommendation?.candidateTotal ?? 0;
  const basic = recommendation?.basic ?? false;
  const judging = !profileEmpty && decided === 0;

  // 画像已配、但一条都还没判定（含自动重学后旧 hash 判定过期）：本次会话自动补一次后台重判。
  // 已判定或空画像时复位去重，保证重新生成/自动重学后的新画像还能再触发。
  useEffect(() => {
    if (profileEmpty || decided > 0) {
      clearRescoreTriggered();
      return;
    }
    if (hasTriggeredRescore()) return;
    markRescoreTriggered();
    void rescoreDecisions().catch(() => {
      // 失败静默：列表稍后刷新即可，不打断阅读。
    });
  }, [profileEmpty, decided]);

  // 冷启动进入推荐视图时后端已后台触发一次自动学习；稍后补拉一次推荐列表，
  // 让新生成的画像（或随后的自动重判）不用手动刷新就能出现。
  useEffect(() => {
    if (!profileEmpty) return;
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({
        predicate: (query) => {
          if (query.queryKey[0] !== "entries") return false;
          const params = query.queryKey[1];
          return (
            typeof params === "object" &&
            params !== null &&
            (params as EntryListParams).contentType === "recommended"
          );
        },
      });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [profileEmpty, queryClient]);

  if (profileEmpty) {
    return (
      <div
        data-testid="recommended-banner"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <span>{t("recommended.banner_coldstart")}</span>
        {basic && (
          <span className="shrink-0 text-muted-foreground/70">
            {t("recommended.banner_basic")}
          </span>
        )}
      </div>
    );
  }

  if (judging) {
    return (
      <div
        data-testid="recommended-banner"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <span>{t("recommended.banner_judging")}</span>
      </div>
    );
  }

  return (
    <div
      data-testid="recommended-banner"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <span>
        {t("recommended.banner_ranked", {
          decided,
          total: candidateTotal,
        })}
      </span>
      <button
        type="button"
        onClick={() => openProfile("ai")}
        className="shrink-0 font-medium text-primary hover:underline"
      >
        {t("recommended.banner_profile_link")}
      </button>
    </div>
  );
}
