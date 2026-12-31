import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  Button,
  Spinner,
} from "@heroui/react";
import {
  Blend,
  Flame,
  Plus,
  RefreshCw,
  Pencil,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  Users,
} from "lucide-react";
import {
  ApiError,
  createTag,
  deleteTag,
  getRecommendPreferences,
  getTagEntries,
  listTags,
  mergeTags,
  updateRecommendPreferences,
  updateTag,
} from "@/api";
import type {
  EntryListResponse,
  RecommendationPreferences,
  Tag,
} from "@/types/api";
import { useFeeds } from "@/hooks/useFeeds";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import {
  SectionCard,
  SettingRow,
  SettingsSubTabsLayout,
} from "@/components/settings/settings-primitives";
import { showToast } from "@/stores/toast-store";
import { RecommendInsightsSettings } from "./RecommendInsightsSettings";

type Segment = "ranking" | "tags" | "insights";
type Level = "normal" | "less" | "more";
type TagPreference = "" | "focus" | "less" | "more" | "ignore";

const inputClass =
  "h-8 w-20 rounded-lg border border-border bg-background px-2 text-sm tabular-nums focus:border-primary focus:outline-none";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function levelOf(value: string | undefined): Level {
  if (value === "less" || value === "more") return value;
  return "normal";
}

export function RecommendTagsSettings() {
  const { t } = useTranslation();
  const [segment, setSegment] = useState<Segment>("ranking");
  return (
    <SettingsSubTabsLayout
      tabs={
        <SegmentedControl
          fullWidth
          value={segment}
          onValueChange={(value) => setSegment(value as Segment)}
          options={[
            { value: "ranking", label: t("recommend_settings.tab_ranking") },
            { value: "tags", label: t("recommend_settings.tab_tags") },
            { value: "insights", label: t("recommend_settings.tab_insights") },
          ]}
        />
      }
    >
      {segment === "ranking" ? (
        <RankingSection />
      ) : segment === "tags" ? (
        <TagsSection />
      ) : (
        <RecommendInsightsSettings />
      )}
    </SettingsSubTabsLayout>
  );
}

