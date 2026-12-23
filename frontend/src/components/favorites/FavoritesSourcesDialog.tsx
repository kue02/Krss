import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal, TextArea } from "@heroui/react";
import { Check, CheckCircle2, CircleAlert, Copy, LogOut, QrCode, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  useFavoriteStatus,
  useSaveSiteCredential,
  useSyncFavorites,
} from "@/hooks/useFavorites";
import {
  createBilibiliLoginQRCode,
  createZhihuLoginQRCode,
  pollBilibiliLoginStatus,
  pollZhihuLoginStatus,
  type BilibiliLoginQRCode,
  type ZhihuLoginQRCode,
} from "@/plugins/api";
import { getSiteCredential } from "@/api";
import { showToast } from "@/stores/toast-store";
import {
  FAVORITE_SOURCE_ORDER,
  favoriteSourceMeta,
} from "./favorites-meta";
import type { FavoriteSource, FavoriteSourceStatus } from "@/types/favorites";

interface FavoritesSourcesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type QrState =
  | "loading"
  | "not_scanned"
  | "scanned"
  | "expired"
  | "risk_control"
  | "error";

/**
 * 收藏来源与登录：B站 / 知乎 / X 三张卡。
 *
 * Cookie 写到统一的站点凭证（/api/site-credentials/:site），B站/知乎同时回写评论插件
 * 的旧 Cookie 键 —— 所以在这里登录一次，评论面板和视频播放器也直接是登录态。
 */
