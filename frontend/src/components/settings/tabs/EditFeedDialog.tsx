import { useState, useEffect, useRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import {
  FormDialogBody,
  FormDialogContent,
  FormDialogFooter,
  FormDialogHeader,
} from "@/components/ui/form-dialog";
import { useUpdateFeed, useUpdateFeedAI } from "@/hooks/useFeeds";
import { copyToClipboard } from "@/stores/toast-store";
import { useUpdateFeedProxy, useProxySources } from "@/hooks/useProxySources";
import { TriStateControl } from "@/components/ui/tri-state-control";
import { Switch } from "@/components/ui/switch";
import { TextArea } from "@heroui/react";
import { Select } from "@/components/ui/select";
import { ProxyEffectiveLine } from "@/components/settings/ProxyEffectiveLine";
import {
  GroupLabel,
  SettingRow,
} from "@/components/settings/settings-primitives";
import { MCPSubscriptionWizard } from "@/components/settings/tabs/MCPSubscriptionWizard";
import { usePluginCatalog, findPluginById } from "@/plugins/usePluginCatalog";
import { cn } from "@/lib/utils";
import { Copy, Pencil, X } from "lucide-react";
import type { Feed, ProxyEffective, ProxyMode } from "@/types/api";
import type { SyncFeedField } from "@/plugins/types";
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

/** 字段出现在编辑弹层：contexts 缺省视为 edit（与 SDK 契约一致）。 */
function fieldShowsInEdit(field: SyncFeedField): boolean {
  const contexts = field.contexts ?? ["edit"];
  return contexts.includes("edit");
}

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
  // 同步源插件托管的订阅：标题 / 地址 / 额外字段都回写同步源，本地只保留展示设置。
  const isPluginSource = feed?.sourceType === "plugin";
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
  // 当前表单属于哪一条订阅：只在打开弹层 / 切换到另一 feed（id 变化）时整表初始化；
  // 同一打开会话内后台 refetch 带来的 feed prop 更新不整表复位。
  const sessionFeedIdRef = useRef<string | null>(null);
  // 同步字段 dirty 标记：用户在本会话内改过的字段，后台最新 syncFields 不再覆盖其输入值
  const syncFieldDirtyRef = useRef<Record<string, boolean>>({});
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
  // 同步源额外字段当前值（字段 id → 文本；空串 = 清除）
  const [syncFieldValues, setSyncFieldValues] = useState<Record<string, string>>({});
  const updateFeed = useUpdateFeed();
  const updateFeedAI = useUpdateFeedAI();
  const updateFeedProxy = useUpdateFeedProxy();
  const queryClient = useQueryClient();
  // 同步源能力声明：按订阅上的 pluginId 从插件目录取 `sync.feedFields`（通用渲染，不写死字段）
  const { data: plugins } = usePluginCatalog();
  const syncPlugin = findPluginById(plugins, feed?.syncSource?.pluginId);
  const syncFields = useMemo(() => {
    if (!isPluginSource) return [];
    return (syncPlugin?.sync?.feedFields ?? []).filter(fieldShowsInEdit);
  }, [isPluginSource, syncPlugin]);
  // 通用插件生命周期：同步源插件停用/不可用时，远端字段只读保留、仅允许保存本地设置。
  // plugins 尚未加载（undefined）时不提前锁死；目录返回后若插件已停用/缺失则进入只读态。
  const syncPluginUnavailable = Boolean(
    isPluginSource && plugins !== undefined && !syncPlugin?.enabled,
  );
  const syncPluginLabel =
    syncPlugin?.name ??
    feed?.syncSource?.label ??
    feed?.syncSource?.pluginId ??
    "";
  // 16-14：MCP 订阅的取数配置走向导编辑模式（AI 栏不另起入口）
  const [mcpWizardOpen, setMcpWizardOpen] = useState(false);
  const isMCPFeed = feed?.sourceType === "mcp";
  // 一览里拿这一条的实际生效结果（打开弹窗就能看到「来自：文件夹『技术』」，不用先保存一次）
  const { data: proxySources } = useProxySources(Boolean(feed));
  const reminderLength = Array.from(summaryPromptReminder).length;
  const reminderTooLong = reminderLength > SUMMARY_PROMPT_REMINDER_MAX_LENGTH;

  // 整表初始化：仅弹层打开（feed 由 null 进入）或切换到另一条订阅（id 变化）时跑；
  // 同一打开会话内 feed prop 因后台轻量同步 / 晚到 refetch 更新，不复位用户已输入的内容。
  useEffect(() => {
    if (!feed) {
      sessionFeedIdRef.current = null;
      return;
    }
    if (sessionFeedIdRef.current === feed.id) return;
    sessionFeedIdRef.current = feed.id;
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
    syncFieldDirtyRef.current = {};
    const values: Record<string, string> = {};
    for (const [fieldId, fieldValue] of Object.entries(feed.syncFields ?? {})) {
      values[fieldId] = fieldValue ?? "";
    }
    setSyncFieldValues(values);
  }, [feed]);

  // 额外字段初始值：订阅当前值 > 插件声明缺省值 > 空串（声明字段在目录落地后补齐缺省）。
  // 用户改过的 dirty 字段不参与兜底；未改字段的最新值由下面的会话内合并 effect 同步。
  useEffect(() => {
    if (!feed) return;
    setSyncFieldValues((prev) => {
      const next: Record<string, string> = { ...prev };
      let changed = false;
      for (const field of syncFields) {
        if (syncFieldDirtyRef.current[field.id]) continue;
        if (next[field.id] === undefined) {
          next[field.id] = feed.syncFields?.[field.id] ?? field.default ?? "";
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [syncFields, feed]);

  // 同一打开会话内 feed prop 更新：只合并用户尚未改过的 syncFields；已 dirty 的字段保留输入值，
  // 最新 syncFields 没有值（undefined）时沿用当前值（初始化时已取当前值或声明缺省）。
  useEffect(() => {
    if (!feed || sessionFeedIdRef.current !== feed.id) return;
    setSyncFieldValues((prev) => {
      let changed = false;
      const next: Record<string, string> = { ...prev };
      for (const field of syncFields) {
        if (syncFieldDirtyRef.current[field.id]) continue;
        const latest = feed.syncFields?.[field.id];
        if (latest !== undefined && next[field.id] !== latest) {
          next[field.id] = latest;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [feed, syncFields]);

  // 没保存过就以一览里的生效结果为准（保存后由 PATCH 的回显覆盖它）
  const shownEffective =
    effective ??
    proxySources?.feeds.find((item) => item.id === feed?.id)?.effective ??
    null;

  // 52-3：名称清空 = 恢复默认名称（后端重新抓一次取 feed 标题，抓不到退可读域名名）。
  // 原先这里直接 `!title.trim()` 拦死，清空后保存按钮点不动。
  const isResetToDefault = open && title.trim() === "";

  // 同步源额外字段控件：类型由插件声明决定，宿主只透传原始文本（不解析 / 不执行内容）。
  const renderSyncFieldControl = (field: SyncFeedField, disabled: boolean) => {
    const value = syncFieldValues[field.id] ?? "";
    const setValue = (next: string) => {
      syncFieldDirtyRef.current[field.id] = true;
      setSyncFieldValues((prev) => ({ ...prev, [field.id]: next }));
    };
    const inputId = `sync-field-${field.id}`;
    if (field.type === "textarea") {
      return (
        <TextArea
          id={inputId}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={field.placeholder}
          disabled={disabled}
          rows={3}
          className="w-full text-sm"
        />
      );
    }
    if (field.type === "select") {
      return (
        <Select
          ariaLabel={field.label}
          value={value}
          onChange={setValue}
          disabled={disabled}
          options={(field.options ?? []).map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          placeholder={field.placeholder}
        />
      );
    }
    return (
      <input
        id={inputId}
        type={field.type === "password" ? "password" : "text"}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={field.placeholder}
        disabled={disabled}
        autoComplete="off"
        className={cn(
          "w-full rounded-field border border-border bg-background px-3 py-2 text-sm",
          "focus:outline-none focus:ring-2 focus:ring-primary/50",
          "placeholder:text-muted-foreground",
          "disabled:cursor-not-allowed disabled:bg-secondary/50 disabled:text-muted-foreground",
        )}
      />
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feed || reminderTooLong || submitting) return;

    setError(null);
    const trimmedUrl = url.trim();
    const urlChanged = trimmedUrl !== feed.url;
    if (urlChanged && !isValidFeedUrl(trimmedUrl)) {
      setError(t("feeds.url_invalid"));
      return;
    }

    setSubmitting(true);
    try {
      // 同步源托管订阅：不走本地合并预览，单次 PUT 把标题 / 地址 / 额外字段一起回写同步源；
      // 远端拒绝（含重复地址 / 嵌套规则等）时后端原样带 message，这里直接回显，不弹合并。
      if (isPluginSource) {
        if (syncPluginUnavailable) {
          // 插件停用/不可用期间远端字段只读：仅提交本地字段，后端通用网关只改本地列。
          await updateFeed.mutateAsync({
            id: feed.id,
            title: feed.title,
            folderId: feed.folderId,
            summaryPromptReminder,
          });
        } else {
          const syncFieldMap: Record<string, string> = {};
          for (const field of syncFields) {
            syncFieldMap[field.id] = syncFieldValues[field.id] ?? "";
          }
          await updateFeed.mutateAsync({
            id: feed.id,
            title: title.trim(),
            folderId: feed.folderId,
            summaryPromptReminder,
            url: trimmedUrl,
            syncFields: syncFieldMap,
          });
        }
      } else if (urlChanged) {
        // 本地 RSS：改地址先撞车探测，命中走内联「确认合并」；
        // 地址失败则其它字段一个都不写，避免“部分保存成功却提示更新失败”的误导。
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
      } else {
        await updateFeed.mutateAsync({
          id: feed.id,
          title: title.trim(),
          folderId: feed.folderId,
          summaryPromptReminder,
        });
      }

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
    } catch (err) {
      // 同步源托管订阅：远端 / 上游拒绝的原文由宿主原样回显；本地 RSS 仍走通用兜底文案。
      if (isPluginSource && err instanceof ApiError && err.message) {
        setError(err.message);
      } else {
        setError(t("feeds.update_failed"));
      }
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
  };

  const handleClose = () => {
    onOpenChange(false);
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <FormDialogContent>
        <FormDialogHeader>
          <DialogTitle>{t("feeds.edit_feed")}</DialogTitle>
        </FormDialogHeader>
        {mergePreview?.target ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <FormDialogBody>
              <div className="space-y-1">
              <h3 className="text-sm font-medium text-foreground">
                {t("feeds.url_conflict_title")}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t("feeds.url_conflict_body", {
                  target: mergePreview.target.title,
                  targetCount: mergePreview.target.entries,
                  source: mergePreview.source.title,
                  sourceCount: mergePreview.source.entries,
                })}
              </p>
            </div>
              {error && (
                <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error}
                </div>
              )}
            </FormDialogBody>
            <FormDialogFooter>
              <button
                type="button"
                onClick={handleCancelMerge}
                className={cn(
                  "rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors",
                  "border border-border bg-background hover:bg-secondary",
                )}
              >
                {t("actions.cancel")}
              </button>
              <button
                type="button"
                onClick={handleConfirmMerge}
                disabled={isMerging}
                className={cn(
                  "rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors",
                  "bg-primary text-primary-foreground hover:bg-primary/90",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                )}
              >
                {isMerging ? t("settings.saving") : t("feeds.url_merge_confirm")}
              </button>
            </FormDialogFooter>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <FormDialogBody>
          {syncPluginUnavailable && (
            <div
              data-slot="sync-plugin-paused"
              className="rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
            >
              {t("feeds.sync_plugin_paused_edit_hint", {
                plugin: syncPluginLabel,
              })}
            </div>
          )}
          <div className="space-y-2">
            <label
              htmlFor="feed-title-input"
              className="text-sm font-medium text-foreground"
            >
              {t("feeds.feed_title")}
            </label>
            <input
              id="feed-title-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={feed?.title}
              readOnly={syncPluginUnavailable}
              aria-disabled={syncPluginUnavailable || undefined}
              className={cn(
                "w-full rounded-field border border-border bg-background px-3 py-2 text-sm",
                "focus:outline-none focus:ring-2 focus:ring-primary/50",
                "placeholder:text-muted-foreground",
                syncPluginUnavailable &&
                  "cursor-not-allowed bg-secondary/50 text-muted-foreground focus:ring-0",
              )}
              autoFocus={!syncPluginUnavailable}
            />
            {/* 52-3：清空名称 = 存成默认名称（后端重抓取该源的 feed 标题） */}
            {isResetToDefault && (
              <p className="text-xs text-muted-foreground">
                {t("feeds.title_reset_hint")}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="feed-url-input"
                className="text-sm font-medium text-foreground"
              >
                {t("feeds.feed_url")}
              </label>
            </div>
            {/* 52-3：URL 可复制；点「修改」后才可编辑（长地址用单行输入框，聚焦后左右滚动查看） */}
            <div className="flex items-center gap-2">
              <input
                id="feed-url-input"
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                readOnly={!urlEditing || syncPluginUnavailable}
                aria-disabled={syncPluginUnavailable || undefined}
                title={url}
                placeholder={feed?.url}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                className={cn(
                  "min-w-0 flex-1 rounded-field border border-border px-3 py-2 text-sm",
                  "whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-primary/50",
                  "placeholder:text-muted-foreground",
                  urlEditing
                    ? "bg-background"
                    : "cursor-default bg-secondary/50 text-muted-foreground",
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
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-[var(--radius)]",
                    "border border-border bg-background text-muted-foreground",
                    "transition-colors hover:bg-secondary hover:text-foreground",
                  )}
                >
                  <Copy className="size-4" />
                </button>
              )}
              {/* 「修改」与「复制」并排、同款方形图标按钮：点它切换地址可编辑（默认只读展示） */}
              <button
                type="button"
                disabled={syncPluginUnavailable}
                onClick={() => {
                  if (syncPluginUnavailable) return;
                  if (urlEditing) {
                    // 退出编辑：把输入框复位回已保存的地址
                    setUrl(feed?.url ?? "");
                    setUrlEditing(false);
                  } else {
                    setUrlEditing(true);
                  }
                }}
                title={
                  syncPluginUnavailable
                    ? t("feeds.sync_plugin_fields_locked")
                    : urlEditing
                      ? t("feeds.url_edit_cancel")
                      : t("feeds.url_edit")
                }
                aria-label={
                  syncPluginUnavailable
                    ? t("feeds.sync_plugin_fields_locked")
                    : urlEditing
                      ? t("feeds.url_edit_cancel")
                      : t("feeds.url_edit")
                }
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-[var(--radius)]",
                  "border border-border bg-background text-muted-foreground",
                  "transition-colors hover:bg-secondary hover:text-foreground",
                  "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background",
                )}
              >
                {urlEditing && !syncPluginUnavailable ? (
                  <X className="size-4" />
                ) : (
                  <Pencil className="size-4" />
                )}
              </button>
            </div>
            {urlEditing && !syncPluginUnavailable && (
              <p className="text-xs text-muted-foreground">
                {t("feeds.url_change_hint")}
              </p>
            )}
          </div>
          {/* 16-14：MCP 订阅的取数配置入口（连接/工具 + 编辑按钮，进向导编辑模式） */}
          {isMCPFeed && (
            <div className="space-y-2 rounded-field border border-border px-3 py-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-foreground">
                  {t("feeds.mcp_config_title")}
                </span>
                <button
                  type="button"
                  onClick={() => setMcpWizardOpen(true)}
                  className={cn(
                    "rounded-[var(--radius)] px-3 py-1.5 text-xs font-medium transition-colors",
                    "border border-border bg-background hover:bg-secondary",
                  )}
                >
                  {t("feeds.mcp_config_edit")}
                </button>
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {feed?.mcpConfig
                  ? t("feeds.mcp_config_summary", {
                      target:
                        feed.mcpConfig.kind === "tool"
                          ? (feed.mcpConfig.toolName ?? "")
                          : (feed.mcpConfig.resourceUri ?? ""),
                    })
                  : null}
              </div>
            </div>
          )}
          {/* 同步源额外字段：声明来自插件 manifest 的 sync.feedFields，宿主通用渲染、原样回传 */}
          {isPluginSource && syncFields.length > 0 && (
            <div className="space-y-3">
              <GroupLabel>{t("feeds.sync_fields_title")}</GroupLabel>
              {syncFields.map((field) => (
                <div key={field.id} className="space-y-1">
                  <label
                    htmlFor={`sync-field-${field.id}`}
                    className="block text-sm font-medium text-foreground"
                  >
                    {field.label}
                    {field.required && <span className="text-destructive"> *</span>}
                  </label>
                  {renderSyncFieldControl(field, syncPluginUnavailable)}
                  {field.help && (
                    <p className="text-[11px] text-muted-foreground/70">
                      {field.help}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <label
                htmlFor="feed-summary-prompt-reminder"
                className="text-sm font-medium text-foreground"
              >
                {t("feeds.summary_prompt_reminder")}
              </label>
              <span
                className={cn(
                  "text-xs",
                  reminderTooLong
                    ? "text-destructive"
                    : "text-muted-foreground",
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
                "min-h-28 w-full resize-y rounded-field border border-border bg-background px-3 py-2 text-sm",
                "focus:outline-none focus:ring-2 focus:ring-primary/50",
                "placeholder:text-muted-foreground",
              )}
            />
            {reminderTooLong && (
              <p className="text-xs text-destructive">
                {t("feeds.summary_prompt_reminder_too_long", {
                  max: SUMMARY_PROMPT_REMINDER_MAX_LENGTH,
                })}
              </p>
            )}
          </div>
          {error && (
            <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
          {/* 订阅级 AI / 代理覆盖：单独成一块，不要和底部按钮挤在一行 */}
          <div className="border-t border-border/60 pt-1">
            <GroupLabel>{t("feeds.overrides_group")}</GroupLabel>
            <div className="divide-y divide-border/50">
              <SettingRow label={t("feeds.auto_translate")}>
                <TriStateControl
                  value={autoTranslate}
                  onChange={(v) => setAutoTranslate(v === "smart" ? null : v)}
                />
              </SettingRow>
              <SettingRow label={t("feeds.auto_summary")}>
                <TriStateControl
                  value={autoSummary}
                  onChange={(v) => setAutoSummary(v === "smart" ? null : v)}
                />
              </SettingRow>
              {/* 自动质量打分：跟随全局类型范围 / 开 / 关 */}
              <SettingRow label={t("feeds.quality_auto_score")}>
                <TriStateControl
                  value={qualityAutoScore}
                  onChange={(v) => setQualityAutoScore(v === "smart" ? null : v)}
                />
              </SettingRow>
              {/* 正文打开方式：阅读模式（提取正文）/ 原文 */}
              <SettingRow label={t("feeds.reader_mode")}>
                <TriStateControl
                  value={readerMode}
                  onChange={(v) => setReaderMode(v === "smart" ? null : v)}
                  onLabel={t("feeds.reader_mode_on")}
                  offLabel={t("feeds.reader_mode_off")}
                />
              </SettingRow>
              {/* R18 内容：开启后该订阅的条目在列表/预览里整卡模糊，点开详情才清晰 */}
              <SettingRow
                label={t("feeds.r18_content")}
                hint={t("feeds.r18_content_description")}
              >
                <Switch checked={r18} onCheckedChange={setR18} />
              </SettingRow>
              {/* 代理（14 批）：跟随上级（文件夹链 → 全局）/ 走代理 / 直连；下面直接显示这一条实际会怎么走 */}
              <SettingRow label={t("proxy.override_label")}>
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
              </SettingRow>
            </div>
            <div className="flex justify-end px-1 pb-1 pt-1">
              <ProxyEffectiveLine effective={shownEffective} />
            </div>
          </div>

          </FormDialogBody>

          {/* 底部按钮区：固定不随表单主体滚动 */}
          <FormDialogFooter>
            <button
              type="button"
              onClick={handleClose}
              className={cn(
                "rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors",
                "border border-border bg-background hover:bg-secondary",
              )}
            >
              {t("actions.cancel")}
            </button>
            <button
              type="submit"
              disabled={reminderTooLong || submitting}
              className={cn(
                "rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors",
                "bg-primary text-primary-foreground hover:bg-primary/90",
                "disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              {submitting ? t("settings.saving") : t("actions.save")}
            </button>
          </FormDialogFooter>
        </form>
        )}
      </FormDialogContent>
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
