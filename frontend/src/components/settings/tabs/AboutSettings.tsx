import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  ProgressBar,
  ToggleButton,
  ToggleButtonGroup,
} from "@heroui/react";
import {
  AlertCircle,
  Bug,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  Sparkles,
} from "lucide-react";
import {
  SectionCard,
  SettingRow,
} from "@/components/settings/settings-primitives";
import { Switch } from "@/components/ui/switch";
import {
  useUpdateCheckStore,
  type UpdateErrorKind,
} from "@/stores/update-check-store";
import {
  applyUpdate,
  getUpdateStatus,
  setUpdateChannel,
} from "@/api";
import type {
  UpdateChannel,
  UpdateResult,
  UpdateStatus,
} from "@/types/settings";
import { cn } from "@/lib/utils";

const version =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";

const TECH_STACK = "React · TypeScript · Go · SQLite";

function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateTime(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 || value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** 更新器仍在推进中的阶段；进入 idle / failed 即停止轮询。 */
const ACTIVE_UPDATE_STATES = new Set([
  "downloading",
  "verifying",
  "extracting",
  "backing_up",
  "switching",
  "restarting",
]);

const PROGRESS_KEYS: Record<string, string> = {
  downloading: "update.progress_downloading",
  verifying: "update.progress_verifying",
  extracting: "update.progress_extracting",
  backing_up: "update.progress_backing_up",
  switching: "update.progress_switching",
  restarting: "update.progress_restarting",
};

const BLOCKED_KEYS: Record<string, string> = {
  not_managed: "update.blocked_not_managed",
  no_manifest: "update.blocked_no_manifest",
  no_asset: "update.blocked_no_asset",
  schema_too_new: "update.blocked_schema_too_new",
  channel_mismatch: "update.blocked_channel_mismatch",
};

const SOURCE_KEYS: Record<string, string> = {
  seed: "update.version_source_seed",
  self: "update.version_source_self",
  local: "update.version_source_local",
};

function emptyStatus(state: string, targetVersion: string): UpdateStatus {
  return {
    state,
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    targetVersion,
    error: "",
    updatedAt: new Date().toISOString(),
  };
}

function GithubMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
    >
      <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 015.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.35.78 1.05.78 2.12 0 1.53-.01 2.76-.01 3.14 0 .31.21.68.8.56A11.5 11.5 0 0023.5 12C23.5 5.73 18.27.5 12 .5z" />
    </svg>
  );
}

const LINKS = [
  {
    key: "repo",
    href: "https://github.com/kue02/Krss",
    icon: GithubMark,
  },
  {
    key: "issues",
    href: "https://github.com/kue02/Krss/issues",
    icon: Bug,
  },
  {
    key: "releases",
    href: "https://github.com/kue02/Krss/releases",
    icon: Sparkles,
  },
] as const;

/**
 * 失败原因对应的提示文案。分类在 store 里做（只按 HTTP 状态码），
 * 这里只负责把分类翻成人话 —— i18n 不该进 store。
 */
const ERROR_HINT_KEYS: Record<UpdateErrorKind, string> = {
  rateLimited: "update.check_rate_limited",
  notFound: "update.check_not_found",
  generic: "update.check_failed_hint",
};

