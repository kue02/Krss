import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, EmptyState, SearchField, Skeleton } from "@heroui/react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { showToast } from "@/stores/toast-store";
import { cn } from "@/lib/utils";
import { invokePluginAction } from "./api";
import {
  ComponentTree,
  ListItemView,
  type ResolvedRowAction,
} from "./ComponentTree";
import { PluginFieldControl } from "./fields";
import { PluginIcon } from "./icons";
import { PluginModal } from "./PluginModal";
import { ActionResultView } from "./action-result";
import {
  areaEntryKind,
  asString,
  pluginLang,
  resolveText,
  stateRows,
  type AreaContribution,
  type ChipTone,
  type DataItem,
  type DataSource,
  type StateSpec,
  type TextContext,
} from "./areas";
import {
  classifyAreaResult,
  describeInvokeError,
  type AreaOutcome,
  type HostErrorState,
} from "./areaResult";
import {
  closeAreaView,
  openAreaView,
  useAreaHostStore,
  type AreaView,
} from "./areaHostStore";
import {
  REFRESH_QUERY_KEYS,
  writeOrDownload,
} from "./useInvokePluginAction";
import { useAreaContributions, usePluginText } from "./useAreas";
import type {
  PluginField,
  PluginInvokeResult,
  PluginSelection,
} from "./types";

/**
 * K0 · F1 统一贡献（`areas`）的宿主渲染。
 *
 * 三条规矩在这里落地：
 *   1. **零残留**：某个 area 没有贡献 ⇒ 这里什么都不渲染（连包裹元素都没有），
 *      所以挂点可以无脑挂 `<AreaEntryList area="sidebar" />`。
 *   2. **插件不传 HTML**：结果行只给 `{key, props}`，宿主按组件白名单画（见 ComponentTree）。
 *   3. **宿主画容器**：模态框（滚动锁 / 移动端贴底 / 禁止点外面关闭 / 触屏不自动聚焦）
 *      一律走 `PluginModal`，插件只给内容。
 *
 * 触发器只负责往 `areaHostStore` 压一层 —— 右键菜单一点就卸载子树，模态框不能挂在触发器里。
 */

/* ------------------------------------------------------------------ 触发器 */

export type AreaEntryVariant =
  /** 条目右键菜单里的一项 */
  | "menu"
  /** 列表行内的图标按钮 */
  | "row"
  /** 独立按钮（侧栏 / 详情页脚） */
  | "button"
  /** 设置页里的一行：标题 + 说明 + 右侧按钮 */
  | "settings"
  /** 详情页脚的一块：标题 + 说明 + 按钮 */
  | "block";

export interface AreaEntryProps {
  contribution: AreaContribution;
  /** 宿主按挂点填的上下文（条目 id / 订阅 id…） */
  selection: PluginSelection;
  variant: AreaEntryVariant;
  className?: string;
}

const EMPTY_SELECTION: PluginSelection = {};

/** 贡献要求的选区是否满足（与旧轨 `PluginSlot` 同口径）。 */
export function fitsAreaSelection(
  contribution: AreaContribution,
  selection: PluginSelection,
): boolean {
  const kind = contribution.selection ?? "none";
  if (kind === "none") return true;
  const count = (selection.entryIds?.length ?? 0) + (selection.feedIds?.length ?? 0);
  if (kind === "single") return count === 1;
  if (kind === "multi") return count >= 1;
  return true;
}

interface AreaInvokeInput {
  action: string;
  config?: Record<string, string>;
  params?: Record<string, unknown>;
  query?: string;
  payload?: unknown;
}

interface AreaRunner {
  invoke: (input: AreaInvokeInput) => Promise<{ result: PluginInvokeResult; outcome: AreaOutcome }>;
  present: (outcome: AreaOutcome) => void;
}

/**
 * 一条贡献背后的动作调用 + 结果分派。
 *
 * 刷新 / 导出文件这些「副作用」与旧轨 `useInvokePluginAction` 同口径（同一个
 * `REFRESH_QUERY_KEYS` 白名单、同一个 `writeOrDownload`）；区别只在结果怎么画：
 * 旧轨一律 toast + `ActionResultView`，这里按 `classifyAreaResult` 分派。
 */
