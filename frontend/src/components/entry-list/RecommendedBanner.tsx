import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { rescoreDecisions } from "@/api";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import type { RecommendationMeta } from "@/types/api";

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

interface RecommendedBannerProps {
  recommendation?: RecommendationMeta;
}

/**
 * 推荐视图顶部轻提示条：
 * - 画像为空（冷启动）：引导填写 / 从记录学习；
 * - 画像已配但尚未判定：后台触发一次重判，显示「正在判定」；
 * - 已判定：按画像 + 反馈排序，展示已判定 x/y。
 * 只在推荐视图渲染；普通视图不挂。
 */
export function RecommendedBanner({ recommendation }: RecommendedBannerProps) {
  const { t } = useTranslation();
  const openProfile = useSettingsModalStore((state) => state.openWithTab);

  const profileEmpty = recommendation?.profileEmpty ?? true;
  const decided = recommendation?.decided ?? 0;
  const candidateTotal = recommendation?.candidateTotal ?? 0;
  const basic = recommendation?.basic ?? false;
  const judging = !profileEmpty && decided === 0;

  // 画像已配、但一条都还没判定：本次会话自动补一次后台重判，避免每次渲染重复请求。
  useEffect(() => {
    if (profileEmpty || decided > 0) return;
    if (hasTriggeredRescore()) return;
    markRescoreTriggered();
    void rescoreDecisions().catch(() => {
      // 失败静默：列表稍后刷新即可，不打断阅读。
    });
  }, [profileEmpty, decided]);

  if (profileEmpty) {
    return (
      <div
        data-testid="recommended-banner"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <span>{t("recommended.banner_coldstart")}</span>
        <button
          type="button"
          onClick={() => openProfile("ai")}
          className="shrink-0 font-medium text-primary hover:underline"
        >
          {t("recommended.banner_profile_link")}
        </button>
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