export function AboutSettings() {
  const { t } = useTranslation();

  // 状态全部来自全局 store：进主页时已经检查过，这里打开不该再打一次接口，
  // 也不该显示一份和右下角提示不一致的结果。
  const status = useUpdateCheckStore((state) => state.status);
  const result = useUpdateCheckStore((state) => state.result);
  const errorKind = useUpdateCheckStore((state) => state.errorKind);
  const errorMessage = useUpdateCheckStore((state) => state.errorMessage);
  const checkedAtMs = useUpdateCheckStore((state) => state.checkedAt);
  const check = useUpdateCheckStore((state) => state.check);
  const setDetailOpen = useUpdateCheckStore((state) => state.setDetailOpen);
  const autoCheckUpdate = useUpdateCheckStore((state) => state.autoCheckUpdate);
  const setAutoCheckUpdate = useUpdateCheckStore(
    (state) => state.setAutoCheckUpdate,
  );

  // 进「关于」页补一次检查：store 里有 30 分钟节流，刚在主页查过就直接返回。
  // 关掉「自动检查更新」后不再自动补查；进来后想看状态可手动点「重新检查」。
  useEffect(() => {
    if (!autoCheckUpdate) return;
    void check();
  }, [check, autoCheckUpdate]);

  const checkedAt = checkedAtMs === null ? null : new Date(checkedAtMs);

  // 自更新（容器内）状态：通道切换 / 立即更新 / 进度轮询。
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  // 通道以 /api/update/status 返回的后端持久化值为准：检查失败时 result 可能为空
  // 或停留在旧通道，不能再拿 result 回落成 stable，否则界面会把开发版显示成稳定版、
  // 而且点「稳定版」还会被当成已选中而忽略。
  const channel: UpdateChannel =
    updateStatus?.channel === "dev" ||
    updateStatus?.channel === "stable"
      ? updateStatus.channel
      : result?.channel === "dev"
        ? "dev"
        : "stable";
  const [channelBusy, setChannelBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<"apply" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshStatus = useCallback(async (): Promise<UpdateStatus | null> => {
    try {
      const next = await getUpdateStatus();
      setUpdateStatus(next);
      return next;
    } catch {
      // 服务重启期间状态接口会失败（连接被拒/超时），交给轮询重试，不打扰用户。
      return null;
    }
  }, []);

  // 进关于页先读一次状态：可能刷新页面时后台还在下载/重启，也可能是启动失败自动回滚后的结果。
  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const activeState =
    !!updateStatus && ACTIVE_UPDATE_STATES.has(updateStatus.state);

  // 有进行中的阶段就轮询；restarting 期间接口会失败，失败也继续等它回来。
  // 回到 idle/failed 后停轮询，并强刷一次版本信息（新版本号 / 上次结果）。
  useEffect(() => {
    if (!activeState) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      const next = await refreshStatus();
      if (cancelled) return;
      if (next && (next.state === "idle" || next.state === "failed")) {
        if (next.state === "failed" && next.error) {
          setActionError(next.error);
        }
        void check({ force: true });
        return;
      }
      timer = setTimeout(() => {
        void tick();
      }, 1000);
    };

    timer = setTimeout(() => {
      void tick();
    }, 600);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeState, refreshStatus, check]);

  const describeActionError = (message: string): string => {
    if (message.includes("schema_too_new")) {
      return t("update.blocked_schema_too_new");
    }
    if (message.includes("not_managed")) {
      return t("update.blocked_not_managed");
    }
    if (message.includes("no_asset")) {
      return t("update.blocked_no_asset");
    }
    return message;
  };

  const handleChannelChange = async (next: UpdateChannel) => {
    if (next === channel || channelBusy || activeState) return;
    setChannelBusy(true);
    setActionError(null);
    try {
      await setUpdateChannel(next);
      // 即使随后检查失败，后端通道已经切换成功，先同步选中态。
      setUpdateStatus((prev) =>
        prev ? { ...prev, channel: next } : prev,
      );
      await refreshStatus();
      await check({ force: true });
    } catch (error) {
      setActionError(
        `${t("update.channel_switch_failed")}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setChannelBusy(false);
    }
  };

  const handleApply = async () => {
    if (!result || actionBusy || activeState) return;
    const targetVersion = result.targetVersion ?? "";
    setActionBusy("apply");
    setActionError(null);
    try {
      await applyUpdate();
      // 后端在返回 202 前已同步写下 downloading 状态；读取失败时先乐观进入下载态。
      const next = await refreshStatus();
      if (!next) setUpdateStatus(emptyStatus("downloading", targetVersion));
    } catch (error) {
      setActionError(
        `${t("update.install_start_failed")}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setActionBusy(null);
    }
  };

  const checking = status === "checking";

  // 版本号统一取后端上报的当前版本：前端构建期注入的 __APP_VERSION__ 和后端
  // 编译进二进制的 config.AppVersion 可能不同（自建镜像尤其常见），
  // 同页显示两个不同版本会让人以为哪儿出错了。
  const currentVersion = result?.currentVersion ?? version;

  const canSelfUpdate = !!result?.canSelfUpdate;
  // 不提供降级：只有当前通道存在比当前更新的版本时才出现安装入口；
  // 切回稳定版而稳定版更旧时只显示「已是最新」，等下一个稳定版发布。
  const showInstall = !!result && result.hasUpdate;
  const blockedReason = result?.blockedReason ?? "";
  const blockedText = blockedReason
    ? t(BLOCKED_KEYS[blockedReason] ?? "update.blocked_generic")
    : null;
  const lastResult: UpdateResult | null =
    updateStatus?.lastResult ?? result?.lastResult ?? null;
  const progressPercent = Math.max(
    0,
    Math.min(100, updateStatus?.progress ?? 0),
  );
  const busy = actionBusy !== null || channelBusy || activeState;
  const actionButtonClass =
    "shrink-0 border border-foreground bg-foreground text-background shadow-none hover:bg-foreground/90";
  const installLabel =
    actionBusy === "apply"
      ? t("update.starting_update")
      : t("update.install_now");

  // 版本行提示：版本来源 · 检查状态 · 上次检查时间；提交 / 构建时间附在末尾。
  const hintSegments: string[] = [];
  if (result?.versionSource) {
    hintSegments.push(
      t(SOURCE_KEYS[result.versionSource] ?? "update.version_source_local"),
    );
  }
  if (checking) {
    hintSegments.push(t("update.checking"));
  } else if (status === "error") {
    hintSegments.push(t("update.check_failed"));
  }
  // 重新检查期间保留上次查到的结果：有更新是事实，不随 loading 变。
  if (result && (checking || status === "success")) {
    if (result.hasUpdate) {
      hintSegments.push(t("update.has_update_short"));
      if (result.latestVersion) hintSegments.push(result.latestVersion);
    } else {
      hintSegments.push(t("update.up_to_date_short"));
    }
  }
  if (
    status === "success" &&
    result &&
    !result.hasUpdate &&
    result.channel === "stable" &&
    result.currentAheadOfChannel
  ) {
    hintSegments.push(t("update.ahead_of_stable_hint"));
  }
  if (checkedAt) {
    hintSegments.push(t("update.checked_at", { time: formatTime(checkedAt) }));
  }
  const metaParts: string[] = [];
  if (result?.currentCommit) metaParts.push(result.currentCommit.slice(0, 7));
  if (result?.currentBuiltAt) metaParts.push(formatDateTime(result.currentBuiltAt));

  return (
    <SectionCard
      icon={<Info className="size-4" strokeWidth={1.75} />}
      title={t("about.group_title")}
    >
      <div className="divide-y divide-border/50">
        {/* 版本：当前版本号 + 检查状态 / 上次检查时间，右侧重新检查与更新入口 */}
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 py-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
              <span className="font-medium">{t("about.version")}</span>
              <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-xs leading-normal text-foreground">
                v{currentVersion}
              </span>
            </div>
            {(hintSegments.length > 0 || metaParts.length > 0) && (
              <div className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                {hintSegments.map((segment, index) => (
                  <span key={index}>
                    {index > 0 && (
                      <span aria-hidden className="mx-1 text-border">·</span>
                    )}
                    {segment}
                  </span>
                ))}
                {metaParts.map((part, index) => (
                  <span key={`meta-${index}`}>
                    {hintSegments.length > 0 || index > 0 ? (
                      <span aria-hidden className="mx-1 text-border">·</span>
                    ) : null}
                    {part}
                  </span>
                ))}
              </div>
            )}
            {showInstall && !canSelfUpdate && blockedText && (
              <div className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                {blockedText}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {showInstall && canSelfUpdate && (
              <Button
                size="sm"
                className={actionButtonClass}
                isDisabled={busy}
                onPress={() => void handleApply()}
              >
                {actionBusy === "apply" ? (
                  <span className="flex items-center gap-1.5">
                    <Loader2 className="size-3.5 animate-spin" />
                    {installLabel}
                  </span>
                ) : (
                  installLabel
                )}
              </Button>
            )}
            {status === "success" && result?.releaseUrl && (
              <a
                href={result.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-field px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
              >
                {t("update.open_on_github")}
                <ExternalLink className="size-3.5" strokeWidth={1.75} />
              </a>
            )}
            {status === "success" && result && (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onPress={() => setDetailOpen(true)}
              >
                {t("update.view_details")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              isDisabled={checking}
              onPress={() => void check({ force: true })}
            >
              {checking ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("update.checking")}
                </span>
              ) : result ? (
                t("update.recheck")
              ) : (
                t("update.check_now")
              )}
            </Button>
          </div>
        </div>

        {/* 更新通道 */}
        <SettingRow
          label={t("update.channel")}
          hint={t("update.channel_desc")}
          hintMode="inline"
        >
          <div className="flex items-center gap-2">
            {channelBusy && (
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            )}
            <ToggleButtonGroup
              selectionMode="single"
              size="sm"
              selectedKeys={new Set([channel])}
              isDisabled={channelBusy || actionBusy !== null || activeState}
              onSelectionChange={(keys) => {
                const first = [...keys].map(String)[0];
                if (first === "stable" || first === "dev") {
                  void handleChannelChange(first);
                }
              }}
            >
              <ToggleButton id="stable">
                {t("update.channel_stable")}
              </ToggleButton>
              <ToggleButton id="dev">{t("update.channel_dev")}</ToggleButton>
            </ToggleButtonGroup>
          </div>
        </SettingRow>

        {/* 自动检查更新 */}
        <SettingRow label={t("update.auto_check")}>
          <Switch
            checked={autoCheckUpdate}
            onCheckedChange={setAutoCheckUpdate}
            aria-label={t("update.auto_check")}
          />
        </SettingRow>

        {/* 链接 */}
        <SettingRow
          label={t("about.links")}
          hint={`GPL v2 · ${TECH_STACK}`}
          hintMode="inline"
        >
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {LINKS.map(({ key, href, icon: Icon }) => (
              <a
                key={key}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-field border border-border/70 bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-secondary/60"
              >
                <Icon className="size-3.5 text-muted-foreground" />
                {t(`about.${key}`)}
                <ExternalLink className="size-3 text-muted-foreground" strokeWidth={1.75} />
              </a>
            ))}
          </div>
        </SettingRow>
      </div>

      {/* 自更新进行中：进度条 */}
      {updateStatus && activeState && (
        <div className="space-y-2 border-t border-border/50 px-1 py-3">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground">
              <Loader2 className="size-3.5 shrink-0 animate-spin" />
              {t(PROGRESS_KEYS[updateStatus.state] ?? "update.progress_label")}
              {updateStatus.targetVersion && (
                <span className="font-mono text-xs text-muted-foreground">
                  {updateStatus.targetVersion}
                </span>
              )}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t("update.progress_percent", { percent: progressPercent })}
            </span>
          </div>
          <ProgressBar
            value={progressPercent}
            aria-label={t("update.progress_label")}
            className="block w-full"
          >
            <ProgressBar.Track className="h-1.5 bg-content2">
              <ProgressBar.Fill />
            </ProgressBar.Track>
          </ProgressBar>
          {updateStatus.state === "downloading" &&
            updateStatus.totalBytes > 0 && (
              <p className="text-[11px] text-muted-foreground">
                {t("update.progress_bytes", {
                  downloaded: formatBytes(updateStatus.downloadedBytes),
                  total: formatBytes(updateStatus.totalBytes),
                })}
              </p>
            )}
        </div>
      )}

      {/* 上次更新结果（成功 / 回滚 / 失败） */}
      {lastResult && !activeState && (
        <Alert
          status={
            lastResult.result === "ok"
              ? "success"
              : lastResult.result === "rolled_back"
                ? "warning"
                : "danger"
          }
          className={cn(
            "mx-1 my-2 items-start",
            lastResult.result === "rolled_back" &&
              "border border-warning/40 bg-warning-soft",
          )}
        >
          <Alert.Indicator>
            {lastResult.result === "ok" ? (
              <CheckCircle2 className="size-4" />
            ) : (
              <AlertCircle className="size-4" />
            )}
          </Alert.Indicator>
          <Alert.Content>
            <Alert.Title className="text-sm text-foreground">
              {lastResult.result === "ok"
                ? t("update.result_ok", { to: lastResult.to })
                : lastResult.result === "rolled_back"
                  ? t("update.result_rolled_back", {
                      from: lastResult.from,
                      to: lastResult.to,
                    })
                  : t("update.result_failed")}
            </Alert.Title>
            {(lastResult.reason || lastResult.backup) && (
              <Alert.Description className="text-xs leading-relaxed">
                {lastResult.reason && (
                  <span className="block break-words">
                    {lastResult.reason}
                  </span>
                )}
                {lastResult.backup && (
                  <span className="block break-all">
                    {t("update.result_backup", { path: lastResult.backup })}
                  </span>
                )}
              </Alert.Description>
            )}
          </Alert.Content>
        </Alert>
      )}

      {actionError && (
        <p className="border-t border-border/50 px-1 pb-2 pt-2 text-xs break-words text-destructive">
          {describeActionError(actionError)}
        </p>
      )}
      {status === "error" && (
        <p
          className="border-t border-border/50 px-1 pb-2 pt-2 text-xs text-muted-foreground"
          title={errorMessage ?? undefined}
        >
          {t(
            errorKind === "notFound" && channel === "dev"
              ? "update.check_not_found_dev"
              : ERROR_HINT_KEYS[errorKind],
          )}
        </p>
      )}
    </SectionCard>
  );
}