function useAreaRunner(contribution: AreaContribution, selection: PluginSelection): AreaRunner {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = pluginLang(i18n.language);

  const invoke = useCallback(
    async (input: AreaInvokeInput) => {
      const result = await invokePluginAction(contribution.plugin, input.action, {
        surface: contribution.area,
        selection,
        config: input.config,
        params: input.params,
        query: input.query,
        payload: input.payload,
        lang,
      });

      // 副作用（与结果怎么画无关）：文件落盘 / 失效缓存
      if (result.files && result.files.length > 0) void writeOrDownload(result.files);
      const refresh = result.refresh ?? contribution.refresh ?? [];
      for (const name of refresh) {
        const queryKey = REFRESH_QUERY_KEYS[name];
        if (queryKey) void queryClient.invalidateQueries({ queryKey });
      }

      return { result, outcome: classifyAreaResult(result) };
    },
    [contribution.area, contribution.plugin, contribution.refresh, lang, queryClient, selection],
  );

  const present = useCallback(
    (outcome: AreaOutcome) => {
      switch (outcome.type) {
        case "none":
          return;
        case "toast":
          showToast(outcome.message);
          return;
        case "modal":
          openAreaView({ kind: "modal", plugin: contribution.plugin, spec: outcome.spec });
          return;
        case "render":
          openAreaView({ kind: "result", plugin: contribution.plugin, response: outcome.response });
          return;
        case "data":
          openAreaView({ kind: "data", plugin: contribution.plugin, payload: outcome.payload });
          return;
        case "unknown":
          openAreaView({
            kind: "notice",
            tone: "danger",
            title: t("plugin_area.unknown_kind", { kind: outcome.kind }),
          });
          return;
        case "invalid":
          openAreaView({
            kind: "notice",
            tone: "danger",
            title: t("plugin_area.invalid_payload", { kind: outcome.kind }),
          });
          return;
      }
    },
    [contribution.plugin, t],
  );

  return { invoke, present };
}

/** 一次失败的调用：把错误态压成一层宿主提示（403 / 422 / 502 各说各的）。 */
function reportInvokeError(error: unknown, t: (key: string) => string) {
  const state = describeInvokeError(error, t);
  openAreaView({
    kind: "notice",
    tone: "danger",
    title: state.title,
    description: state.description,
  });
}

/**
 * 一条贡献的入口。入口类型三选一（`areaEntryKind`）：
 *   - `query` / `modal`：点开宿主模态框；
 *   - `action`：带 `fields` 先画表单、带 `confirm` 先确认、否则直接调。
 */
