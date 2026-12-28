import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
} from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, Button, Chip, Input, Popover } from "@heroui/react";
import {
  Atom,
  Check,
  Copy,
  ExternalLink,
  Link2,
  ListChecks,
  Trash2,
  X,
} from "lucide-react";

import { SectionCard } from "@/components/settings/settings-primitives";
import { Select } from "@/components/ui/select";
import { HeroSwitch } from "@/components/ui/hero-switch";
import { useFeeds } from "@/hooks/useFeeds";
import {
  createShareLink,
  deleteShareLink,
  listFolders,
  listFilters,
  listShareLinks,
} from "@/api";
import type { ContentType, Folder } from "@/types/api";
import type { FilterRule } from "@/types/filters";
import type { CreateShareLinkPayload, ShareLink } from "@/types/share";
import { copyToClipboard } from "@/stores/toast-store";
import {
  SHARE_VIEW_KEYS,
  formatShareDateTime,
  resolveShareLinkName,
  resolveShareTargetTypeLabel,
  shareAtomURL,
  shareErrorMessage,
  shareJSONURL,
  shareWebURL,
  viewLabelKey,
} from "@/lib/share-links";
import { contentTypeMeta, recommendedMeta } from "@/lib/content-type-meta";

/**
 * 设置 → 关于与数据里的「只读分享链接」段（issue #26）。
 *
 * 一个分组下拉选视图 / 文件夹（智能文件夹 + 订阅文件夹），或批量选一组订阅；
 * 两类目标互斥。创建、复制 / 打开、撤销都在这一段完成；列表项实时带目标名与
 * 缺失 / 过期 / 网页关闭状态。公开端点不含已读 / 星标 / 静音等个人状态。
 */

/** 下拉选中值的编码：`view:<key>` / `smart_folder:<id>` / `folder:<id>`，空串 = 未选。 */
type TargetSelection = string;

function parseTarget(selection: TargetSelection): {
  targetType: CreateShareLinkPayload["targetType"];
  targetId?: string;
  targetKey?: string;
} | null {
  if (!selection) return null;
  if (selection.startsWith("view:")) {
    return { targetType: "view", targetKey: selection.slice("view:".length) };
  }
  if (selection.startsWith("smart_folder:")) {
    return {
      targetType: "smart_folder",
      targetId: selection.slice("smart_folder:".length),
    };
  }
  if (selection.startsWith("folder:")) {
    return { targetType: "folder", targetId: selection.slice("folder:".length) };
  }
  return null;
}

function viewIcon(key: string) {
  if (key === recommendedMeta.type) return <recommendedMeta.icon className="size-4" />;
  const Meta = contentTypeMeta[key as ContentType];
  if (!Meta) return null;
  return <Meta.icon className="size-4" />;
}

const EXPIRY_DAYS: Record<string, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

