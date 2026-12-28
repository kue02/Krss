import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button } from "@heroui/react";
import { Atom, Copy, ExternalLink, Link2, Trash2 } from "lucide-react";

import { SectionCard } from "@/components/settings/settings-primitives";
import { Select } from "@/components/ui/select";
import { HeroSwitch } from "@/components/ui/hero-switch";
import {
  createShareLink,
  deleteShareLink,
  listFolders,
  listFilters,
  listShareLinks,
} from "@/api";
import type { Folder } from "@/types/api";
import type { FilterRule } from "@/types/filters";
import type { ShareLink, ShareTargetType } from "@/types/share";
import { copyToClipboard } from "@/stores/toast-store";

/**
 * 设置 → 数据控制里的「只读分享链接」段（issue #26）。
 *
 * 给一个保存视图或文件夹生成只读链接；公开端点不含已读 / 星标 / 静音 / 订阅设置等个人状态。
 * 这里只做管理：创建、复制 / 打开、撤销；列表项实时带目标名与缺失 / 过期 / 网页关闭状态。
 */
function formatShareDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ShareLinksSection() {
  const { t } = useTranslation();

  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [views, setViews] = useState<FilterRule[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [targetType, setTargetType] = useState<ShareTargetType>("folder");
  const [targetId, setTargetId] = useState("");
  const [expiry, setExpiry] = useState("30d");
  const [webEnabled, setWebEnabled] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [linkList, filterList, folderList] = await Promise.all([
        listShareLinks(),
        listFilters(),
        listFolders(),
      ]);
      setLinks(linkList);
      setViews(filterList.filter((rule) => rule.kind === "view"));
      setFolders(folderList);
    } catch (err) {
      setLoadError(shareErrorMessage(err, ""));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const targetOptions = useMemo(() => {
    const source = targetType === "view" ? views : folders;
    return source.map((item) => ({ value: item.id, label: item.name }));
  }, [targetType, views, folders]);

  const origin = useCallback(
    () => (typeof window === "undefined" ? "" : window.location.origin),
    [],
  );
  const shareWebURL = useCallback(
    (token: string) => `${origin()}/share/${token}`,
    [origin],
  );
  const shareJSONURL = useCallback(
    (token: string) => `${origin()}/share/${token}/json`,
    [origin],
  );
  const shareAtomURL = useCallback(
    (token: string) => `${origin()}/share/${token}/feed.xml`,
    [origin],
  );

  const expiryOptions = useMemo(
    () => [
      { value: "never", label: t("data_control.share_links_expiry_never") },
      { value: "7d", label: t("data_control.share_links_expiry_7d") },
      { value: "30d", label: t("data_control.share_links_expiry_30d") },
      { value: "90d", label: t("data_control.share_links_expiry_90d") },
    ],
    [t],
  );


  const handleCreate = useCallback(async () => {
    if (!targetId) return;
    setIsCreating(true);
    setActionError(null);
    try {
      const expiresAt =
        expiry === "never"
          ? null
          : new Date(
              Date.now() + Number(expiry.replace("d", "")) * 86_400_000,
            ).toISOString();
      await createShareLink({
        targetType,
        targetId,
        webEnabled,
        expiresAt,
      });
      setTargetId("");
      await load();
    } catch (err) {
      setActionError(shareErrorMessage(err, t("data_control.share_links_create_failed")));
    } finally {
      setIsCreating(false);
    }
  }, [load, targetId, targetType, webEnabled, expiry, t]);

  const handleRevoke = useCallback(async () => {
    if (!confirmRevokeId) return;
    setRevokingId(confirmRevokeId);
    setActionError(null);
    try {
      await deleteShareLink(confirmRevokeId);
      setConfirmRevokeId(null);
      await load();
    } catch (err) {
      setActionError(shareErrorMessage(err, t("data_control.share_links_revoke_failed")));
    } finally {
      setRevokingId(null);
    }
  }, [confirmRevokeId, load, t]);

  const targetTypeOptions = useMemo(
    () => [
      { value: "folder", label: t("data_control.share_links_target_folder") },
      { value: "view", label: t("data_control.share_links_target_view") },
    ],
    [t],
  );

  return (
    <SectionCard
      icon={<Link2 className="size-4" />}
      title={t("data_control.share_links_title")}
      description={t("data_control.share_links_hint")}
    >
      <div className="space-y-3">
        {loadError && (
          <div className="break-all rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {loadError}
          </div>
        )}

        {/* 新建：类型 + 目标 + 网页开关 */}
        <div className="space-y-2 rounded-lg border border-border px-3 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">
                {t("data_control.share_links_target_type")}
              </span>
              <Select
                ariaLabel={t("data_control.share_links_target_type")}
                value={targetType}
                onChange={(value) => {
                  setTargetType(value as ShareTargetType);
                  setTargetId("");
                }}
                options={targetTypeOptions}
                className="min-w-[7rem]"
              />
            </div>
            <div className="min-w-40 flex-1 space-y-1.5">
              <span className="text-xs text-muted-foreground">
                {t("data_control.share_links_target")}
              </span>
              <Select
                ariaLabel={t("data_control.share_links_target")}
                value={targetId}
                onChange={setTargetId}
                options={targetOptions}
                placeholder={t("data_control.share_links_target")}
              />
            </div>
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">
                {t("data_control.share_links_expiry")}
              </span>
              <Select
                ariaLabel={t("data_control.share_links_expiry")}
                value={expiry}
                onChange={setExpiry}
                options={expiryOptions}
                className="min-w-[7rem]"
              />
            </div>
          </div>

          {targetOptions.length === 0 && (
            <div className="text-xs text-muted-foreground">
              {t("data_control.share_links_no_targets")}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-sm font-medium">
                {t("data_control.share_links_web_enabled")}
              </div>
              <div className="text-xs text-muted-foreground">
                {t("data_control.share_links_web_enabled_hint")}
              </div>
            </div>
            <HeroSwitch
              aria-label={t("data_control.share_links_web_enabled")}
              isSelected={webEnabled}
              onChange={(checked: boolean) => setWebEnabled(checked)}
            />
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!targetId || isCreating}
              onPress={() => void handleCreate()}
            >
              {isCreating
                ? t("data_control.share_links_creating")
                : t("data_control.share_links_create")}
            </Button>
          </div>
        </div>

        {actionError && (
          <div className="break-all rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {actionError}
          </div>
        )}

        {/* 已有链接列表 */}
        {links === null && !loadError ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {t("data_control.share_links_loading")}
          </div>
        ) : links === null ? null : links.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            {t("data_control.share_links_empty")}
          </div>
        ) : (
          <ul className="space-y-2">
            {links.map((link) => {
              const webURL = shareWebURL(link.token);
              const typeLabel =
                link.targetType === "view"
                  ? t("data_control.share_links_target_view")
                  : t("data_control.share_links_target_folder");
              const expiresLabel = link.expired
                ? t("data_control.share_links_status_expired")
                : link.expiresAt
                  ? t("data_control.share_links_expires_at", {
                      date: formatShareDateTime(link.expiresAt),
                    })
                  : t("data_control.share_links_expires_never");
              const statuses = [
                link.targetMissing
                  ? t("data_control.share_links_status_target_missing")
                  : "",
                !link.webEnabled
                  ? t("data_control.share_links_status_web_off")
                  : "",
              ].filter(Boolean);
              const canOpenWeb =
                link.webEnabled && !link.expired && !link.targetMissing;
              return (
                <li
                  key={link.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {link.targetName || link.token}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {typeLabel}
                      </span>
                      {statuses.map((status) => (
                        <span
                          key={status}
                          className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {status}
                        </span>
                      ))}
                    </div>
                    <div
                      className={`mt-0.5 text-[11px] ${
                        link.expired
                          ? "text-destructive"
                          : "text-muted-foreground"
                      }`}
                    >
                      {expiresLabel}
                    </div>
                    <code className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                      {webURL}
                    </code>
                  </div>

                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("data_control.share_links_copy_json")}
                    onPress={() =>
                      void copyToClipboard(
                        shareJSONURL(link.token),
                        t("data_control.share_links_copied"),
                        t("data_control.share_links_copy_failed"),
                      )
                    }
                  >
                    <Copy className="size-3.5" />
                    {t("data_control.share_links_copy_json")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("data_control.share_links_copy_atom")}
                    onPress={() =>
                      void copyToClipboard(
                        shareAtomURL(link.token),
                        t("data_control.share_links_copied"),
                        t("data_control.share_links_copy_failed"),
                      )
                    }
                  >
                    <Atom className="size-3.5" />
                    {t("data_control.share_links_copy_atom")}
                  </Button>
                  {canOpenWeb && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t("data_control.share_links_open")}
                      onPress={() =>
                        window.open(webURL, "_blank", "noopener,noreferrer")
                      }
                    >
                      <ExternalLink className="size-3.5" />
                      {t("data_control.share_links_open")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={t("data_control.share_links_revoke")}
                    isDisabled={revokingId === link.id}
                    onPress={() => setConfirmRevokeId(link.id)}
                  >
                    <Trash2 className="size-3.5" />
                    {t("data_control.share_links_revoke")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 撤销需要确认（链接立刻失效） */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={confirmRevokeId !== null}
          onOpenChange={(open) => !open && setConfirmRevokeId(null)}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-lg">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("data_control.share_links_revoke_confirm_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="text-sm text-muted-foreground">
                  {t("data_control.share_links_revoke_confirm_body")}
                </div>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setConfirmRevokeId(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={revokingId !== null}
                  onPress={() => void handleRevoke()}
                >
                  {t("data_control.share_links_revoke")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </SectionCard>
  );
}

/**
 * 提取错误原文：跨 realm（测试 mock / 双包）下 `err instanceof Error` 可能失效，
 * 这里直接读 `.message` 属性；都取不到再回落兜底文案。
 */
function shareErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "object" && err !== null) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  if (typeof err === "string" && err) return err;
  return fallback;
}
