import { useState, useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUpdateFeed, useUpdateFeedAI } from "@/hooks/useFeeds";
import { copyToClipboard } from "@/stores/toast-store";
import { useUpdateFeedProxy, useProxySources } from "@/hooks/useProxySources";
import { TriStateControl } from "@/components/ui/tri-state-control";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { FeedAvatar } from "@/components/ui/feed-avatar";
import { ProxyEffectiveLine } from "@/components/settings/ProxyEffectiveLine";
import { MCPSubscriptionWizard } from "@/components/settings/tabs/MCPSubscriptionWizard";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/utils";
import { BookOpen, Copy, Globe, Pencil, Settings, Sparkles, X } from "lucide-react";
import type { Feed, ProxyEffective, ProxyMode } from "@/types/api";
import {
  ApiError,
  getFeedMergePreview,
  mergeFeed,
  refreshFeeds,
  updateFeedUrl,
  type FeedMergePreview,
} from "@/api";

const SUMMARY_PROMPT_REMINDER_MAX_LENGTH = 2000;

/** 订阅地址只接受 http/https 且要有主机名（与后端 UpdateURL 的校验口径一致）。 */
function isValidFeedUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/** 左栏/移动端身份块里的域名：优先 siteUrl，取不到再退回订阅地址，去掉 www. 前缀。 */
function feedDomain(feed: Feed | null): string | null {
  if (!feed) return null;
  for (const raw of [feed.siteUrl, feed.url]) {
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname.replace(/^www\./i, "");
      if (host) return host;
    } catch {
      // 非法地址忽略，继续尝试下一个来源
    }
  }
  return null;
}

type EditSection = "general" | "ai" | "reading" | "network";

const SECTION_ORDER: EditSection[] = ["general", "ai", "reading", "network"];

const SECTION_ICONS: Record<EditSection, typeof Settings> = {
  general: Settings,
  ai: Sparkles,
  reading: BookOpen,
  network: Globe,
};

const SECTION_LABEL_KEYS: Record<EditSection, string> = {
  general: "feeds.edit_section_general",
  ai: "feeds.edit_section_ai",
  reading: "feeds.edit_section_reading",
  network: "feeds.edit_section_network",
};

/** 卡片容器（纸白底 + 发丝边 + 14px 圆角 + 柔影），对齐设计稿 docs/design/edit-feed。 */
const cardClass =
  "rounded-[14px] border border-border/60 bg-card shadow-nf-sm max-md:rounded-[13px]";

/** 设置行：左标签右控件，行高 ≥ 52px，行间发丝线由父级 divide-y 提供。 */
const rowClass =
  "flex min-h-[52px] items-center justify-between gap-4 py-2.5 max-md:min-h-[50px] max-md:gap-3";

const rowLabelClass = "text-[13.5px] font-medium text-foreground";

const fieldLabelClass =
  "text-[12.5px] font-semibold tracking-[0.005em] text-foreground/85";

const fieldClass =
  "h-10 w-full rounded-[10px] border border-border bg-card px-3 text-[13.5px] text-foreground " +
  "outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/60 " +
  "focus:border-foreground/25 focus:ring-[3px] focus:ring-foreground/10";

const hintClass = "text-xs leading-relaxed text-muted-foreground";