export function ShareLinksSection() {
  const { t } = useTranslation();

  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [views, setViews] = useState<FilterRule[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [targetSelection, setTargetSelection] = useState<TargetSelection>("");
  const [feedIds, setFeedIds] = useState<string[]>([]);
  const [expiry, setExpiry] = useState("30d");
  const [webEnabled, setWebEnabled] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const { data: feeds = [] } = useFeeds();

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
      setLoadError(shareErrorMessage(err, t("data_control.share_links_load_failed")));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const targetSections = useMemo(
    () => [
      {
        id: "views",
        label: t("data_control.share_links_group_views"),
        options: SHARE_VIEW_KEYS.map((key) => ({
          value: `view:${key}`,
          label: t(viewLabelKey(key) ?? "content_type.article"),
          icon: viewIcon(key),
        })),
      },
      {
        id: "folders",
        label: t("data_control.share_links_group_folders"),
        options: [
          ...views.map((view) => ({
            value: `smart_folder:${view.id}`,
            label: view.name,
            hint: t("data_control.share_links_kind_smart_folder"),
          })),
          ...folders.map((folder) => ({
            value: `folder:${folder.id}`,
            label: folder.name,
            hint: t("data_control.share_links_kind_folder"),
          })),
        ],
      },
    ],
    [t, views, folders],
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

  const handleTargetChange = (value: string) => {
    // 选视图 / 文件夹即清空已选订阅（两类目标互斥）
    setFeedIds([]);
    setTargetSelection(value);
  };

  const handleFeedsChange = (next: string[]) => {
    // 选订阅即清空上面的视图 / 文件夹目标（两类目标互斥）
    if (next.length > 0) setTargetSelection("");
    setFeedIds(next);
  };

  const hasTarget = targetSelection !== "" || feedIds.length > 0;

  const handleCreate = useCallback(async () => {
    const parsed = parseTarget(targetSelection);
    if (!parsed && feedIds.length === 0) return;

    setIsCreating(true);
    setActionError(null);
    try {
      const expiresAt =
        expiry === "never"
          ? null
          : new Date(
              Date.now() + (EXPIRY_DAYS[expiry] ?? 30) * 86_400_000,
            ).toISOString();
      const payload: CreateShareLinkPayload =
        feedIds.length > 0
          ? { targetType: "feeds", feedIds, webEnabled, expiresAt }
          : {
              targetType: parsed!.targetType,
              targetId: parsed!.targetId,
              targetKey: parsed!.targetKey,
              webEnabled,
              expiresAt,
            };
      await createShareLink(payload);
      setTargetSelection("");
      setFeedIds([]);
      await load();
    } catch (err) {
      setActionError(
        shareErrorMessage(err, t("data_control.share_links_create_failed")),
      );
    } finally {
      setIsCreating(false);
    }
  }, [targetSelection, feedIds, webEnabled, expiry, load, t]);

  const handleRevoke = useCallback(async () => {
    if (!confirmRevokeId) return;
    setRevokingId(confirmRevokeId);
    setActionError(null);
    try {
      await deleteShareLink(confirmRevokeId);
      setConfirmRevokeId(null);
      await load();
    } catch (err) {
      setActionError(
        shareErrorMessage(err, t("data_control.share_links_revoke_failed")),
      );
    } finally {
      setRevokingId(null);
    }
  }, [confirmRevokeId, load, t]);

  const noTargets =
    views.length === 0 && folders.length === 0 && feeds.length === 0;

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

        {/* 新建：目标（视图 / 文件夹 与 订阅 互斥）+ 有效期 + 网页开关 */}
        <div className="space-y-2.5">
          <Select
            ariaLabel={t("data_control.share_links_target")}
            value={targetSelection}
            onChange={handleTargetChange}
            sections={targetSections}
            placeholder={t("data_control.share_links_target_placeholder")}
            className="min-w-40"
          />

          <FeedPicker
            feeds={feeds}
            values={feedIds}
            onValuesChange={handleFeedsChange}
          />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-40">
              <Select
                ariaLabel={t("data_control.share_links_expiry")}
                value={expiry}
                onChange={setExpiry}
                options={expiryOptions}
                className="min-w-32"
              />
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
              <span className="text-sm text-foreground">
                {t("data_control.share_links_web_enabled")}
              </span>
              <HeroSwitch
                aria-label={t("data_control.share_links_web_enabled")}
                isSelected={webEnabled}
                onChange={(checked: boolean) => setWebEnabled(checked)}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!hasTarget || isCreating}
              onPress={() => void handleCreate()}
            >
              {isCreating
                ? t("data_control.share_links_creating")
                : t("data_control.share_links_create")}
            </Button>
          </div>

          {noTargets && (
            <div className="text-xs text-muted-foreground">
              {t("data_control.share_links_no_targets")}
            </div>
          )}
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
          <ul className="divide-y divide-border/50">
            {links.map((link) => {
              const webURL = shareWebURL(link.token);
              const typeLabel = resolveShareTargetTypeLabel(link, t);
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
                  className="flex flex-wrap items-center gap-2 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {resolveShareLinkName(link, t)}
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

/** 订阅批量选择器：可搜索的复选列表 + 已选 chips（与视图 / 文件夹目标互斥由上层处理）。 */
function FeedPicker({
  feeds,
  values,
  onValuesChange,
}: {
  feeds: { id: string; title: string }[];
  values: string[];
  onValuesChange: (values: string[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const selected = feeds.filter((feed) => values.includes(feed.id));
  const filtered = feeds.filter((feed) =>
    feed.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const toggle = (id: string) => {
    onValuesChange(
      values.includes(id)
        ? values.filter((item) => item !== id)
        : [...values, id],
    );
  };

  const summary =
    values.length > 0
      ? t("data_control.share_links_selected_feeds", { count: values.length })
      : t("data_control.share_links_pick_feeds");

  return (
    <div className="space-y-2">
      <Popover.Root isOpen={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={(triggerProps) => {
            const { className: triggerClassName, ...rest } = triggerProps;
            return (
              <button
                {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)}
                type="button"
                aria-label={t("data_control.share_links_pick_feeds")}
                className={`flex h-11 w-full items-center justify-between gap-3 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-secondary/50 focus-visible:ring-2 focus-visible:ring-primary ${triggerClassName ?? ""}`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
                    <ListChecks className="size-4" />
                  </span>
                  <span className="min-w-0 truncate text-sm font-medium text-foreground">
                    {summary}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {values.length > 0 && (
                    <Chip
                      size="sm"
                      variant="tertiary"
                      className="border border-border tabular-nums text-muted-foreground"
                    >
                      {values.length}
                    </Chip>
                  )}
                </span>
              </button>
            );
          }}
        />
        <Popover.Content
          placement="bottom start"
          className="w-[22rem] max-w-[calc(100vw-2rem)] p-0"
        >
          <div className="flex flex-col">
            <div className="border-b border-border/60 p-2.5">
              <Input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("data_control.share_links_search_feeds")}
                aria-label={t("data_control.share_links_search_feeds")}
                className="w-full"
              />
            </div>
            <div className="max-h-[min(50vh,20rem)] overflow-y-auto p-1.5">
              {filtered.length === 0 ? (
                <div className="px-2.5 py-3 text-xs text-muted-foreground">
                  {t("data_control.share_links_no_feeds")}
                </div>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {filtered.map((feed) => {
                    const checked = values.includes(feed.id);
                    return (
                      <li key={feed.id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-label={feed.title}
                          onClick={() => toggle(feed.id)}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:bg-secondary/50 focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                            {checked && <Check className="size-4" strokeWidth={2} />}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                            {feed.title}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Popover.Content>
      </Popover.Root>

      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((feed) => (
            <li
              key={feed.id}
              className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-xs text-foreground"
            >
              <span className="max-w-32 truncate">{feed.title}</span>
              <button
                type="button"
                aria-label={t("data_control.share_links_chip_remove")}
                onClick={() => toggle(feed.id)}
                className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
