import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button, Modal } from "@heroui/react";
import {
  Atom,
  Copy,
  ExternalLink,
  Link2,
  Trash2,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { createShareLink, deleteShareLink } from "@/api";
import type { ShareLink } from "@/types/share";
import { copyToClipboard } from "@/stores/toast-store";
import { useShareLinkDialogStore } from "@/stores/share-link-dialog-store";
import {
  resolveShareTargetTypeLabel,
  shareAtomURL,
  shareErrorMessage,
  shareJSONURL,
  shareWebURL,
} from "@/lib/share-links";

/**
 * 全局「生成只读分享链接」对话框（issue #26）。
 *
 * 由文件夹 / 智能文件夹的右键菜单经 share-link-dialog-store 唤起；
 * 预设范围（目标类型 / id / key / 订阅数组）带进来，用户选有效期与是否开放网页版，
 * 创建成功后在同一对话框展示 Web / JSON / Atom 三条链接，可复制、可打开、可撤销。
 */

const EXPIRY_DAYS: Record<string, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

export function ShareLinkDialog() {
  const { open, preset, closeShareLinkDialog } = useShareLinkDialogStore();
  const { t } = useTranslation();

  const [expiry, setExpiry] = useState("30d");
  const [webEnabled, setWebEnabled] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [created, setCreated] = useState<ShareLink | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [isRevoking, setIsRevoking] = useState(false);

  // 每次打开重置表单与结果；关闭后由 store 清掉预设
  useEffect(() => {
    if (open) {
      setExpiry("30d");
      setWebEnabled(true);
      setActionError(null);
      setCreated(null);
      setConfirmRevoke(false);
      setIsRevoking(false);
    }
  }, [open, preset]);

  const close = () => closeShareLinkDialog();

  const expiryOptions = [
    { value: "never", label: t("share_links.expiry_never") },
    { value: "7d", label: t("share_links.expiry_7d") },
    { value: "30d", label: t("share_links.expiry_30d") },
    { value: "90d", label: t("share_links.expiry_90d") },
  ];

  const handleCreate = async () => {
    if (!preset) return;
    setIsCreating(true);
    setActionError(null);
    try {
      const expiresAt =
        expiry === "never"
          ? null
          : new Date(
              Date.now() + (EXPIRY_DAYS[expiry] ?? 30) * 86_400_000,
            ).toISOString();
      const link = await createShareLink({
        targetType: preset.targetType,
        targetId: preset.targetId,
        targetKey: preset.targetKey,
        feedIds: preset.feedIds,
        webEnabled,
        expiresAt,
      });
      setCreated(link);
    } catch (err) {
      setActionError(
        shareErrorMessage(err, t("share_links.create_failed")),
      );
    } finally {
      setIsCreating(false);
    }
  };

  const handleRevoke = async () => {
    if (!created) return;
    setIsRevoking(true);
    try {
      await deleteShareLink(created.id);
      close();
    } catch (err) {
      setActionError(
        shareErrorMessage(err, t("share_links.revoke_failed")),
      );
    } finally {
      setIsRevoking(false);
    }
  };

  const presetLabel = preset
    ? resolveShareTargetTypeLabel(
        { targetType: preset.targetType, feedIds: preset.feedIds ?? [] },
        t,
      )
    : "";

  return (
    <Modal>
      <Modal.Backdrop
        isOpen={open}
        onOpenChange={(next) => !next && close()}
      >
        <Modal.Container>
          <Modal.Dialog className="max-w-lg">
            <Modal.CloseTrigger />
            <div className="flex items-center gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius)] bg-primary/10 text-primary">
                <Link2 className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="text-base font-semibold">
                  {t("share_links.title")}
                </div>
                {preset && (
                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-xs text-muted-foreground">
                      {preset.targetName}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {presetLabel}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {created ? (
              <div className="mt-4 space-y-2.5">
                <div className="text-sm text-muted-foreground">
                  {t("share_links.ready")}
                </div>
                {created.webEnabled && (
                  <LinkRow
                    label={t("share_links.open")}
                    url={shareWebURL(created.token)}
                    copyLabel={t("share_links.copy_web")}
                    icon={<ExternalLink className="size-3.5" />}
                    onOpen={() =>
                      window.open(
                        shareWebURL(created.token),
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                  />
                )}
                <LinkRow
                  label={t("share_links.copy_json")}
                  url={shareJSONURL(created.token)}
                  copyLabel={t("share_links.copy_json")}
                  icon={<Copy className="size-3.5" />}
                />
                <LinkRow
                  label={t("share_links.copy_atom")}
                  url={shareAtomURL(created.token)}
                  copyLabel={t("share_links.copy_atom")}
                  icon={<Atom className="size-3.5" />}
                />
                {actionError && (
                  <div
                    role="alert"
                    className="break-all rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {actionError}
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={t("share_links.revoke")}
                    isDisabled={isRevoking}
                    onPress={() => setConfirmRevoke(true)}
                  >
                    <Trash2 className="size-3.5" />
                    {t("share_links.revoke")}
                  </Button>
                  <Button size="sm" variant="secondary" onPress={close}>
                    {t("actions.close")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
                  <div className="w-32 shrink-0">
                    <Select
                      ariaLabel={t("share_links.expiry")}
                      value={expiry}
                      onChange={setExpiry}
                      options={expiryOptions}
                    />
                  </div>
                  <div className="flex min-w-0 items-center justify-between gap-2 sm:flex-1">
                    <span className="whitespace-nowrap text-sm text-foreground">
                      {t("share_links.web_enabled")}
                    </span>
                    <HeroSwitch
                      aria-label={t("share_links.web_enabled")}
                      isSelected={webEnabled}
                      onChange={(checked: boolean) => setWebEnabled(checked)}
                    />
                  </div>
                </div>

                {actionError && (
                  <div
                    role="alert"
                    className="break-all rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {actionError}
                  </div>
                )}

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-10 w-full sm:h-9 sm:w-auto"
                    onPress={close}
                  >
                    {t("actions.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    className="h-10 w-full shrink-0 sm:h-9 sm:w-auto"
                    isDisabled={isCreating}
                    onPress={() => void handleCreate()}
                  >
                    {isCreating
                      ? t("share_links.creating")
                      : t("share_links.create")}
                  </Button>
                </div>
              </div>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* 撤销需要确认（链接立刻失效） */}
      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={confirmRevoke}
          onOpenChange={(open) => !open && setConfirmRevoke(false)}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-md">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("share_links.revoke_confirm_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <div className="text-sm text-muted-foreground">
                  {t("share_links.revoke_confirm_body")}
                </div>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => setConfirmRevoke(false)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={isRevoking}
                  onPress={() => void handleRevoke()}
                >
                  {t("share_links.revoke")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </Modal>
  );
}

/** 结果区的一条链接：标签 + 截断地址 + 复制按钮；网页版额外给「打开」。 */
function LinkRow({
  label,
  url,
  copyLabel,
  icon,
  onOpen,
}: {
  label: string;
  url: string;
  copyLabel: string;
  icon: ReactNode;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        <code className="block truncate font-mono text-xs text-foreground">
          {url}
        </code>
      </div>
      {onOpen && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={label}
          onPress={onOpen}
        >
          <ExternalLink className="size-3.5" />
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        aria-label={copyLabel}
        onPress={() =>
          void copyToClipboard(
            url,
            t("share_links.copied"),
            t("share_links.copy_failed"),
          )
        }
      >
        <Copy className="size-3.5" />
      </Button>
    </div>
  );
}