export function AreaEntry({ contribution, selection, variant, className }: AreaEntryProps) {
  const { t } = useTranslation();
  const { text } = usePluginText(contribution.plugin);
  const { invoke, present } = useAreaRunner(contribution, selection);
  const [busy, setBusy] = useState(false);

  const kind = areaEntryKind(contribution);
  const title = text(contribution.title);
  const description = text(contribution.description);

  const runAction = useCallback(
    async (config?: Record<string, string>) => {
      const action = contribution.action;
      if (!action) return;
      setBusy(true);
      try {
        const { outcome } = await invoke({ action, config });
        present(outcome);
      } catch (error) {
        reportInvokeError(error, t);
      } finally {
        setBusy(false);
      }
    },
    [contribution.action, invoke, present, t],
  );

  const open = useCallback(() => {
    if (kind === "query") {
      openAreaView({ kind: "query", plugin: contribution.plugin, contribution, selection });
      return;
    }
    if (kind === "modal" && contribution.modal) {
      openAreaView({ kind: "modal", plugin: contribution.plugin, spec: contribution.modal });
      return;
    }
    if (kind !== "action") return;
    if (contribution.fields && contribution.fields.length > 0) {
      openAreaView({ kind: "form", plugin: contribution.plugin, contribution, selection });
      return;
    }
    const confirm = text(contribution.confirm);
    if (confirm) {
      openAreaView({ kind: "confirm", message: confirm, onConfirm: () => void runAction() });
      return;
    }
    void runAction();
  }, [contribution, kind, runAction, selection, text]);

  // 入口不合法 / 选区不满足：宿主零残留
  if (!kind || contribution.visible === false) return null;
  if (!fitsAreaSelection(contribution, selection)) return null;

  const label = kind === "action" ? t("plugin_area.run") : t("plugin_area.open");
  const icon = <PluginIcon name={contribution.icon} className="size-4 shrink-0 text-muted-foreground" />;

  if (variant === "menu") {
    return (
      <ContextMenuItem onSelect={open} disabled={busy} className={className}>
        {icon}
        {title}
      </ContextMenuItem>
    );
  }

  if (variant === "row") {
    return (
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        aria-label={title}
        onPress={open}
        isDisabled={busy}
        isPending={busy}
        className={className}
        data-slot="plugin-area-row-action"
      >
        {icon}
      </Button>
    );
  }

  if (variant === "button") {
    return (
      <Button
        size="sm"
        variant="ghost"
        onPress={open}
        isDisabled={busy}
        isPending={busy}
        className={className}
        data-slot="plugin-area-button"
      >
        {icon}
        {title}
      </Button>
    );
  }

  if (variant === "block") {
    return (
      <div className={cn("space-y-1.5", className)} data-slot="plugin-area-block">
        <div className="flex items-center gap-2">
          {icon}
          <p className="text-sm font-medium text-foreground">{title}</p>
        </div>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
        <Button size="sm" variant="secondary" onPress={open} isDisabled={busy} isPending={busy}>
          {label}
        </Button>
      </div>
    );
  }

  // settings：一行 = 标题 + 说明 + 右侧按钮（与设置页其它行同构）
  return (
    <div
      className={cn("flex items-start justify-between gap-3", className)}
      data-slot="plugin-area-settings"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon}
          <p className="text-sm font-medium text-foreground">{title}</p>
        </div>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      <Button
        size="sm"
        variant="ghost"
        onPress={open}
        isDisabled={busy}
        isPending={busy}
        className="shrink-0"
      >
        {label}
      </Button>
    </div>
  );
}

export interface AreaEntryListProps {
  area: AreaContribution["area"];
  contributions: AreaContribution[];
  selection?: PluginSelection;
  variant: AreaEntryVariant;
  className?: string;
  /** 列表容器（行内动作 / 菜单项通常不需要容器） */
  wrapperClassName?: string;
}

/** 一个挂点上的全部贡献；没有贡献就什么都不渲染（零残留）。 */
export function AreaEntryList({
  area,
  contributions,
  selection = EMPTY_SELECTION,
  variant,
  className,
  wrapperClassName,
}: AreaEntryListProps) {
  const visible = useMemo(
    () => contributions.filter((item) => item.area === area && areaEntryKind(item) !== null),
    [area, contributions],
  );
  if (visible.length === 0) return null;

  const entries = visible.map((contribution) => (
    <AreaEntry
      key={contribution.id}
      contribution={contribution}
      selection={selection}
      variant={variant}
      className={className}
    />
  ));

  if (!wrapperClassName) return <>{entries}</>;
  return (
    <div className={wrapperClassName} data-slot="plugin-area-list" data-area={area}>
      {entries}
    </div>
  );
}

export type AreaMountProps = Omit<AreaEntryListProps, "contributions">;

/**
 * 挂点用的最简写法：宿主页面只说「这个 area 挂在哪」，数据自己去取。
 * 没有贡献时返回 null（零残留），所以宿主页面可以无脑插。
 */
export function AreaMount(props: AreaMountProps) {
  const contributions = useAreaContributions(props.area);
  return <AreaEntryList {...props} contributions={contributions} />;
}

/* ------------------------------------------------------------------ 数据源面板 */

type QueryStatus = "idle" | "loading" | "ready" | "empty" | "error";

const BADGE_TONES: readonly ChipTone[] = ["neutral", "info", "success", "warning", "danger"];

function badgeTone(value: unknown): ChipTone | undefined {
  const raw = asString(value);
  return raw && (BADGE_TONES as readonly string[]).includes(raw) ? (raw as ChipTone) : undefined;
}

function StateBlock({
  fallbackTitle,
  fallbackDescription,
  icon,
  slot,
  children,
}: {
  fallbackTitle: string;
  fallbackDescription?: string;
  icon?: string;
  slot: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1 py-6 text-center" data-slot={slot}>
      {icon && <PluginIcon name={icon} className="size-6 text-muted-foreground" />}
      <p className="text-sm font-medium text-foreground">{fallbackTitle}</p>
      {fallbackDescription && <p className="text-xs text-muted-foreground">{fallbackDescription}</p>}
      {children}
    </div>
  );
}

