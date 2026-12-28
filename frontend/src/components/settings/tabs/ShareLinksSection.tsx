import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
  type Key,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  Button,
  Chip,
  Dropdown,
  Input,
  Popover,
  Skeleton,
} from "@heroui/react";
import {
  Atom,
  Check,
  Copy,
  ExternalLink,
  Link2,
  ListChecks,
  MoreHorizontal,
  Trash2,
  X,
} from "lucide-react";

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
 * 设置 → 插件里的「只读分享链接」内置能力卡片（issue #26）。
 *
 * 形态上与外部插件卡同一套细边框语言：图标 + 名称 + 内置徽章 + 说明，没有启停开关
 * （公开路由 / 频控 / DB 仍由宿主提供，不注册为外部插件）。
 *
 * 一个分组下拉选视图 / 文件夹（智能文件夹 + 订阅文件夹），或批量选一组订阅；
 * 两类目标互斥。创建、复制 / 打开、撤销都在这张卡片内完成；列表项实时带目标名与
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
  // 订阅列表刷新后若已选订阅被删除，按当前可用订阅过滤，避免残留 chip / 提交已删 id。
  const validFeedIds = useMemo(() => {
    const available = new Set(feeds.map((feed) => feed.id));
    return feedIds.filter((id) => available.has(id));
  }, [feeds, feedIds]);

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
      setLoadError(shareErrorMessage(err, t("share_links.load_failed")));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const targetSections = useMemo(
    () => [
      {
        id: "views",
        label: t("share_links.group_views"),
        options: SHARE_VIEW_KEYS.map((key) => ({
          value: `view:${key}`,
          label: t(viewLabelKey(key) ?? "content_type.article"),
          icon: viewIcon(key),
        })),
      },
      {
        id: "folders",
        label: t("share_links.group_folders"),
        options: [
          ...views.map((view) => ({
            value: `smart_folder:${view.id}`,
            label: view.name,
            hint: t("share_links.kind_smart_folder"),
          })),
          ...folders.map((folder) => ({
            value: `folder:${folder.id}`,
            label: folder.name,
            hint: t("share_links.kind_folder"),
          })),
        ],
      },
    ],
    [t, views, folders],
  );

  const expiryOptions = useMemo(
    () => [
      { value: "never", label: t("share_links.expiry_never") },
      { value: "7d", label: t("share_links.expiry_7d") },
      { value: "30d", label: t("share_links.expiry_30d") },
      { value: "90d", label: t("share_links.expiry_90d") },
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

  const hasTarget = targetSelection !== "" || validFeedIds.length > 0;

  const handleCreate = useCallback(async () => {
    const parsed = parseTarget(targetSelection);
    if (!parsed && validFeedIds.length === 0) return;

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
        validFeedIds.length > 0
          ? { targetType: "feeds", feedIds: validFeedIds, webEnabled, expiresAt }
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
        shareErrorMessage(err, t("share_links.create_failed")),
      );
    } finally {
      setIsCreating(false);
    }
  }, [targetSelection, validFeedIds, webEnabled, expiry, load, t]);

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
        shareErrorMessage(err, t("share_links.revoke_failed")),
      );
    } finally {
      setRevokingId(null);
    }
  }, [confirmRevokeId, load, t]);

  const noTargets =
    views.length === 0 && folders.length === 0 && feeds.length === 0;

  return (
    <div
      data-testid="share-links-builtin"
      className="rounded-lg border border-border/60"
    >
      {/* 卡头：与外部插件卡同一套细边框语言；内置能力，不伪造启停开关 */}
      <div className="flex flex-wrap items-start justify-between gap-3 p-3.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Link2 className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h3 className="text-sm font-medium text-foreground">
                {t("share_links.title")}
              </h3>
              <Chip
                size="sm"
                variant="tertiary"
                className="border border-border text-muted-foreground"
              >
                {t("plugins.builtin")}
              </Chip>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t("share_links.hint")}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-3 px-3.5 pb-3.5">
        {/* 新建：目标（视图 / 文件夹 与 订阅 互斥）+ 有效期 + 网页开关 */}
        <div className="space-y-2.5">
          <Select
            ariaLabel={t("share_links.target")}
            value={targetSelection}
            onChange={handleTargetChange}
            sections={targetSections}
            placeholder={t("share_links.target_placeholder")}
          />

          <FeedPicker
            feeds={feeds}
            values={validFeedIds}
            onValuesChange={handleFeedsChange}
          />

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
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
            <Button
              size="sm"
              variant="secondary"
              className="h-10 w-full shrink-0 sm:h-9 sm:w-auto"
              isDisabled={!hasTarget || isCreating}
              onPress={() => void handleCreate()}
            >
              {isCreating
                ? t("share_links.creating")
                : t("share_links.create")}
            </Button>
          </div>

          {noTargets && (
            <p className="text-xs text-muted-foreground">
              {t("share_links.no_targets")}
            </p>
          )}
        </div>

        {loadError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <span className="break-all">{loadError}</span>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => void load()}
            >
              {t("share_links.retry")}
            </Button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="break-all rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {actionError}
          </div>
        )}

        {/* 已有链接列表 */}
        {links === null && !loadError ? (
          <div className="space-y-2" aria-label={t("share_links.loading")}>
            <Skeleton className="h-6 w-full rounded" />
            <Skeleton className="h-6 w-2/3 rounded" />
            <Skeleton className="h-6 w-1/2 rounded" />
          </div>
        ) : links === null ? null : links.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground">
            {t("share_links.empty")}
          </p>
        ) : (
          <ul className="divide-y divide-border/50">
            {links.map((link) => {
              const webURL = shareWebURL(link.token);
              const typeLabel = resolveShareTargetTypeLabel(link, t);
              const expiresLabel = link.expired
                ? t("share_links.status_expired")
                : link.expiresAt
                  ? t("share_links.expires_at", {
                      date: formatShareDateTime(link.expiresAt),
                    })
                  : t("share_links.expires_never");
              const statuses = [
                link.targetMissing
                  ? t("share_links.status_target_missing")
                  : "",
                !link.webEnabled
                  ? t("share_links.status_web_off")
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
                      <span className="truncate text-sm font-medium text-foreground">
                        {resolveShareLinkName(link, t)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {typeLabel}
                      </span>
                      {statuses.map((status) => (
                        <Chip
                          key={status}
                          size="sm"
                          variant="tertiary"
                          className="border border-border tabular-nums text-muted-foreground"
                        >
                          {status}
                        </Chip>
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

                  <div className="flex shrink-0 items-center gap-1">
                    {canOpenWeb && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("share_links.open")}
                        onPress={() =>
                          window.open(webURL, "_blank", "noopener,noreferrer")
                        }
                      >
                        <ExternalLink className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t("share_links.copy_web")}
                      onPress={() =>
                        void copyToClipboard(
                          webURL,
                          t("share_links.copied"),
                          t("share_links.copy_failed"),
                        )
                      }
                    >
                      <Copy className="size-3.5" />
                    </Button>
                    <LinkRowMenu
                      revoking={revokingId === link.id}
                      onCopyJson={() =>
                        void copyToClipboard(
                          shareJSONURL(link.token),
                          t("share_links.copied"),
                          t("share_links.copy_failed"),
                        )
                      }
                      onCopyAtom={() =>
                        void copyToClipboard(
                          shareAtomURL(link.token),
                          t("share_links.copied"),
                          t("share_links.copy_failed"),
                        )
                      }
                      onRevoke={() => setConfirmRevokeId(link.id)}
                    />
                  </div>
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
                  {t("share_links.revoke")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </div>
  );
}

/** 行尾「⋯」菜单：JSON / Atom 复制与撤销收起来，卡片上只留打开与复制网页。 */
function LinkRowMenu({
  revoking,
  onCopyJson,
  onCopyAtom,
  onRevoke,
}: {
  revoking: boolean;
  onCopyJson: () => void;
  onCopyAtom: () => void;
  onRevoke: () => void;
}) {
  const { t } = useTranslation();
  const menuLabel = t("automation.more_actions");
  const handleAction = (key: Key) => {
    const actionKey = String(key);
    if (actionKey === "json") onCopyJson();
    else if (actionKey === "atom") onCopyAtom();
    else onRevoke();
  };
  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={menuLabel}
        className="inline-flex size-8 items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground data-[pressed]:bg-secondary"
      >
        <MoreHorizontal className="size-4" />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu aria-label={menuLabel} onAction={handleAction}>
          <Dropdown.Item
            id="json"
            textValue={t("share_links.copy_json")}
          >
            <Copy className="size-4" />
            <MenuLabel>{t("share_links.copy_json")}</MenuLabel>
          </Dropdown.Item>
          <Dropdown.Item
            id="atom"
            textValue={t("share_links.copy_atom")}
          >
            <Atom className="size-4" />
            <MenuLabel>{t("share_links.copy_atom")}</MenuLabel>
          </Dropdown.Item>
          <Dropdown.Item
            id="revoke"
            textValue={t("share_links.revoke")}
            variant="danger"
            isDisabled={revoking}
          >
            <Trash2 className="size-4" />
            <MenuLabel>{t("share_links.revoke")}</MenuLabel>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** 菜单文本标签：与下拉项图标对齐。 */
function MenuLabel({ children }: { children: ReactNode }) {
  return <span className="text-sm">{children}</span>;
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
      ? t("share_links.selected_feeds", { count: values.length })
      : t("share_links.pick_feeds");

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
                aria-label={t("share_links.pick_feeds")}
                className={`flex h-10 w-full items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 text-left outline-none transition-colors hover:bg-secondary/50 focus-visible:ring-2 focus-visible:ring-primary sm:h-9 ${triggerClassName ?? ""}`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <ListChecks className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate text-sm text-foreground">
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
                placeholder={t("share_links.search_feeds")}
                aria-label={t("share_links.search_feeds")}
                className="w-full"
              />
            </div>
            <div className="max-h-[min(50vh,20rem)] overflow-y-auto p-1.5">
              {filtered.length === 0 ? (
                <div className="px-2.5 py-3 text-xs text-muted-foreground">
                  {t("share_links.no_feeds")}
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
                aria-label={t("share_links.chip_remove")}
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