export function FavoritesSourcesDialog({
  open,
  onOpenChange,
}: FavoritesSourcesDialogProps) {
  const { t } = useTranslation();
  const { data: statusData, isLoading } = useFavoriteStatus(open);
  const saveMutation = useSaveSiteCredential();
  const syncMutation = useSyncFavorites();

  // 每个来源的 Cookie 草稿（不预填已保存的值，避免把敏感串铺在界面上）
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [qrSource, setQrSource] = useState<"bilibili" | "zhihu" | null>(null);
  const [qrLogin, setQrLogin] = useState<
    BilibiliLoginQRCode | ZhihuLoginQRCode | null
  >(null);
  const [qrState, setQrState] = useState<QrState>("loading");
  const [qrRisk, setQrRisk] = useState<{ message: string; redirect?: string } | null>(
    null,
  );

  useEffect(() => {
    if (!open) {
      setDrafts({});
      setQrSource(null);
    }
  }, [open]);

  const startQrLogin = useCallback(async (source: "bilibili" | "zhihu") => {
    setQrSource(source);
    setQrLogin(null);
    setQrRisk(null);
    setQrState("loading");
    try {
      const result =
        source === "bilibili"
          ? await createBilibiliLoginQRCode()
          : await createZhihuLoginQRCode();
      setQrLogin(result);
      setQrState("not_scanned");
    } catch {
      setQrState("error");
    }
  }, []);

  useEffect(() => {
    if (!qrSource || !qrLogin) return;
    let alive = true;
    let busy = false;
    let failCount = 0;
    const timer = window.setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const result: {
          status: string;
          cookie?: string;
          message?: string;
          redirect?: string;
        } =
          qrSource === "bilibili"
            ? await pollBilibiliLoginStatus(qrLogin.qrcodeKey)
            : await pollZhihuLoginStatus(qrLogin.qrcodeKey);
        if (!alive) return;
        failCount = 0;
        if (result.status === "success" && result.cookie) {
          await saveMutation.mutateAsync({ site: qrSource, cookie: result.cookie });
          if (!alive) return;
          showToast(
            t("favorites.login_success", {
              source: favoriteSourceMeta[qrSource].label,
            }),
          );
          setQrSource(null);
          setQrLogin(null);
          return;
        }
        if (result.status === "expired") {
          setQrState("expired");
          return;
        }
        if (result.status === "risk_control" || result.status === "error") {
          setQrRisk({ message: result.message ?? "", redirect: result.redirect });
          setQrState(result.status === "risk_control" ? "risk_control" : "error");
          return;
        }
        setQrState(result.status === "scanned" ? "scanned" : "not_scanned");
      } catch {
        failCount += 1;
        if (alive && failCount >= 5) setQrState("error");
      } finally {
        busy = false;
      }
    }, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [qrSource, qrLogin, saveMutation, t]);

  const handleSaveCookie = async (site: FavoriteSource) => {
    const draft = (drafts[site] ?? "").trim();
    if (!draft) return;
    try {
      await saveMutation.mutateAsync({ site, cookie: draft });
      setDrafts((prev) => ({ ...prev, [site]: "" }));
      showToast(
        t("favorites.cookie_saved", { source: favoriteSourceMeta[site].label }),
      );
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t("favorites.cookie_save_failed"),
      );
    }
  };

  const handleLogout = async (site: FavoriteSource) => {
    try {
      await saveMutation.mutateAsync({ site, cookie: "" });
      showToast(
        t("favorites.logged_out", { source: favoriteSourceMeta[site].label }),
      );
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t("favorites.cookie_save_failed"),
      );
    }
  };

  const isZhihu = qrSource === "zhihu";
  const qrPrefix = isZhihu ? "plugins.zhihu_comments" : "plugins.bili_comments";

  return (
    <>
      <Modal>
        <Modal.Backdrop
          isOpen={open}
          onOpenChange={(next) => !next && onOpenChange(false)}
        >
          <Modal.Container>
            <Modal.Dialog className="max-w-2xl">
              <Modal.CloseTrigger />
              <div className="text-base font-semibold">{t("favorites.sources_title")}</div>
              <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("favorites.sources_description")}
              </div>

              <div className="mt-4 max-h-[65vh] space-y-3 overflow-y-auto pr-1">
                {isLoading && (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    {t("favorites.syncing")}
                  </div>
                )}
                {(statusData?.sources ?? []).length > 0 ? (
                  (statusData?.sources ?? []).map((status) => (
                    <SourceCard
                      key={status.source}
                      status={status}
                      draft={drafts[status.source] ?? ""}
                      onDraftChange={(value) =>
                        setDrafts((prev) => ({ ...prev, [status.source]: value }))
                      }
                      onSaveCookie={() => void handleSaveCookie(status.source)}
                      onLogout={() => void handleLogout(status.source)}
                      onQrLogin={
                        status.supportsQrLogin &&
                        (status.source === "bilibili" || status.source === "zhihu")
                          ? () => void startQrLogin(status.source as "bilibili" | "zhihu")
                          : undefined
                      }
                      onSync={() => syncMutation.mutate(status.source)}
                      isSaving={saveMutation.isPending}
                      isSyncing={syncMutation.isPending}
                    />
                  ))
                ) : !isLoading ? (
                  FAVORITE_SOURCE_ORDER.map((source) => (
                    <div
                      key={source}
                      className="rounded-xl border border-border/60 p-3 text-sm text-muted-foreground"
                    >
                      {favoriteSourceMeta[source].label}
                    </div>
                  ))
                ) : null}
              </div>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>

      <Modal>
        <Modal.Backdrop
          isOpen={qrSource !== null}
          onOpenChange={(next) => {
            if (!next) {
              setQrSource(null);
              setQrLogin(null);
            }
          }}
        >
          <Modal.Container>
            <Modal.Dialog className="max-w-md">
              <Modal.CloseTrigger />
              <div className="text-sm font-medium">{t(`${qrPrefix}.qr_title`)}</div>
              <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t(`${qrPrefix}.qr_hint`)}
              </div>
              <div className="mt-4 flex flex-col items-center gap-3">
                {qrLogin ? (
                  <img
                    src={qrLogin.image}
                    alt={t(`${qrPrefix}.qr_title`)}
                    className="size-56 rounded-lg bg-white p-2"
                  />
                ) : (
                  <div className="flex size-56 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground">
                    {t("video.bili_play_loading")}
                  </div>
                )}
                <div className="text-xs text-muted-foreground">
                  {qrState === "loading"
                    ? t("video.bili_play_loading")
                    : qrState === "scanned"
                      ? t(`${qrPrefix}.qr_scanned`)
                      : qrState === "expired"
                        ? t(`${qrPrefix}.qr_expired`)
                        : qrState === "risk_control"
                          ? t("plugins.zhihu_comments.qr_risk_control")
                          : qrState === "error"
                            ? qrRisk?.message || t(`${qrPrefix}.qr_failed`)
                            : t(`${qrPrefix}.qr_not_scanned`)}
                </div>
                {qrState === "risk_control" && qrRisk?.redirect ? (
                  <a
                    href={qrRisk.redirect}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-primary underline"
                  >
                    {t("plugins.zhihu_comments.open_verify")}
                  </a>
                ) : null}
                <div className="text-center text-[11px] leading-relaxed text-muted-foreground">
                  {t(`${qrPrefix}.qr_mobile_hint`)}
                </div>
                {(qrState === "expired" ||
                  qrState === "error" ||
                  qrState === "risk_control") && qrSource && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => void startQrLogin(qrSource)}
                  >
                    {t(`${qrPrefix}.qr_refresh`)}
                  </Button>
                )}
              </div>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal>
    </>
  );
}