/** 一行结果：`item.props` 与默认 props 合并（行覆盖默认），按 `item.component` 画。 */
function AreaRow({
  component,
  props,
  ctx,
  actions,
  onAction,
}: {
  component: string;
  props: Record<string, unknown>;
  ctx: TextContext;
  actions?: ResolvedRowAction[];
  onAction?: (action: ResolvedRowAction) => void;
}) {
  if (component === "list-item") {
    return (
      <ListItemView
        title={resolveText(props.title, ctx)}
        subtitle={resolveText(props.subtitle, ctx) || undefined}
        avatar={asString(props.avatar)}
        badge={resolveText(props.badge, ctx) || undefined}
        badgeTone={badgeTone(props.badgeTone)}
        actions={actions}
        onAction={onAction}
      />
    );
  }
  // 其它白名单组件（chip / alert / image…）也照画，不限定 list-item
  return <ComponentTree nodes={[{ type: component, props }]} ctx={ctx} />;
}

export interface AreaQueryPanelProps {
  contribution: AreaContribution;
  selection: PluginSelection;
}

/** 贡献带 `query` 时的宿主数据源面板（输入框 → 动作 → 三态 → 结果行）。 */
export function AreaQueryPanel({ contribution, selection }: AreaQueryPanelProps) {
  const source = contribution.query;
  if (!source) return null;
  return <AreaQueryPanelBody contribution={contribution} selection={selection} source={source} />;
}

