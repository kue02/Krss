import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Input, Modal } from "@heroui/react";
import { ListChecks, Search } from "lucide-react";
import { ApiError, listEntries, searchEntries } from "@/api";
import { useFeeds } from "@/hooks/useFeeds";
import type { Entry } from "@/types/api";

/** 手动选条目预览的上限（与后端 previewSelectedMaxEntries 对齐） */
export const ENTRY_PICKER_MAX = 50;

function formatEntryDate(entry: Entry): string {
  const raw = entry.publishedAt ?? entry.createdAt;
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString();
}

/**
 * 「选择条目…」弹窗：搜索 + 多选最近条目，用于只对所选条目跑一次规则预览。
 *
 * 默认列出最近 50 条（含被规则静音的条目 —— 用户常想验证「这条为什么被静音」）；
 * 输入关键词后改走 /api/entries/search。最多选 50 条（与后端一致），选满后未勾选项禁用。
 */
export function EntryPickerDialog({
  open,
  onClose,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (entries: Entry[]) => void;
}) {
  const { t } = useTranslation();
  const { data: feeds } = useFeeds();
  const [query, setQuery] = useState("");
  // 结果带着「是哪次关键词的结果」：关键词变了但新结果还没回来时自然处于加载态，无需在 effect 里同步 setState
  const [data, setData] = useState<{ keyword: string; entries: Entry[] } | null>(
    null,
  );
  const [failure, setFailure] = useState<{
    keyword: string;
    message: string;
  } | null>(null);
  const [selected, setSelected] = useState<Map<string, Entry>>(new Map());

  const feedTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const feed of feeds ?? []) map.set(feed.id, feed.title);
    return map;
  }, [feeds]);

  const keyword = query.trim();
  const entries =
    data && data.keyword === keyword ? data.entries : [];
  const loading = !data || data.keyword !== keyword;
  const error =
    failure && failure.keyword === keyword ? failure.message : null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = () =>
      keyword
        ? searchEntries(keyword, { limit: ENTRY_PICKER_MAX })
        : listEntries({ limit: ENTRY_PICKER_MAX, includeMuted: true });

    const run = () => {
      void load()
        .then((response) => {
          if (cancelled) return;
          setData({ keyword, entries: response.entries ?? [] });
          setFailure(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setData({ keyword, entries: [] });
          setFailure({
            keyword,
            message: err instanceof ApiError ? err.message : String(err),
          });
        });
    };

    // 搜索防抖 250ms；空关键词直接取最近条目
    if (!keyword) {
      run();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(run, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, keyword]);

  const toggle = (entry: Entry, checked: boolean) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (checked) {
        if (next.size >= ENTRY_PICKER_MAX && !next.has(entry.id)) return prev;
        next.set(entry.id, entry);
      } else {
        next.delete(entry.id);
      }
      return next;
    });
  };

  const atLimit = selected.size >= ENTRY_PICKER_MAX;

  return (
    <Modal>
      <Modal.Backdrop
        isOpen={open}
        onOpenChange={(next) => !next && onClose()}
      >
        <Modal.Container>
          <Modal.Dialog className="max-w-xl">
            <Modal.CloseTrigger />
            <div className="text-sm font-medium">
              {t("automation.preview_picker_title")}
            </div>
            <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t("automation.preview_picker_desc", { max: ENTRY_PICKER_MAX })}
            </div>

            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("automation.preview_picker_search")}
                aria-label={t("automation.preview_picker_search")}
                className="w-full pl-9"
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                {query.trim()
                  ? t("automation.preview_picker_search_hint")
                  : t("automation.preview_picker_recent_hint")}
              </span>
              <span className="shrink-0 tabular-nums">
                {t("automation.preview_picker_max", {
                  count: selected.size,
                  max: ENTRY_PICKER_MAX,
                })}
              </span>
            </div>

            <div className="mt-1.5 max-h-80 overflow-y-auto rounded-md border border-border p-2">
              {loading && entries.length === 0 && (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {t("common.loading")}
                </div>
              )}
              {!loading && entries.length === 0 && (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {t("automation.preview_picker_empty")}
                </div>
              )}
              {entries.map((entry) => {
                const checked = selected.has(entry.id);
                const feedTitle =
                  feedTitles.get(entry.feedId) ?? entry.feedId ?? "";
                return (
                  <Checkbox
                    key={entry.id}
                    isSelected={checked}
                    isDisabled={!checked && atLimit}
                    onChange={(isSelected) => toggle(entry, isSelected)}
                    className="flex w-full flex-row cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-secondary/40"
                  >
                    <Checkbox.Control className="shrink-0">
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Checkbox.Content className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">
                        {entry.title || t("automation.preview_untitled")}
                      </span>
                    </Checkbox.Content>
                    <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground">
                      {[feedTitle, formatEntryDate(entry)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </Checkbox>
                );
              })}
            </div>

            {atLimit && (
              <div className="mt-2 text-[11px] text-muted-foreground">
                {t("automation.preview_picker_max_reached", {
                  max: ENTRY_PICKER_MAX,
                })}
              </div>
            )}
            {error && <div className="mt-2 text-xs text-destructive">{error}</div>}

            <div className="mt-4 flex items-center justify-between gap-2">
              <Button
                size="sm"
                variant="ghost"
                isDisabled={selected.size === 0}
                onPress={() => setSelected(new Map())}
              >
                {t("automation.preview_picker_clear")}
              </Button>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onPress={onClose}>
                  {t("automation.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={selected.size === 0}
                  onPress={() => {
                    onConfirm([...selected.values()]);
                    onClose();
                  }}
                >
                  <ListChecks className="size-3.5" />
                  {t("automation.preview_picker_confirm")}
                </Button>
              </div>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}