function RankingSection() {
  const { t } = useTranslation();
  const { data: feeds = [] } = useFeeds();
  const [prefs, setPrefs] = useState<RecommendationPreferences | null>(null);
  const [dailyDraft, setDailyDraft] = useState("5");
  const [stableDraft, setStableDraft] = useState("30");
  const savedPrefsRef = useRef<RecommendationPreferences | null>(null);
  const applyPrefs = (next: RecommendationPreferences) => {
    setPrefs(next);
    setDailyDraft(String(next.dailySourceCap));
    setStableDraft(String(next.sessionStableMinutes));
  };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [newTopic, setNewTopic] = useState("");
  const [newTopicLevel, setNewTopicLevel] = useState<Level>("more");
  const [newAuthor, setNewAuthor] = useState("");
  const [newAuthorLevel, setNewAuthorLevel] = useState<Level>("more");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const loaded = await getRecommendPreferences();
      savedPrefsRef.current = loaded;
      applyPrefs(loaded);
    } catch (error) {
      setLoadError(true);
      showToast(errorText(error, t("recommend_settings.load_failed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const topicEntries = useMemo(
    () => Object.entries(prefs?.topicLevels ?? {}),
    [prefs?.topicLevels],
  );
  const authorEntries = useMemo(
    () => Object.entries(prefs?.authorLevels ?? {}),
    [prefs?.authorLevels],
  );

  const patch = (next: Partial<RecommendationPreferences>) => {
    setPrefs((prev) => (prev ? { ...prev, ...next } : prev));
  };

  const setFeedLevel = (feedId: string, level: Level) => {
    if (!prefs) return;
    const next = { ...prefs.feedLevels };
    if (level === "normal") delete next[feedId];
    else next[feedId] = level;
    patch({ feedLevels: next });
  };

  const setTopicLevel = (topic: string, level: Level) => {
    if (!prefs) return;
    const next = { ...prefs.topicLevels };
    if (level === "normal") delete next[topic];
    else next[topic] = level;
    patch({ topicLevels: next });
  };

  const setAuthorLevel = (author: string, level: Level) => {
    if (!prefs) return;
    const next = { ...(prefs.authorLevels ?? {}) };
    if (level === "normal") delete next[author];
    else next[author] = level;
    patch({ authorLevels: next });
  };

  const addAuthor = () => {
    const key = newAuthor.trim().toLowerCase();
    if (!key || !prefs) return;
    if (!(key in (prefs.authorLevels ?? {})) && authorEntries.length >= 200) {
      showToast(t("recommend_settings.author_limit"));
      return;
    }
    patch({ authorLevels: { ...(prefs.authorLevels ?? {}), [key]: newAuthorLevel } });
    setNewAuthor("");
  };

  const addTopic = () => {
    const key = newTopic.trim();
    if (!key || !prefs) return;
    if (!(key in prefs.topicLevels) && topicEntries.length >= 8) {
      showToast(t("recommend_settings.topic_limit"));
      return;
    }
    patch({ topicLevels: { ...prefs.topicLevels, [key]: newTopicLevel } });
    setNewTopic("");
  };

  const clampNumber = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

  const save = async () => {
    if (!prefs) return;
    const normalized: RecommendationPreferences = {
      ...prefs,
      dailySourceCap: clampNumber(Number.parseInt(dailyDraft, 10), 1, 50),
      sessionStableMinutes: clampNumber(Number.parseInt(stableDraft, 10), 1, 240),
    };
    setDailyDraft(String(normalized.dailySourceCap));
    setStableDraft(String(normalized.sessionStableMinutes));
    setPrefs(normalized);
    setSaving(true);
    try {
      const saved = await updateRecommendPreferences(normalized);
      savedPrefsRef.current = saved;
      applyPrefs(saved);
      showToast(t("recommend_settings.saved"));
    } catch (error) {
      // 保存失败回滚到最近一次已落库的偏好，避免界面与服务端分叉（审查 P1-6）。
      if (savedPrefsRef.current) applyPrefs(savedPrefsRef.current);
      showToast(errorText(error, t("recommend_settings.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground">
        <Spinner size="sm" />
      </div>
    );
  }

  if (loadError || !prefs) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-sm text-muted-foreground">
        <span>{t("recommend_settings.load_failed")}</span>
        <Button size="sm" variant="ghost" onPress={() => void load()}>
          <RefreshCw className="size-3.5" />
          {t("actions.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SectionCard
        icon={<Sparkles className="size-4" />}
        title={t("recommend_settings.ranking_title")}
        description={t("recommend_settings.ranking_desc")}
        descriptionMode="inline"
      >
        <SettingRow
          label={t("recommend_settings.exploration")}
          hint={t("recommend_settings.exploration_desc")}
        >
          <Switch
            checked={prefs.explorationEnabled}
            onCheckedChange={(checked) => patch({ explorationEnabled: checked })}
            aria-label={t("recommend_settings.exploration")}
          />
        </SettingRow>
        <SettingRow
          label={t("recommend_settings.new_source")}
          hint={t("recommend_settings.new_source_desc")}
        >
          <Switch
            checked={prefs.newSourceEnabled}
            onCheckedChange={(checked) => patch({ newSourceEnabled: checked })}
            aria-label={t("recommend_settings.new_source")}
          />
        </SettingRow>
        <SettingRow
          label={t("recommend_settings.revisit")}
          hint={t("recommend_settings.revisit_desc")}
        >
          <Switch
            checked={prefs.revisitEnabled}
            onCheckedChange={(checked) => patch({ revisitEnabled: checked })}
            aria-label={t("recommend_settings.revisit")}
          />
        </SettingRow>
        <SettingRow
          label={t("recommend_settings.daily_cap")}
          hint={t("recommend_settings.daily_cap_desc")}
        >
          <input
            type="number"
            min={1}
            max={50}
            aria-label={t("recommend_settings.daily_cap")}
            className={inputClass}
            value={dailyDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setDailyDraft(raw);
              const parsed = Number.parseInt(raw, 10);
              if (raw.trim() !== "" && Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
                patch({ dailySourceCap: parsed });
              }
            }}
            onBlur={() => {
              const next = clampNumber(Number.parseInt(dailyDraft, 10), 1, 50);
              setDailyDraft(String(next));
              patch({ dailySourceCap: next });
            }}
          />
        </SettingRow>
        <SettingRow
          label={t("recommend_settings.session_stable")}
          hint={t("recommend_settings.session_stable_desc")}
        >
          <input
            type="number"
            min={1}
            max={240}
            aria-label={t("recommend_settings.session_stable")}
            className={inputClass}
            value={stableDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setStableDraft(raw);
              const parsed = Number.parseInt(raw, 10);
              if (raw.trim() !== "" && Number.isFinite(parsed) && parsed >= 1 && parsed <= 240) {
                patch({ sessionStableMinutes: parsed });
              }
            }}
            onBlur={() => {
              const next = clampNumber(Number.parseInt(stableDraft, 10), 1, 240);
              setStableDraft(String(next));
              patch({ sessionStableMinutes: next });
            }}
          />
        </SettingRow>
      </SectionCard>

      <SectionCard
        icon={<Flame className="size-4" />}
        title={t("recommend_settings.topic_levels")}
        description={t("recommend_settings.topic_levels_desc")}
        descriptionMode="inline"
      >
        {topicEntries.length === 0 ? (
          <p className="px-1 py-3 text-xs text-muted-foreground">
            {t("recommend_settings.topic_empty")}
          </p>
        ) : (
          topicEntries.map(([topic, level]) => (
            <SettingRow key={topic} label={topic}>
              <div className="flex items-center gap-1.5">
                <SegmentedControl
                  value={levelOf(level)}
                  onValueChange={(value) => setTopicLevel(topic, value)}
                  options={[
                    { value: "less", label: t("recommend_settings.level_less") },
                    { value: "normal", label: t("recommend_settings.level_normal") },
                    { value: "more", label: t("recommend_settings.level_more") },
                  ]}
                />
                <button
                  type="button"
                  aria-label={t("recommend_settings.remove_topic", { topic })}
                  onClick={() => setTopicLevel(topic, "normal")}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-default-100 hover:text-foreground"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </SettingRow>
          ))
        )}
        <div className="flex flex-wrap items-center gap-2 px-1 py-3">
          <input
            type="text"
            value={newTopic}
            maxLength={40}
            placeholder={t("recommend_settings.topic_placeholder")}
            onChange={(event) => setNewTopic(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") addTopic();
            }}
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none"
          />
          <SegmentedControl
            value={newTopicLevel}
            onValueChange={setNewTopicLevel}
            options={[
              { value: "less", label: t("recommend_settings.level_less") },
              { value: "more", label: t("recommend_settings.level_more") },
            ]}
          />
          <Button size="sm" variant="ghost" onPress={addTopic} isDisabled={!newTopic.trim()}>
            <Plus className="size-3.5" />
            {t("recommend_settings.add_topic")}
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        icon={<Users className="size-4" />}
        title={t("recommend_settings.author_levels")}
        description={t("recommend_settings.author_levels_desc")}
        descriptionMode="inline"
      >
        {authorEntries.length === 0 ? (
          <p className="px-1 py-3 text-xs text-muted-foreground">
            {t("recommend_settings.author_empty")}
          </p>
        ) : (
          authorEntries.map(([author, level]) => (
            <SettingRow key={author} label={author}>
              <div className="flex items-center gap-1.5">
                <SegmentedControl
                  value={levelOf(level)}
                  onValueChange={(value) => setAuthorLevel(author, value)}
                  options={[
                    { value: "less", label: t("recommend_settings.level_less") },
                    { value: "normal", label: t("recommend_settings.level_normal") },
                    { value: "more", label: t("recommend_settings.level_more") },
                  ]}
                />
                <button
                  type="button"
                  aria-label={t("recommend_settings.remove_author", { author })}
                  onClick={() => setAuthorLevel(author, "normal")}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-default-100 hover:text-foreground"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </SettingRow>
          ))
        )}
        <div className="flex flex-wrap items-center gap-2 px-1 py-3">
          <input
            type="text"
            value={newAuthor}
            maxLength={80}
            placeholder={t("recommend_settings.author_placeholder")}
            onChange={(event) => setNewAuthor(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") addAuthor();
            }}
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none"
          />
          <SegmentedControl
            value={newAuthorLevel}
            onValueChange={setNewAuthorLevel}
            options={[
              { value: "less", label: t("recommend_settings.level_less") },
              { value: "more", label: t("recommend_settings.level_more") },
            ]}
          />
          <Button size="sm" variant="ghost" onPress={addAuthor} isDisabled={!newAuthor.trim()}>
            <Plus className="size-3.5" />
            {t("recommend_settings.add_author")}
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        icon={<TagIcon className="size-4" />}
        title={t("recommend_settings.feed_levels")}
        description={t("recommend_settings.feed_levels_desc")}
        descriptionMode="inline"
      >
        {feeds.length === 0 ? (
          <p className="px-1 py-3 text-xs text-muted-foreground">
            {t("recommend_settings.feed_empty")}
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            {feeds.map((feed) => (
              <SettingRow key={feed.id} label={feed.title}>
                <SegmentedControl
                  value={levelOf(prefs.feedLevels[String(feed.id)])}
                  onValueChange={(value) => setFeedLevel(String(feed.id), value)}
                  options={[
                    { value: "less", label: t("recommend_settings.level_less") },
                    { value: "normal", label: t("recommend_settings.level_normal") },
                    { value: "more", label: t("recommend_settings.level_more") },
                  ]}
                />
              </SettingRow>
            ))}
          </div>
        )}
      </SectionCard>

      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-xs text-muted-foreground">
          {t("recommend_settings.weights_hint")}
        </p>
        <Button size="sm" variant="primary" onPress={() => void save()} isDisabled={saving}>
          {saving ? <Spinner size="sm" /> : null}
          {saving ? t("recommend_settings.saving") : t("actions.save")}
        </Button>
      </div>
    </div>
  );
}

function TagsSection() {
  const { t } = useTranslation();
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [tagsLoadError, setTagsLoadError] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState("topic");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [entries, setEntries] = useState<Record<string, EntryListResponse>>({});
  const [entryBusyId, setEntryBusyId] = useState<string | null>(null);
  const [editingDescId, setEditingDescId] = useState<string | null>(null);
  const [descDraft, setDescDraft] = useState("");

  const refresh = useCallback(async () => {
    setTagsLoadError(false);
    try {
      const response = await listTags(true);
      setTags(response.tags ?? []);
    } catch (error) {
      setTagsLoadError(true);
      showToast(errorText(error, t("recommend_settings.tags_load_failed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return tags.filter((tag) => {
      if (onlyActive && tag.status !== "active") return false;
      if (!keyword) return true;
      return (
        tag.name.toLowerCase().includes(keyword) ||
        tag.slug.toLowerCase().includes(keyword) ||
        tag.aliases.some((alias) => alias.toLowerCase().includes(keyword))
      );
    });
  }, [onlyActive, query, tags]);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      await createTag({ name: trimmed, type, description: description.trim() });
      setName("");
      setDescription("");
      showToast(t("recommend_settings.tag_created"));
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_create_failed")));
    } finally {
      setCreating(false);
    }
  };

  const handlePreference = async (tag: Tag, preference: TagPreference) => {
    setBusyId(tag.id);
    try {
      await updateTag(tag.id, { preference });
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_update_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const saveDescription = async (tag: Tag) => {
    setBusyId(tag.id);
    try {
      await updateTag(tag.id, { description: descDraft.trim() });
      setEditingDescId(null);
      showToast(t("recommend_settings.tag_description_saved"));
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_update_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const handleMerge = async (tag: Tag) => {
    const target = mergeTarget[tag.id];
    if (!target) return;
    setBusyId(tag.id);
    try {
      await mergeTags(tag.id, target);
      showToast(t("recommend_settings.tag_merged"));
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_merge_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (tag: Tag) => {
    setBusyId(tag.id);
    try {
      await deleteTag(tag.id);
      setDeleteTarget(null);
      showToast(t("recommend_settings.tag_deleted"));
      await refresh();
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_delete_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const toggleEntries = async (tag: Tag) => {
    if (expandedId === tag.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(tag.id);
    if (entries[tag.id]) return;
    setEntryBusyId(tag.id);
    try {
      const response = await getTagEntries(tag.id, { limit: 8, offset: 0 });
      setEntries((prev) => ({ ...prev, [tag.id]: response }));
    } catch (error) {
      showToast(errorText(error, t("recommend_settings.tag_entries_failed")));
    } finally {
      setEntryBusyId(null);
    }
  };

  const activeTags = tags.filter((tag) => tag.status === "active");

  return (
    <div className="space-y-4">
      <SectionCard
        icon={<Plus className="size-4" />}
        title={t("recommend_settings.tags_title")}
        description={t("recommend_settings.tags_desc")}
        descriptionMode="inline"
      >
        <div className="grid gap-2 px-1 py-3 sm:grid-cols-[minmax(0,1fr)_110px]">
          <input
            type="text"
            value={name}
            maxLength={40}
            placeholder={t("recommend_settings.tag_name_placeholder")}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void handleCreate();
            }}
            className="h-8 min-w-0 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none"
          />
          <select
            value={type}
            onChange={(event) => setType(event.target.value)}
            aria-label={t("recommend_settings.tag_type")}
            className="h-8 rounded-lg border border-border bg-background px-2 text-sm focus:border-primary focus:outline-none"
          >
            <option value="topic">{t("recommend_settings.tag_type_topic")}</option>
            <option value="entity">{t("recommend_settings.tag_type_entity")}</option>
            <option value="format">{t("recommend_settings.tag_type_format")}</option>
          </select>
          <input
            type="text"
            value={description}
            maxLength={160}
            placeholder={t("recommend_settings.tag_description_placeholder")}
            onChange={(event) => setDescription(event.target.value)}
            className="h-8 min-w-0 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none sm:col-span-2"
          />
          <div className="flex justify-end sm:col-span-2">
            <Button
              size="sm"
              variant="primary"
              onPress={() => void handleCreate()}
              isDisabled={creating || !name.trim()}
            >
              {creating ? <Spinner size="sm" /> : <Plus className="size-3.5" />}
              {t("recommend_settings.tag_create")}
            </Button>
          </div>
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-center gap-2 px-1">
        <input
          type="search"
          value={query}
          placeholder={t("recommend_settings.tag_search")}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-sm focus:border-primary focus:outline-none"
        />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyActive}
            onChange={(event) => setOnlyActive(event.target.checked)}
            className="accent-primary"
          />
          {t("recommend_settings.tag_only_active")}
        </label>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Spinner size="sm" />
        </div>
      ) : tagsLoadError ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border/60 px-4 py-8 text-center text-sm text-muted-foreground">
          <span>{t("recommend_settings.tags_load_failed")}</span>
          <Button size="sm" variant="ghost" onPress={() => void refresh()}>
            <RefreshCw className="size-3.5" />
            {t("actions.retry")}
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/60 px-4 py-8 text-center text-sm text-muted-foreground">
          {tags.length === 0
            ? t("recommend_settings.tags_empty")
            : t("recommend_settings.tags_no_match")}
        </div>
      ) : (
        <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/60 bg-card/30 shadow-nf-sm">
          {filtered.map((tag) => {
            const isCandidate = tag.status === "candidate";
            const isExpanded = expandedId === tag.id;
            const entryResponse = entries[tag.id];
            return (
              <div key={tag.id} className="px-3 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">
                        {tag.name}
                      </span>
                      <span
                        className={
                          isCandidate
                            ? "rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning-foreground"
                            : "rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success"
                        }
                      >
                        {isCandidate
                          ? t("recommend_settings.tag_candidate")
                          : t("recommend_settings.tag_active")}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {t(`recommend_settings.tag_type_${tag.type}`, {
                          defaultValue: tag.type,
                        })}
                        {" · "}
                        {t("recommend_settings.tag_ref_count", {
                          count: tag.refCount,
                        })}
                      </span>
                    </div>
                    {editingDescId === tag.id ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={descDraft}
                          maxLength={240}
                          placeholder={t("recommend_settings.tag_description_placeholder")}
                          onChange={(event) => setDescDraft(event.target.value)}
                          className="h-7 min-w-[12rem] flex-1 rounded-md border border-border bg-background px-2 text-xs focus:border-primary focus:outline-none"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          isDisabled={busyId === tag.id}
                          onPress={() => void saveDescription(tag)}
                        >
                          {t("actions.save")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => setEditingDescId(null)}
                        >
                          {t("actions.cancel")}
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {tag.description ? (
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {tag.description}
                          </p>
                        ) : null}
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
                          onClick={() => {
                            setDescDraft(tag.description ?? "");
                            setEditingDescId(tag.id);
                          }}
                        >
                          <Pencil className="size-3" />
                          {t("recommend_settings.tag_edit_description")}
                        </button>
                      </div>
                    )}
                  </div>
                  <SegmentedControl
                    value={(tag.preference || "default") as string}
                    onValueChange={(value) =>
                      void handlePreference(tag, value === "default" ? "" : (value as TagPreference))
                    }
                    disabledValues={busyId === tag.id ? ["", "focus", "less", "more", "ignore"] : undefined}
                    options={[
                      { value: "default", label: t("recommend_settings.pref_default") },
                      { value: "focus", label: t("recommend_settings.pref_focus") },
                      { value: "more", label: t("recommend_settings.pref_more") },
                      { value: "less", label: t("recommend_settings.pref_less") },
                      { value: "ignore", label: t("recommend_settings.pref_ignore") },
                    ]}
                  />
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void toggleEntries(tag)}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
                  >
                    {entryBusyId === tag.id ? (
                      <Spinner size="sm" />
                    ) : null}
                    {isExpanded
                      ? t("recommend_settings.tag_hide_entries")
                      : t("recommend_settings.tag_show_entries")}
                  </button>
                  <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
                    <select
                      value={mergeTarget[tag.id] ?? ""}
                      onChange={(event) =>
                        setMergeTarget((prev) => ({
                          ...prev,
                          [tag.id]: event.target.value,
                        }))
                      }
                      aria-label={t("recommend_settings.tag_merge_target")}
                      className="h-7 max-w-[10rem] rounded-md border border-border bg-background px-1.5 text-xs focus:border-primary focus:outline-none"
                    >
                      <option value="">
                        {t("recommend_settings.tag_merge_placeholder")}
                      </option>
                      {activeTags
                        .filter(
                          (candidate) =>
                            candidate.id !== tag.id &&
                            candidate.mergedInto !== tag.id,
                        )
                        .map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </option>
                        ))}
                    </select>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={!mergeTarget[tag.id] || busyId === tag.id}
                      onPress={() => void handleMerge(tag)}
                    >
                      <Blend className="size-3.5" />
                      {t("recommend_settings.tag_merge")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={busyId === tag.id}
                      onPress={() => setDeleteTarget(tag)}
                    >
                      <Trash2 className="size-3.5" />
                      {t("actions.delete")}
                    </Button>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="mt-2 rounded-xl border border-border/50 bg-background/60 px-3 py-2">
                    {entryBusyId === tag.id ? (
                      <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                        <Spinner size="sm" />
                        {t("recommend_settings.loading")}
                      </div>
                    ) : !entryResponse || entryResponse.entries.length === 0 ? (
                      <p className="py-1 text-xs text-muted-foreground">
                        {t("recommend_settings.tag_no_entries")}
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {entryResponse.entries.map((entry) => (
                          <li
                            key={entry.id}
                            className="truncate text-xs text-foreground/85"
                            title={entry.title}
                          >
                            {entry.title}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <AlertDialog>
        <Button className="hidden" aria-hidden />
        <AlertDialog.Backdrop
          isOpen={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open && !deleteTarget) return;
            if (!open) setDeleteTarget(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="max-w-md">
              <AlertDialog.Header>
                <AlertDialog.Heading>
                  {t("recommend_settings.tag_delete_title")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {t("recommend_settings.tag_delete_confirm", {
                    name: deleteTarget?.name ?? "",
                  })}
                </p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={Boolean(deleteTarget && busyId === deleteTarget.id)}
                  onPress={() => setDeleteTarget(null)}
                >
                  {t("actions.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={Boolean(deleteTarget && busyId === deleteTarget.id)}
                  onPress={() => {
                    if (deleteTarget) void handleDelete(deleteTarget);
                  }}
                >
                  {t("actions.delete")}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </div>
  );
}