function SourceCard({
  status,
  draft,
  onDraftChange,
  onSaveCookie,
  onLogout,
  onQrLogin,
  onSync,
  isSaving,
  isSyncing,
}: {
  status: FavoriteSourceStatus;
  draft: string;
  onDraftChange: (value: string) => void;
  onSaveCookie: () => void;
  onLogout: () => void;
  onQrLogin?: () => void;
  onSync: () => void;
  isSaving: boolean;
  isSyncing: boolean;
}) {
  const { t } = useTranslation();
  const meta = favoriteSourceMeta[status.source];
  const placeholder =
    status.source === "x"
      ? "auth_token=...; ct0=..."
      : status.source === "bilibili"
        ? "SESSDATA=...; bili_jct=..."
        : "z_c0=...; d_c0=...";
  const placeholderText =
    status.configured && status.source !== "x"
      ? t("favorites.cookie_replace_placeholder")
      : placeholder;
  const [copied, setCopied] = useState(false);

  const handleCopyCookie = async () => {
    try {
      let value = draft.trim();
      if (!value && status.configured) {
        const cred = await getSiteCredential(status.source);
        value = cred.cookie ?? "";
      }
      if (!value) {
        showToast(t("actions.copy_failed"));
        return;
      }
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      showToast(t("actions.copy_failed"));
    }
  };

  return (
    <div className="rounded-xl border border-border/60 p-3" data-testid={`favorite-source-${status.source}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("size-2 rounded-full", meta.dotClass)} />
        <span className="text-sm font-semibold">{status.name}</span>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
            status.configured
              ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300"
              : "bg-secondary text-muted-foreground",
          )}
        >
          {status.configured ? (
            <CheckCircle2 className="size-3" />
          ) : (
            <CircleAlert className="size-3" />
          )}
          {status.configured
            ? t("favorites.status_logged_in")
            : t("favorites.status_logged_out")}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("favorites.count_items", { count: status.count })}
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {status.lastSyncAt
            ? t("favorites.last_sync", {
                time: new Date(status.lastSyncAt).toLocaleString("zh-CN", {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })
            : t("favorites.never_synced")}
        </span>
      </div>

      {status.lastError && (
        <div className="mt-2 rounded-lg bg-red-500/10 px-2.5 py-1.5 text-xs text-red-600 dark:text-red-300">
          {status.lastError}
        </div>
      )}

      {status.source === "x" && (
        <div className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {t("favorites.x_cookie_hint")}
        </div>
      )}
      {status.source === "bilibili" && (
        <div className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {t("favorites.bilibili_cookie_hint")}
        </div>
      )}
      {status.source === "zhihu" && (
        <div className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {t("favorites.zhihu_cookie_hint")}
        </div>
      )}

      <div className="mt-2 flex items-start gap-1.5">
        <TextArea
          aria-label={t("favorites.cookie_input_label", { source: status.name })}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          rows={2}
          className="w-full flex-1 font-mono text-xs"
          placeholder={placeholderText}
        />
        <Button
          size="sm"
          variant="secondary"
          isIconOnly
          aria-label={t("actions.copy")}
          isDisabled={isSaving || (!draft.trim() && !status.configured)}
          onPress={() => void handleCopyCookie()}
          className="mt-0.5 shrink-0"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="primary"
          isDisabled={isSaving || !draft.trim()}
          onPress={onSaveCookie}
          className="h-8"
        >
          {t("favorites.save_cookie")}
        </Button>
        {onQrLogin && (
          <Button
            size="sm"
            variant="secondary"
            onPress={onQrLogin}
            className="h-8"
          >
            <QrCode className="size-3.5" />
            {t("favorites.qr_login")}
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          isDisabled={isSyncing || !status.configured}
          onPress={onSync}
          className="h-8"
        >
          <RefreshCw className={cn("size-3.5", isSyncing && "animate-spin")} />
          {isSyncing ? t("favorites.syncing") : t("favorites.sync_now")}
        </Button>
        {status.configured && (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={isSaving}
            onPress={onLogout}
            className="ml-auto h-8 text-muted-foreground"
          >
            <LogOut className="size-3.5" />
            {t("favorites.logout")}
          </Button>
        )}
      </div>
    </div>
  );
}