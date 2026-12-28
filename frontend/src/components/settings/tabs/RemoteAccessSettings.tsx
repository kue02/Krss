import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Chip, Modal } from "@heroui/react";
import {
  Copy,
  ExternalLink,
  QrCode as QrCodeIcon,
  TriangleAlert,
} from "lucide-react";
import { ApiError } from "@/api";
import { useSettingsModalStore } from "@/stores/settings-modal-store";
import { copyToClipboard, showToast } from "@/stores/toast-store";
import { HeroSwitch } from "@/components/ui/hero-switch";
import {
  fetchPlugins,
  fetchPluginGrants,
  savePluginGrants,
  setPluginEnabled,
} from "@/plugins/api";
import {
  emptyGrants,
  type PluginGrants,
} from "@/plugins/grants";
import { normalizeSettings } from "@/plugins/settings-schema";
import type { PluginMeta } from "@/plugins/types";
import { fetchRemoteAccess, type RemoteAccessEndpoint, type RemoteAccessItem } from "@/plugins/remote-access";
import { pluginIcon } from "@/plugins/plugin-icon";
import { SettingsSchemaForm } from "@/plugins/SettingsSchemaForm";
import { PluginGrantsPanel } from "@/plugins/PluginGrantsPanel";
import {
  PluginConsentDialog,
  type PendingConsent,
} from "@/plugins/PluginConsentDialog";
import { QrCodeSvg } from "@/plugins/QrCode";
import { isSafeHref } from "@/plugins/areas";

/** 远程访问清单轮询间隔（3–5s 区间内取中值）。 */
const POLL_INTERVAL_MS = 4000;

type StateBadgeClass = string;

interface StateBadge {
  badgeClass: StateBadgeClass;
  labelKey: string;
}

/** 8 种状态的语义色与文案键；颜色全部取项目 design token，不硬编码色值。 */
const STATE_BADGES: Record<string, StateBadge> = {
  running: { badgeClass: "bg-success/10 text-success", labelKey: "remote_access.state_running" },
  starting: { badgeClass: "bg-warning/15 text-foreground", labelKey: "remote_access.state_starting" },
  needs_login: { badgeClass: "bg-warning/15 text-foreground", labelKey: "remote_access.state_needs_login" },
  unconfigured: { badgeClass: "bg-secondary text-muted-foreground", labelKey: "remote_access.state_unconfigured" },
  stopped: { badgeClass: "bg-secondary text-muted-foreground", labelKey: "remote_access.state_stopped" },
  disabled: { badgeClass: "bg-secondary text-muted-foreground", labelKey: "remote_access.state_disabled" },
  unauthorized: { badgeClass: "bg-warning/15 text-foreground", labelKey: "remote_access.state_unauthorized" },
  error: { badgeClass: "bg-destructive/10 text-destructive", labelKey: "remote_access.state_error" },
};

const FALLBACK_BADGE: StateBadge = {
  badgeClass: "bg-secondary text-muted-foreground",
  labelKey: "remote_access.state_unknown",
};

function fallbackMeta(item: RemoteAccessItem): PluginMeta {
  return {
    id: item.pluginId,
    name: item.name,
    description: item.description,
    version: item.version ?? "",
    builtin: false,
    transport: "http",
    enabled: item.enabled,
    actions: [],
    sections: [],
  };
}

/**
 * 「远程访问」设置页：列出所有声明 `remote.access` 的隧道插件，
 * 统一展示启停、状态、访问地址（复制 / 二维码）与设置表单。
 *
 * - 清单 `GET /api/remote-access` 轮询刷新；切页 / 关弹窗卸载即停；
 * - 启停、授权、设置读写全部复用插件页既有端点与组件；
 * - 表单 schema 来自 `GET /api/plugins` 清单匹配出的插件元信息。
 */