interface EditFeedDialogProps {
  feed: Feed | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function EditFeedDialog({
  feed,
  open,
  onOpenChange,
}: EditFeedDialogProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [section, setSection] = useState<EditSection>("general");
  const [title, setTitle] = useState("");
  const [summaryPromptReminder, setSummaryPromptReminder] = useState("");
  const [url, setUrl] = useState("");
  // 地址默认只读展示，点「修改」后才可编辑（并显示下方说明）
  const [urlEditing, setUrlEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 改地址撞车时先挂住另一侧订阅，弹内联确认合并（不再嵌一层弹窗，免得 z-index 打架）
  const [mergePreview, setMergePreview] = useState<FeedMergePreview | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  // 防合并按钮极快双击重复 POST（第二次源已删会报错），state 在同一 tick 内不可靠，用 ref 卡
  const mergingRef = useRef(false);
  const [autoTranslate, setAutoTranslate] = useState<boolean | null>(null);
  const [autoSummary, setAutoSummary] = useState<boolean | null>(null);
  // 质量打分覆盖（issue #12）：三态 null=跟随全局类型范围 / true=开 / false=关
  const [qualityAutoScore, setQualityAutoScore] = useState<boolean | null>(null);
  const [readerMode, setReaderMode] = useState<boolean | null>(null);
  // R18 内容标记：该订阅条目在列表/预览里整卡模糊（详情仍清晰）
  const [r18, setR18] = useState(false);
  // 14 批：代理覆盖（三态）+ 保存后回显的实际生效结果
  const [proxyMode, setProxyMode] = useState<ProxyMode>("inherit");
  const [effective, setEffective] = useState<ProxyEffective | null>(null);
  const updateFeed = useUpdateFeed();
  const updateFeedAI = useUpdateFeedAI();
  const updateFeedProxy = useUpdateFeedProxy();
  const queryClient = useQueryClient();
  // 16-14：MCP 订阅的取数配置走向导编辑模式（AI 栏不另起入口）
  const [mcpWizardOpen, setMcpWizardOpen] = useState(false);
  const isMCPFeed = feed?.sourceType === "mcp";
  // 一览里拿这一条的实际生效结果（打开弹窗就能看到「来自：文件夹『技术』」，不用先保存一次）
  const { data: proxySources } = useProxySources(Boolean(feed));
  const reminderLength = Array.from(summaryPromptReminder).length;
  const reminderTooLong = reminderLength > SUMMARY_PROMPT_REMINDER_MAX_LENGTH;

  useEffect(() => {
    if (feed) {
      setSection("general");
      setTitle(feed.title);
      setSummaryPromptReminder(feed.summaryPromptReminder ?? "");
      setUrl(feed.url);
      setUrlEditing(false);
      setAutoTranslate(feed.autoTranslate ?? null);
      setAutoSummary(feed.autoSummary ?? null);
      setQualityAutoScore(feed.qualityAutoScore ?? null);
      setReaderMode(feed.readerMode ?? null);
      setR18(feed.isR18 ?? false);
      setProxyMode(feed.proxyMode ?? "inherit");
      setEffective(null);
      setError(null);
      setMergePreview(null);
    }
  }, [feed]);

  // 没保存过就以一览里的生效结果为准（保存后由 PATCH 的回显覆盖它）
  const shownEffective =
    effective ??
    proxySources?.feeds.find((item) => item.id === feed?.id)?.effective ??
    null;

  // 52-3：名称清空 = 恢复默认名称（后端重新抓一次取 feed 标题，抓不到退可读域名名）。
  // 原先这里直接 `!title.trim()` 拦死，清空后保存按钮点不动。
  const isResetToDefault = open && title.trim() === "";

  const displayTitle = title.trim() || feed?.title || "";
  const domain = feedDomain(feed);
  const isConflict = Boolean(mergePreview?.target);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feed || reminderTooLong || submitting || isConflict) return;

    setError(null);
    const trimmedUrl = url.trim();
    const urlChanged = trimmedUrl !== feed.url;
    if (urlChanged && !isValidFeedUrl(trimmedUrl)) {
      setError(t("feeds.url_invalid"));
      return;
    }

    setSubmitting(true);
    try {
      // 改地址：先把地址这类“特殊”改动落地。撞车先挂起走内联「确认合并」；
      // 地址失败则其它字段一个都不写，避免“部分保存成功却提示更新失败”的误导。
      if (urlChanged) {
        let preview: FeedMergePreview | null = null;
        try {
          preview = await getFeedMergePreview(feed.id, trimmedUrl);
        } catch {
          // 探测失败不拦，下面 PATCH 还有 409 兜底
          preview = null;
        }
        if (preview?.target) {
          setMergePreview(preview);
          return;
        }

        try {
          await updateFeedUrl(feed.id, trimmedUrl);
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            // 预检与写入之间被别人抢先占用：再探一次拿 target，转内联合并
            try {
              const again = await getFeedMergePreview(feed.id, trimmedUrl);
              if (again?.target) {
                setMergePreview(again);
                return;
              }
            } catch {
              // 二次探测也失败，退回通用冲突提示
            }
            setError(t("feeds.url_conflict_hint"));
          } else {
            setError(t("feeds.update_failed"));
          }
          return;
        }
      }

      await updateFeed.mutateAsync({
        id: feed.id,
        title: title.trim(),
        folderId: feed.folderId,
        summaryPromptReminder,
      });
      await updateFeedAI.mutateAsync({
        id: feed.id,
        autoTranslate,
        autoSummary,
        qualityAutoScore,
        readerMode,
        isR18: r18,
      });
      // 代理覆盖：只发 mode（config 不动 —— 「单独指定哪套」在设置→网络的「按来源覆盖」里管）
      const proxyResult = await updateFeedProxy.mutateAsync({
        id: feed.id,
        override: { mode: proxyMode },
      });
      setEffective(proxyResult.effective);

      // 地址已在上方落库：立刻用新地址刷新一次（force 跳过同主机间隔，旧文章按 feed_id 关联不动）
      if (urlChanged) {
        try {
          await refreshFeeds([feed.id], true);
        } catch {
          // 刷新失败不影响保存结果（地址与其它字段已保存）
        }
        void queryClient.invalidateQueries({ queryKey: ["feeds"] });
        void queryClient.invalidateQueries({ queryKey: ["entries"] });
        void queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      }
      onOpenChange(false);
    } catch {
      setError(t("feeds.update_failed"));
    } finally {
      setSubmitting(false);
    }
  };

  // 确认合并：把当前订阅并进撞车的那个订阅（保留目标，条目/星标一起挪过去）
  const handleConfirmMerge = async () => {
    if (!feed || !mergePreview?.target || mergingRef.current) return;
    mergingRef.current = true;
    setIsMerging(true);
    setError(null);
    try {
      await mergeFeed(feed.id, mergePreview.target.id);
      try {
        await refreshFeeds([mergePreview.target.id], true);
      } catch {
        // 刷新失败不影响合并结果（条目/星标已并入目标订阅）
      }
      void queryClient.invalidateQueries({ queryKey: ["feeds"] });
      void queryClient.invalidateQueries({ queryKey: ["entries"] });
      void queryClient.invalidateQueries({ queryKey: ["unreadCounts"] });
      setMergePreview(null);
      onOpenChange(false);
    } catch {
      setError(t("feeds.update_failed"));
    } finally {
      mergingRef.current = false;
      setIsMerging(false);
    }
  };

  // 取消合并：回到表单，并把输入框复位回原地址（否则留着被占用的地址易误解）
  const handleCancelMerge = () => {
    setMergePreview(null);
    setError(null);
    setUrl(feed?.url ?? "");
    setUrlEditing(false);
  };

  const handleClose = () => {
    onOpenChange(false);
  };

  const errorBanner = error ? (
    <div
      role="alert"
      className="rounded-[10px] border border-destructive/25 bg-destructive/10 px-3 py-2 text-[12.5px] leading-normal text-destructive"
    >
      {error}
    </div>
  ) : null;

  // 常规分区
  const generalPane = (
    <div className="flex flex-col gap-3 md:gap-3.5">
      <section className={cn(cardClass, "p-3.5 md:p-4")}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="feed-title-input" className={fieldLabelClass}>
            {t("feeds.feed_title")}
          </label>
          <input
            id="feed-title-input"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={feed?.title}
            className={fieldClass}
            autoFocus
          />
          {/* 52-3：清空名称 = 存成默认名称（后端重抓取该源的 feed 标题） */}
          {isResetToDefault && (
            <p className={hintClass}>{t("feeds.title_reset_hint")}</p>
          )}
        </div>
        <div className="mt-3.5 flex flex-col gap-1.5">
          <label htmlFor="feed-url-input" className={fieldLabelClass}>
            {t("feeds.feed_url")}
          </label>
          {/* 52-3：URL 可复制；点「修改」后才可编辑（长地址用单行输入框，聚焦后左右滚动查看） */}
          <div
            className={cn(
              "flex h-10 items-stretch overflow-hidden rounded-[10px] border border-border bg-card",
              "transition-[border-color,box-shadow] focus-within:border-foreground/25 focus-within:ring-[3px] focus-within:ring-foreground/10",
            )}
          >
            <input
              id="feed-url-input"
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              readOnly={!urlEditing}
              title={url}
              placeholder={feed?.url}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              className={cn(
                "min-w-0 flex-1 border-0 bg-transparent px-3 text-[13.5px] whitespace-nowrap outline-none",
                "placeholder:text-muted-foreground/60",
                urlEditing
                  ? "text-foreground"
                  : "cursor-default text-foreground/80",
              )}
            />
            {url.trim() && (
              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(
                    url.trim(),
                    t("actions.copied_feed_url"),
                    t("actions.copy_failed"),
                  )
                }
                title={t("actions.copy_feed_url")}
                aria-label={t("actions.copy_feed_url")}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 border-l border-border/60 px-3 text-[13px] font-medium text-foreground/80",
                  "transition-colors hover:bg-secondary/60 max-md:w-[38px] max-md:justify-center max-md:px-0",
                )}
              >
                <Copy className="size-4" aria-hidden="true" />
                {!isMobile && <span>{t("actions.copy")}</span>}
              </button>
            )}
            {/* 「修改」与「复制」并排：点它切换地址可编辑 */}
            <button
              type="button"
              onClick={() => {
                if (urlEditing) {
                  // 退出编辑：把输入框复位回已保存的地址
                  setUrl(feed?.url ?? "");
                  setUrlEditing(false);
                } else {
                  setUrlEditing(true);
                }
              }}
              title={urlEditing ? t("feeds.url_edit_cancel") : t("feeds.url_edit")}
              aria-label={
                urlEditing ? t("feeds.url_edit_cancel") : t("feeds.url_edit")
              }
              className={cn(
                "flex w-10 shrink-0 items-center justify-center border-l border-border/60 text-muted-foreground",
                "transition-colors hover:bg-secondary/60 hover:text-foreground max-md:w-[38px]",
              )}
            >
              {urlEditing ? (
                <X className="size-4" aria-hidden="true" />
              ) : (
                <Pencil className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
          {urlEditing && (
            <p className={hintClass}>{t("feeds.url_change_hint")}</p>
          )}
        </div>
      </section>
      {/* 16-14：MCP 订阅的取数配置入口（连接/工具 + 编辑按钮，进向导编辑模式） */}
      {isMCPFeed && (
        <section className={cn(cardClass, "px-3.5 py-3 md:px-4")}>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className={rowLabelClass}>{t("feeds.mcp_config_title")}</div>
              {feed?.mcpConfig && (
                <div className="mt-1 truncate text-xs text-muted-foreground">
                  {t("feeds.mcp_config_summary", {
                    target:
                      feed.mcpConfig.kind === "tool"
                        ? (feed.mcpConfig.toolName ?? "")
                        : (feed.mcpConfig.resourceUri ?? ""),
                  })}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setMcpWizardOpen(true)}
              className={cn(
                "h-[30px] shrink-0 rounded-lg border border-border bg-card px-3 text-[12.5px] font-medium text-foreground",
                "transition-colors hover:bg-secondary/60",
              )}
            >
              {t("feeds.mcp_config_edit")}
            </button>
          </div>
        </section>
      )}
    </div>
  );

  // AI 分区
  const aiPane = (
    <div className="flex flex-col gap-3 md:gap-3.5">
      <section className={cn(cardClass, "px-3.5 pb-1.5 pt-2 md:px-4")}>
        <div className="pb-2 pt-0.5 text-xs font-semibold tracking-[0.03em] text-muted-foreground">
          {t("feeds.overrides_group")}
        </div>
        <div className="divide-y divide-border/50">
          <div className={rowClass}>
            <span className={rowLabelClass}>{t("feeds.auto_translate")}</span>
            <TriStateControl
              value={autoTranslate}
              onChange={(v) => setAutoTranslate(v === "smart" ? null : v)}
            />
          </div>
          <div className={rowClass}>
            <span className={rowLabelClass}>{t("feeds.auto_summary")}</span>
            <TriStateControl
              value={autoSummary}
              onChange={(v) => setAutoSummary(v === "smart" ? null : v)}
            />
          </div>
          {/* 自动质量打分：跟随全局类型范围 / 开 / 关 */}
          <div className={rowClass}>
            <span className={rowLabelClass}>{t("feeds.quality_auto_score")}</span>
            <TriStateControl
              value={qualityAutoScore}
              onChange={(v) => setQualityAutoScore(v === "smart" ? null : v)}
            />
          </div>
        </div>
      </section>
      <section className={cn(cardClass, "p-3.5 md:p-4")}>
        <div className="flex items-center justify-between gap-3 pb-2">
          <label
            htmlFor="feed-summary-prompt-reminder"
            className="text-xs font-semibold tracking-[0.03em] text-muted-foreground"
          >
            {t("feeds.summary_prompt_reminder")}
          </label>
          <span
            className={cn(
              "text-xs tabular-nums",
              reminderTooLong ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {t("feeds.summary_prompt_reminder_count", {
              count: reminderLength,
              max: SUMMARY_PROMPT_REMINDER_MAX_LENGTH,
            })}
          </span>
        </div>
        <textarea
          id="feed-summary-prompt-reminder"
          value={summaryPromptReminder}
          onChange={(e) => setSummaryPromptReminder(e.target.value)}
          rows={6}
          className={cn(
            fieldClass,
            "h-auto min-h-[126px] resize-y py-2.5 leading-[1.65]",
          )}
        />
        {reminderTooLong && (
          <p className="mt-1.5 text-xs text-destructive">
            {t("feeds.summary_prompt_reminder_too_long", {
              max: SUMMARY_PROMPT_REMINDER_MAX_LENGTH,
            })}
          </p>
        )}
      </section>
    </div>
  );

  // 阅读分区
  const readingPane = (
    <div className="flex flex-col gap-3 md:gap-3.5">
      <section className={cn(cardClass, "divide-y divide-border/50 px-3.5 py-1 md:px-4")}>
        {/* 正文打开方式：阅读模式（提取正文）/ 原文 */}
        <div className={rowClass}>
          <span className={rowLabelClass}>{t("feeds.reader_mode")}</span>
          <TriStateControl
            value={readerMode}
            onChange={(v) => setReaderMode(v === "smart" ? null : v)}
            onLabel={t("feeds.reader_mode_on")}
            offLabel={t("feeds.reader_mode_off")}
          />
        </div>
        {/* R18 内容：开启后该订阅的条目在列表/预览里整卡模糊，点开详情才清晰 */}
        <div className={rowClass}>
          <div className="min-w-0">
            <div className={rowLabelClass}>{t("feeds.r18_content")}</div>
            <div className="mt-0.5 max-w-[360px] text-xs leading-relaxed text-muted-foreground max-md:max-w-none">
              {t("feeds.r18_content_description")}
            </div>
          </div>
          <HeroSwitch
            isSelected={r18}
            onChange={setR18}
            aria-label={t("feeds.r18_content")}
          />
        </div>
      </section>
    </div>
  );

  // 网络分区
  const networkPane = (
    <div className="flex flex-col gap-3 md:gap-3.5">
      <section className={cn(cardClass, "px-3.5 pb-3 pt-1 md:px-4")}>
        {/* 代理（14 批）：跟随上级（文件夹链 → 全局）/ 走代理 / 直连 */}
        <div className={rowClass}>
          <span className={rowLabelClass}>{t("proxy.override_label")}</span>
          <TriStateControl
            value={proxyMode === "inherit" ? null : proxyMode === "proxy"}
            onChange={(next) =>
              setProxyMode(
                next === null ? "inherit" : next ? "proxy" : "direct",
              )
            }
            inheritLabel={t("proxy.follow_parent")}
            onLabel={t("proxy.use_proxy")}
            offLabel={t("proxy.direct")}
          />
        </div>
        {/* 下面直接显示这一条实际会怎么走 */}
        {shownEffective && (
          <div className="flex justify-end border-t border-border/50 pt-2.5">
            <ProxyEffectiveLine effective={shownEffective} />
          </div>
        )}
      </section>
    </div>
  );

  // 撞车确认卡（不再嵌一层弹窗）
  const conflictPane = mergePreview?.target ? (
    <div className={cn(cardClass, "p-[18px]")}>
      <h3 className="text-[15px] font-semibold text-foreground">
        {t("feeds.url_conflict_title")}
      </h3>
      <p className="mt-2 text-[13px] leading-[1.65] text-muted-foreground">
        {t("feeds.url_conflict_body", {
          target: mergePreview.target.title,
          targetCount: mergePreview.target.entries,
          source: mergePreview.source.title,
          sourceCount: mergePreview.source.entries,
        })}
      </p>
    </div>
  ) : null;

  const paneContent: ReactNode = isConflict
    ? conflictPane
    : section === "general"
      ? generalPane
      : section === "ai"
        ? aiPane
        : section === "reading"
          ? readingPane
          : networkPane;

  const sectionLabel = t(SECTION_LABEL_KEYS[section]);

  const closeButton = (className?: string) => (
    <button
      type="button"
      onClick={handleClose}
      aria-label={t("entry.close")}
      title={t("entry.close")}
      className={cn(
        "flex shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-item-hover hover:text-foreground",
        className,
      )}
    >
      <X className="size-[17px]" aria-hidden="true" />
    </button>
  );

  // 底部操作条：冲突态换成「取消 / 确认合并」，其余为「取消 / 保存」
  const footerButtons = isMobile ? (
    isConflict ? (
      <>
        <button
          type="button"
          onClick={handleCancelMerge}
          className="h-[42px] w-[92px] shrink-0 rounded-[9px] border border-border bg-card text-sm font-medium text-foreground transition-colors hover:bg-secondary/60"
        >
          {t("actions.cancel")}
        </button>
        <button
          type="button"
          onClick={handleConfirmMerge}
          disabled={isMerging}
          className="h-[42px] flex-1 rounded-[9px] bg-primary text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isMerging ? t("settings.saving") : t("feeds.url_merge_confirm")}
        </button>
      </>
    ) : (
      <>
        <button
          type="button"
          onClick={handleClose}
          className="h-[42px] w-[92px] shrink-0 rounded-[9px] border border-border bg-card text-sm font-medium text-foreground transition-colors hover:bg-secondary/60"
        >
          {t("actions.cancel")}
        </button>
        <button
          type="submit"
          disabled={reminderTooLong || submitting}
          className="h-[42px] flex-1 rounded-[9px] bg-primary text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? t("settings.saving") : t("actions.save")}
        </button>
      </>
    )
  ) : isConflict ? (
    <>
      <button
        type="button"
        onClick={handleCancelMerge}
        className="h-9 rounded-[9px] border border-border bg-card px-4 text-[13.5px] font-medium text-foreground transition-colors hover:bg-secondary/60"
      >
        {t("actions.cancel")}
      </button>
      <button
        type="button"
        onClick={handleConfirmMerge}
        disabled={isMerging}
        className="h-9 rounded-[9px] bg-primary px-4 text-[13.5px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isMerging ? t("settings.saving") : t("feeds.url_merge_confirm")}
      </button>
    </>
  ) : (
    <>
      <button
        type="button"
        onClick={handleClose}
        className="h-9 rounded-[9px] border border-border bg-card px-4 text-[13.5px] font-medium text-foreground transition-colors hover:bg-secondary/60"
      >
        {t("actions.cancel")}
      </button>
      <button
        type="submit"
        disabled={reminderTooLong || submitting}
        className="h-9 rounded-[9px] bg-primary px-4 text-[13.5px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? t("settings.saving") : t("actions.save")}
      </button>
    </>
  );

  const identityBlock = (
    <div className="flex min-w-0 items-center gap-2.5">
      <div className="flex size-[38px] shrink-0 items-center justify-center rounded-[11px] border border-border/60 bg-card text-muted-foreground shadow-nf-sm">
        <FeedAvatar iconPath={feed?.iconPath} size={20} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[17px] font-semibold leading-[1.28] tracking-[-0.01em] text-foreground">
          {displayTitle}
        </div>
        {domain && (
          <div className="mt-0.5 truncate text-[11.5px] leading-[1.3] text-muted-foreground">
            {domain}
          </div>
        )}
      </div>
    </div>
  );

  const railIdentityBlock = (
    <div className="flex flex-col gap-2.5 px-2 pb-4">
      <div className="flex size-[38px] items-center justify-center rounded-[11px] border border-border/60 bg-card text-muted-foreground shadow-nf-sm">
        <FeedAvatar iconPath={feed?.iconPath} size={20} />
      </div>
      <div className="min-w-0">
        <div className="line-clamp-2 break-words text-[17px] font-semibold leading-[1.28] tracking-[-0.01em] text-foreground">
          {displayTitle}
        </div>
        {domain && (
          <div className="mt-[3px] truncate text-[11.5px] leading-[1.3] text-muted-foreground">
            {domain}
          </div>
        )}
      </div>
    </div>
  );

  const mobileContent = (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-background safe-area-inset">
      <div className="flex shrink-0 items-center justify-between pb-1.5 pl-4 pr-3 pt-3.5">
        <DialogTitle className="text-xs font-medium tracking-[0.02em] text-muted-foreground">
          {t("feeds.edit_feed")}
        </DialogTitle>
        {closeButton("size-8 rounded-lg")}
      </div>
      <div className="shrink-0 px-4 pb-3.5 pt-0.5">{identityBlock}</div>
      <nav
        role="tablist"
        aria-label={t("feeds.edit_sections_label")}
        className="mx-3.5 mb-3 flex shrink-0 gap-0.5 rounded-[11px] bg-secondary/60 p-[3px]"
      >
        {SECTION_ORDER.map((id) => {
          const Icon = SECTION_ICONS[id];
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={isConflict}
              onClick={() => setSection(id)}
              className={cn(
                "flex h-8 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13px] transition-colors",
                "disabled:cursor-not-allowed disabled:opacity-60",
                active
                  ? "bg-card font-semibold text-foreground shadow-nf-sm ring-1 ring-border/40"
                  : "text-muted-foreground",
              )}
            >
              <Icon className="size-[14px]" aria-hidden="true" strokeWidth={1.7} />
              <span>{t(SECTION_LABEL_KEYS[id])}</span>
            </button>
          );
        })}
      </nav>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pb-[18px]">
        {errorBanner}
        {paneContent}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border/60 bg-card px-3.5 py-2.5">
        {footerButtons}
      </div>
    </div>
  );

  const desktopContent = (
    <div className="flex h-full min-h-0 w-full flex-1">
      <aside className="flex w-[200px] shrink-0 flex-col border-r border-border/60 bg-secondary/40 px-2.5 pb-3 pt-3.5">
        <DialogTitle className="px-2 pb-3 pt-1 text-[12.5px] font-medium tracking-[0.02em] text-muted-foreground">
          {t("feeds.edit_feed")}
        </DialogTitle>
        {railIdentityBlock}
        <nav
          aria-label={t("feeds.edit_sections_label")}
          className="flex flex-col gap-0.5"
        >
          {SECTION_ORDER.map((id) => {
            const Icon = SECTION_ICONS[id];
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "true" : undefined}
                disabled={isConflict}
                onClick={() => setSection(id)}
                className={cn(
                  "flex h-8 w-full items-center gap-[9px] rounded-lg px-2.5 text-left text-[13.5px] transition-colors",
                  "disabled:cursor-not-allowed disabled:opacity-60",
                  active
                    ? "bg-item-active font-semibold text-foreground"
                    : "text-muted-foreground hover:bg-item-hover hover:text-foreground",
                )}
              >
                <Icon
                  className="size-[15px] shrink-0"
                  aria-hidden="true"
                  strokeWidth={1.7}
                />
                <span className="truncate">{t(SECTION_LABEL_KEYS[id])}</span>
              </button>
            );
          })}
        </nav>
        <div className="flex-1" />
      </aside>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border/60 bg-background pl-[22px] pr-3.5">
          <h2 className="text-[15.5px] font-semibold tracking-[-0.005em] text-foreground">
            {sectionLabel}
          </h2>
          {closeButton("size-8 rounded-lg")}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pb-[22px] pt-[18px]">
          {errorBanner}
          {paneContent}
        </div>
        <footer className="flex min-h-[60px] shrink-0 items-center justify-end gap-2 border-t border-border/60 bg-background px-5 py-3">
          {footerButtons}
        </footer>
      </section>
    </div>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={cn(
            "p-0 gap-0 overflow-hidden",
            isMobile
              ? "!inset-0 !translate-x-0 !translate-y-0 h-dvh w-full max-w-none max-h-none rounded-none border-0 bg-background shadow-none"
              : "w-[800px] max-w-[calc(100vw-32px)] h-[680px] max-h-[calc(100dvh-40px)] rounded-3xl border border-border/70 bg-background shadow-nf-md",
          )}
        >
          {isMobile ? (
            <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col">
              {mobileContent}
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="flex h-full min-h-0">
              {desktopContent}
            </form>
          )}
        </DialogContent>
      </Dialog>
      {isMCPFeed && (
        <MCPSubscriptionWizard
          open={mcpWizardOpen}
          onOpenChange={setMcpWizardOpen}
          servers={[]}
          editFeed={feed}
          onCreated={() => {
            void queryClient.invalidateQueries({ queryKey: ["feeds"] });
          }}
        />
      )}
    </>
  );
}