function AreaQueryPanelBody({
  contribution,
  selection,
  source,
}: AreaQueryPanelProps & { source: DataSource }) {
  const { t } = useTranslation();
  const { ctx, text } = usePluginText(contribution.plugin);
  const { invoke, present } = useAreaRunner(contribution, selection);

  const [input, setInput] = useState("");
  const [status, setStatus] = useState<QueryStatus>("idle");
  const [items, setItems] = useState<DataItem[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<HostErrorState | null>(null);
  const [rowError, setRowError] = useState<HostErrorState | null>(null);
  const [pendingRow, setPendingRow] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);

  const itemsRef = useRef<DataItem[]>([]);
  const queriedRef = useRef("");
  const autoRanRef = useRef(false);

  const debounceMs = source.debounceMs ?? 0;
  const placeholder = text(source.placeholder) || t("plugin_area.query.placeholder");
  const states = source.states;

  const runQuery = useCallback(
    async (query: string) => {
      queriedRef.current = query;
      setStatus("loading");
      setError(null);
      setRowError(null);
      try {
        const { outcome } = await invoke({ action: source.action, params: source.params, query });
        if (outcome.type === "data") {
          setItems(outcome.payload.items);
          itemsRef.current = outcome.payload.items;
          setTotal(outcome.payload.total);
          setStatus(outcome.payload.items.length > 0 ? "ready" : "empty");
          return;
        }
        if (outcome.type === "none") {
          setItems([]);
          itemsRef.current = [];
          setTotal(0);
          setStatus("empty");
          return;
        }
        // 插件没按数据源该有的样子回答：照常分派（toast / 模态框 / 错误态），列表保持原样
        present(outcome);
        setStatus(itemsRef.current.length > 0 ? "ready" : "empty");
      } catch (caught) {
        setStatus("error");
        setError(describeInvokeError(caught, t));
      }
    },
    [invoke, present, source.action, source.params, t],
  );

  // 打开即查（缺省 true）
  useEffect(() => {
    if (autoRanRef.current || source.auto === false) return;
    autoRanRef.current = true;
    void runQuery("");
  }, [runQuery, source.auto]);

  // 输入即查（debounceMs > 0）：用户开始输入后才防抖
  useEffect(() => {
    if (debounceMs <= 0 || !typed) return;
    const timer = window.setTimeout(() => void runQuery(input), debounceMs);
    return () => window.clearTimeout(timer);
  }, [debounceMs, input, runQuery, typed]);

  const rowActions = useMemo<ResolvedRowAction[]>(
    () =>
      (source.actions ?? []).map((action) => ({
        id: action.id,
        label: text(action.label),
        icon: action.icon,
        style: action.style ?? "default",
        confirm: action.confirm ? text(action.confirm) : undefined,
      })),
    [source.actions, text],
  );

  const runRowAction = useCallback(
    async (action: ResolvedRowAction, item: DataItem) => {
      setPendingRow(`${item.key}\u0000${action.id}`);
      setRowError(null);
      try {
        const { outcome } = await invoke({
          action: action.id,
          params: source.params,
          query: input,
          payload: item.props ? { key: item.key, props: item.props } : { key: item.key },
        });
        if (outcome.type === "data") {
          // 动作带回了新数据：刷新当前列表
          await runQuery(queriedRef.current);
          return;
        }
        if (outcome.type === "none") return;
        present(outcome);
      } catch (caught) {
        setRowError(describeInvokeError(caught, t));
      } finally {
        setPendingRow(null);
      }
    },
    [input, invoke, present, runQuery, source.params, t],
  );

  const onRowAction = useCallback(
    (item: DataItem, action: ResolvedRowAction) => {
      if (action.confirm) {
        openAreaView({
          kind: "confirm",
          message: action.confirm,
          onConfirm: () => void runRowAction(action, item),
        });
        return;
      }
      void runRowAction(action, item);
    },
    [runRowAction],
  );

  const rows = useMemo(
    () =>
      items.map((item) => ({
        key: item.key,
        props: { ...(source.item.props ?? {}), ...(item.props ?? {}) },
      })),
    [items, source.item.props],
  );

  const stateTitle = (spec: StateSpec | undefined, fallbackKey: string) =>
    text(spec?.title) || t(fallbackKey);
  const stateDescription = (spec: StateSpec | undefined, fallbackKey: string) =>
    text(spec?.description) || t(fallbackKey);

  return (
    <div className="space-y-3" data-slot="plugin-area-query">
      <div className="flex items-center gap-2">
        <SearchField
          value={input}
          onChange={(value) => {
            setInput(value);
            setTyped(true);
          }}
          onSubmit={(value) => void runQuery(value)}
          className="min-w-0 flex-1"
          aria-label={placeholder}
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={placeholder} />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        {debounceMs <= 0 && (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void runQuery(input)}
            isDisabled={status === "loading"}
            isPending={status === "loading"}
          >
            {t("plugin_area.query.search")}
          </Button>
        )}
      </div>

      {status === "idle" && (
        <StateBlock
          slot="plugin-area-idle"
          icon={states?.idle?.icon}
          fallbackTitle={stateTitle(states?.idle, "plugin_area.state.idle.title")}
          fallbackDescription={stateDescription(states?.idle, "plugin_area.state.idle.description")}
        />
      )}

      {status === "loading" && (
        <div data-slot="plugin-area-loading" role="status" aria-live="polite">
          <span className="sr-only">{stateTitle(states?.loading, "plugin_area.state.loading.title")}</span>
          <div className="space-y-2">
            {Array.from({ length: stateRows(states?.loading) }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full rounded-lg" />
            ))}
          </div>
        </div>
      )}

      {status === "empty" && (
        <EmptyState data-slot="plugin-area-empty">
          <StateBlock
            slot="plugin-area-empty-state"
            icon={states?.empty?.icon}
            fallbackTitle={stateTitle(states?.empty, "plugin_area.state.empty.title")}
            fallbackDescription={stateDescription(states?.empty, "plugin_area.state.empty.description")}
          />
        </EmptyState>
      )}

      {status === "error" && error && (
        <Alert status="danger" data-slot="plugin-area-error">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{stateTitle(states?.error, "plugin_area.state.error.title")}</Alert.Title>
            <Alert.Description>
              {text(states?.error?.description) || error.title}
              {error.description ? ` · ${error.description}` : ""}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {status === "ready" && (
        <div className="space-y-2">
          <ul className="divide-y divide-border/50" data-slot="plugin-area-list-rows">
            {rows.map((row) => (
              <li key={row.key}>
                <AreaRow
                  component={source.item.component}
                  props={row.props}
                  ctx={ctx}
                  actions={rowActions.map((action) => ({
                    ...action,
                    disabled: pendingRow !== null,
                  }))}
                  onAction={(action) => {
                    const item = items.find((candidate) => candidate.key === row.key);
                    if (item) onRowAction(item, action);
                  }}
                />
              </li>
            ))}
          </ul>
          {total > rows.length && (
            <p className="text-xs text-muted-foreground">
              {t("plugin_area.query.total", { shown: rows.length, total })}
            </p>
          )}
        </div>
      )}

      {rowError && (
        <Alert status="danger" data-slot="plugin-area-row-error">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{rowError.title}</Alert.Title>
            {rowError.description && <Alert.Description>{rowError.description}</Alert.Description>}
          </Alert.Content>
        </Alert>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ 顶层弹层 */

type ModalView = Extract<AreaView, { kind: "modal" }>;
type QueryView = Extract<AreaView, { kind: "query" }>;
type ResultView = Extract<AreaView, { kind: "result" }>;
type DataView = Extract<AreaView, { kind: "data" }>;
type NoticeView = Extract<AreaView, { kind: "notice" }>;
type ConfirmView = Extract<AreaView, { kind: "confirm" }>;
type FormView = Extract<AreaView, { kind: "form" }>;

/** 模态框容器：插件只给内容，容器规则全在 `PluginModal` 里。 */
function AreaModalShell({
  title,
  icon,
  size,
  testId,
  children,
  footer,
}: {
  title: string;
  icon?: string;
  size?: "sm" | "md" | "lg";
  testId: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const close = useAreaHostStore((state) => state.pop);
  return (
    <PluginModal
      isOpen
      onClose={close}
      title={title}
      icon={icon}
      size={size}
      footer={footer}
      data-testid={testId}
    >
      {children}
    </PluginModal>
  );
}

function AreaModalView({ view }: { view: ModalView }) {
  const { ctx, text } = usePluginText(view.plugin);
  const [values, setValues] = useState<Record<string, string>>({});
  const description = text(view.spec.description);
  const onFieldChange = useCallback((key: string, value: string) => {
    setValues((previous) => ({ ...previous, [key]: value }));
  }, []);
  return (
    <AreaModalShell
      title={text(view.spec.title)}
      icon={view.spec.icon}
      size={view.spec.size}
      testId="plugin-area-modal"
      footer={
        view.spec.footer && view.spec.footer.length > 0 ? (
          <ComponentTree nodes={view.spec.footer} ctx={ctx} values={values} onFieldChange={onFieldChange} />
        ) : undefined
      }
    >
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
      <ComponentTree nodes={view.spec.body} ctx={ctx} values={values} onFieldChange={onFieldChange} />
    </AreaModalShell>
  );
}

function AreaQueryView({ view }: { view: QueryView }) {
  const { text } = usePluginText(view.plugin);
  return (
    <AreaModalShell
      title={text(view.contribution.title)}
      icon={view.contribution.icon}
      testId="plugin-area-query-modal"
    >
      <AreaQueryPanel contribution={view.contribution} selection={view.selection} />
    </AreaModalShell>
  );
}

function AreaResultHost({ view }: { view: ResultView }) {
  const { t } = useTranslation();
  return (
    <AreaModalShell title={t("plugin_area.result.title")} testId="plugin-area-result">
      <ActionResultView plugin={view.plugin} response={view.response} />
    </AreaModalShell>
  );
}

function AreaDataView({ view }: { view: DataView }) {
  const { t } = useTranslation();
  const { ctx } = usePluginText(view.plugin);
  const items = view.payload.items;
  return (
    <AreaModalShell title={t("plugin_area.data.title")} testId="plugin-area-data">
      <ul className="divide-y divide-border/50" data-slot="plugin-area-data-list">
        {items.map((item) => (
          <li key={item.key}>
            <AreaRow component="list-item" props={item.props ?? {}} ctx={ctx} />
          </li>
        ))}
      </ul>
      {view.payload.total > items.length && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("plugin_area.query.total", { shown: items.length, total: view.payload.total })}
        </p>
      )}
    </AreaModalShell>
  );
}

function AreaNoticeView({ view }: { view: NoticeView }) {
  const { t } = useTranslation();
  const close = useAreaHostStore((state) => state.pop);
  return (
    <AreaModalShell
      title={view.title}
      testId="plugin-area-notice"
      footer={
        <Button size="sm" variant="secondary" onPress={close}>
          {t("plugin_area.close")}
        </Button>
      }
    >
      {view.description ? (
        <Alert status={view.tone === "danger" ? "danger" : "default"} data-slot="plugin-area-notice-body">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{view.description}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}
    </AreaModalShell>
  );
}

function AreaConfirmView({ view }: { view: ConfirmView }) {
  const { t } = useTranslation();
  const close = useAreaHostStore((state) => state.pop);
  return (
    <AreaModalShell
      title={t("plugin_area.confirm.title")}
      testId="plugin-area-confirm"
      footer={
        <>
          <Button size="sm" variant="ghost" onPress={close}>
            {t("plugin_area.confirm.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onPress={() => {
              close();
              view.onConfirm();
            }}
          >
            {t("plugin_area.confirm.ok")}
          </Button>
        </>
      }
    >
      <p className="text-sm text-foreground">{view.message}</p>
    </AreaModalShell>
  );
}

/** 贡献带 `fields`：先收参数，再调动作（`config` 原样透传）。 */
function AreaFormView({ view }: { view: FormView }) {
  const { t } = useTranslation();
  const { text } = usePluginText(view.plugin);
  const { invoke, present } = useAreaRunner(view.contribution, view.selection);
  const close = useAreaHostStore((state) => state.pop);
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const fields = useMemo<PluginField[]>(
    () =>
      (view.contribution.fields ?? []).map((field) => ({
        ...field,
        label: text(field.label),
        placeholder: field.placeholder ? text(field.placeholder) : undefined,
        help: field.help ? text(field.help) : undefined,
        options: field.options?.map((option) => ({ ...option, label: text(option.label) })),
      })),
    [text, view.contribution.fields],
  );

  const submit = useCallback(async () => {
    const action = view.contribution.action;
    if (!action) return;
    const missing = fields
      .filter((field) => field.required && !(values[field.key] ?? "").trim())
      .map((field) => field.key);
    if (missing.length > 0) {
      setInvalid(missing);
      return;
    }
    setBusy(true);
    try {
      const { outcome } = await invoke({ action, config: values });
      close();
      present(outcome);
    } catch (error) {
      close();
      reportInvokeError(error, t);
    } finally {
      setBusy(false);
    }
  }, [close, fields, invoke, present, t, values, view.contribution.action]);

  return (
    <AreaModalShell
      title={text(view.contribution.title)}
      icon={view.contribution.icon}
      testId="plugin-area-form"
      footer={
        <>
          <Button size="sm" variant="ghost" onPress={close}>
            {t("plugin_area.confirm.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onPress={() => void submit()}
            isDisabled={busy}
            isPending={busy}
          >
            {t("plugin_area.form.submit")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {fields.map((field) => (
          <PluginFieldControl
            key={field.key}
            field={field}
            value={values[field.key] ?? ""}
            invalid={invalid.includes(field.key)}
            onChange={(key, value) => {
              setValues((previous) => ({ ...previous, [key]: value }));
              setInvalid((previous) => previous.filter((item) => item !== key));
            }}
          />
        ))}
        {invalid.length > 0 && (
          <p className="text-xs text-destructive">{t("plugin_area.form.required")}</p>
        )}
      </div>
    </AreaModalShell>
  );
}

/**
 * 顶层弹层宿主：挂在 App 顶层（与 `PluginActionDialog` 同级），画栈顶那一层。
 *
 * 用栈而不是单值：数据源面板里的行内动作还可能再弹一层，关掉上面那层要回到数据源面板。
 */
export function AreaHostDialog() {
  const stack = useAreaHostStore((state) => state.stack);
  const top = stack[stack.length - 1];
  if (!top) return null;
  // 换一层就换一个实例：上一层的表单值 / 查询结果不会串到下一层
  const key = `${stack.length}:${top.kind}`;
  switch (top.kind) {
    case "modal":
      return <AreaModalView key={key} view={top} />;
    case "query":
      return <AreaQueryView key={key} view={top} />;
    case "result":
      return <AreaResultHost key={key} view={top} />;
    case "data":
      return <AreaDataView key={key} view={top} />;
    case "notice":
      return <AreaNoticeView key={key} view={top} />;
    case "confirm":
      return <AreaConfirmView key={key} view={top} />;
    case "form":
      return <AreaFormView key={key} view={top} />;
  }
}

export { closeAreaView, openAreaView };