export function RemoteAccessSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const openSettingsTab = useSettingsModalStore((s) => s.openWithTab);

  const { data: items, isPending, isError } = useQuery({
    queryKey: ["remote-access"],
    queryFn: fetchRemoteAccess,
    refetchInterval: POLL_INTERVAL_MS,
    refetchOnWindowFocus: true,
  });

  const { data: catalog } = useQuery({
    queryKey: ["plugins"],
    queryFn: fetchPlugins,
    staleTime: 30_000,
  });

  const catalogMap = useMemo(
    () => new Map((catalog ?? []).map((plugin) => [plugin.id, plugin])),
    [catalog],
  );

  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingConsent, setPendingConsent] = useState<PendingConsent | null>(null);
  const [qrFor, setQrFor] = useState<RemoteAccessEndpoint | null>(null);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["remote-access"] });
  }, [queryClient]);

  const openConsentFor = useCallback(async (pluginId: string, name: string) => {
    try {
      const grants = await fetchPluginGrants(pluginId);
      setPendingConsent({ pluginId, name, grants });
    } catch (error) {
      showToast(
        `${t("remote_access.load_failed")}：${error instanceof Error ? error.message : ""}`,
      );
    }
  }, [t]);

  const toggle = useCallback(
    async (meta: PluginMeta, next: boolean) => {
      setBusyId(meta.id);
      try {
        if (next) {
          let grants: PluginGrants;
          try {
            grants = await fetchPluginGrants(meta.id);
          } catch {
            grants = emptyGrants(meta.id);
          }
          if (grants.consentRequired) {
            setPendingConsent({ pluginId: meta.id, name: meta.name, grants });
            return;
          }
        }
        await setPluginEnabled(meta.id, next);
        invalidate();
      } catch (error) {
        if (error instanceof ApiError && error.code === "plugin_consent_required") {
          await openConsentFor(meta.id, meta.name);
          return;
        }
        showToast(
          t("remote_access.toggle_failed", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        setBusyId(null);
      }
    },
    [invalidate, openConsentFor, t],
  );

  const confirmConsent = useCallback(async () => {
    const pending = pendingConsent;
    if (!pending) return;
    setBusyId(pending.pluginId);
    try {
      await savePluginGrants(pending.pluginId, {
        capabilities: pending.grants.capabilityEntries
          .filter((entry) => !entry.unknown)
          .map((entry) => entry.value),
        hosts: pending.grants.hostEntries.map((entry) => entry.value),
        replaces: pending.grants.replaceEntries
          .filter((entry) => !entry.unknown)
          .map((entry) => entry.value),
      });
      await setPluginEnabled(pending.pluginId, true);
      setPendingConsent(null);
      invalidate();
    } catch (error) {
      showToast(
        t("remote_access.consent_failed", {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setBusyId(null);
    }
  }, [pendingConsent, invalidate, t]);

  return (
    <div className="space-y-4 py-1.5">
      <div className="px-1.5">
        <h2 className="text-sm font-semibold text-foreground">
          {t("remote_access.title")}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {t("remote_access.description")}
        </p>
      </div>

      {isPending ? (
        <p className="px-1.5 py-4 text-xs text-muted-foreground">
          {t("common.loading")}
        </p>
      ) : isError ? (
        <p role="alert" className="px-1.5 py-4 text-xs text-destructive">
          {t("remote_access.load_failed")}
        </p>
      ) : (items ?? []).length === 0 ? (
        <div className="flex flex-col items-start gap-3 px-1.5 py-6">
          <div>
            <p className="text-sm font-medium text-foreground">
              {t("remote_access.empty_title")}
            </p>
            <p className="mt-1 max-w-prose text-xs leading-relaxed text-muted-foreground">
              {t("remote_access.empty_desc")}
            </p>
          </div>
          <Button
            size="sm"
            variant="primary"
            onPress={() => openSettingsTab("plugins")}
          >
            {t("remote_access.empty_action")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {(items ?? []).map((item) => {
            const meta = catalogMap.get(item.pluginId) ?? fallbackMeta(item);
            const Icon = pluginIcon(meta.icon);
            const badge = STATE_BADGES[item.state] ?? FALLBACK_BADGE;
            const loginEndpoint = item.endpoints.find(
              (endpoint) => endpoint.kind === "login",
            );
            const publicEndpoints = item.endpoints.filter(
              (endpoint) => endpoint.kind !== "login",
            );
            const normalized = normalizeSettings({
              schema: meta.schema,
              sections: meta.sections,
              credentialSites: meta.credentialSites,
            });
            const showForm = normalized.groups.length > 0;

            return (
              <section
                key={item.pluginId}
                data-testid="remote-access-card"
                data-plugin-id={item.pluginId}
                className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 p-3.5">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h3 className="text-sm font-medium text-foreground">
                          {meta.name}
                        </h3>
                        {meta.version && (
                          <span className="text-[11px] tabular-nums text-muted-foreground">
                            v{meta.version}
                          </span>
                        )}
                      </div>
                      {meta.description && (
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          {meta.description}
                        </p>
                      )}
                    </div>
                  </div>
                  <HeroSwitch
                    aria-label={t("remote_access.toggle_label", { name: meta.name })}
                    isSelected={item.enabled}
                    isDisabled={busyId === meta.id}
                    onChange={(next) => void toggle(meta, next)}
                  />
                </div>

                <PluginGrantsPanel pluginId={meta.id} />

                <div className="space-y-2 px-3.5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip
                      size="sm"
                      variant="tertiary"
                      className={badge.badgeClass}
                      data-testid="remote-access-state"
                      data-state={item.state}
                    >
                      {t(badge.labelKey)}
                    </Chip>
                    {loginEndpoint && isSafeHref(loginEndpoint.url) && (
                      <a
                        href={loginEndpoint.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-primary underline underline-offset-2"
                      >
                        {t("remote_access.login_link")}
                        <ExternalLink className="size-3" aria-hidden />
                      </a>
                    )}
                  </div>

                  {item.message && (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {item.message}
                    </p>
                  )}
                  {item.state === "error" && item.error && (
                    <div className="flex items-start gap-2 rounded-md bg-destructive/10 px-2.5 py-2">
                      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
                      <p className="min-w-0 break-all text-xs leading-relaxed text-destructive">
                        {item.error}
                      </p>
                    </div>
                  )}

                  {publicEndpoints.length > 0 && (
                    <div className="space-y-2 pt-1">
                      {publicEndpoints.map((endpoint, index) => (
                        <EndpointRow
                          key={`${endpoint.url}:${index}`}
                          endpoint={endpoint}
                          onCopy={() =>
                            void copyToClipboard(
                              endpoint.url,
                              t("remote_access.copied"),
                              t("remote_access.copy_failed"),
                            )
                          }
                          onShowQr={() => {
                            if (isSafeHref(endpoint.url)) setQrFor(endpoint);
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>

                {showForm && (
                  <div className="border-t border-border/50 px-3.5 py-3">
                    <SettingsSchemaForm
                      plugin={meta}
                      onSaved={invalidate}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <PluginConsentDialog
        pending={pendingConsent}
        busy={busyId !== null}
        onConfirm={() => void confirmConsent()}
        onClose={() => setPendingConsent(null)}
      />

      {/* 弹窗渲染前再判一次协议安全：非 http(s) 地址不出二维码、不挂外链。 */}
      {(() => {
        const qrSafe = qrFor !== null && isSafeHref(qrFor.url);
        return (
          <Modal>
            <Button className="hidden" aria-hidden />
            <Modal.Backdrop
              isOpen={qrSafe}
              onOpenChange={(open) => {
                if (!open) setQrFor(null);
              }}
            >
              <Modal.Container>
                <Modal.Dialog className="max-w-md">
                  <Modal.CloseTrigger />
                  <div className="text-sm font-medium">
                    {t("remote_access.qr_title")}
                  </div>
                  {qrFor && qrSafe && (
                    <div className="mt-4 flex flex-col items-center gap-3">
                      <QrCodeSvg url={qrFor.url} />
                      <div className="w-full min-w-0 text-center">
                        {qrFor.label && (
                          <div className="text-xs text-muted-foreground">
                            {qrFor.label}
                          </div>
                        )}
                        <a
                          href={qrFor.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all text-xs text-primary underline underline-offset-2"
                        >
                          {qrFor.url}
                        </a>
                      </div>
                      <p className="text-center text-[11px] leading-relaxed text-muted-foreground">
                        {t("remote_access.qr_hint")}
                      </p>
                    </div>
                  )}
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal>
        );
      })()}
    </div>
  );
}

function EndpointRow({
  endpoint,
  onCopy,
  onShowQr,
}: {
  endpoint: RemoteAccessEndpoint;
  onCopy: () => void;
  onShowQr: () => void;
}) {
  const { t } = useTranslation();
  const safeUrl = isSafeHref(endpoint.url);
  return (
    <div
      data-testid="remote-access-endpoint"
      data-url={endpoint.url}
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border border-border/60 px-3 py-2"
    >
      <div className="min-w-0 flex-1 basis-40">
        {endpoint.label && (
          <div className="text-[11px] text-muted-foreground">{endpoint.label}</div>
        )}
        {safeUrl ? (
          <a
            href={endpoint.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block break-all text-xs text-foreground underline-offset-2 hover:underline"
          >
            {endpoint.url}
          </a>
        ) : (
          <span className="block break-all text-xs text-muted-foreground">
            {endpoint.url}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="tertiary"
          isIconOnly
          aria-label={t("remote_access.copy")}
          onPress={onCopy}
        >
          <Copy className="size-3.5" aria-hidden />
        </Button>
        {safeUrl && (
          <Button
            size="sm"
            variant="tertiary"
            isIconOnly
            aria-label={t("remote_access.qr_title")}
            onPress={onShowQr}
          >
            <QrCodeIcon className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
}
