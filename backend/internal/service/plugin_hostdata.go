package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/textutil"
)

// 通用宿主只读数据 API（插件 token 域）：
//
//	GET /api/plugins/:id/host/feeds    feeds:read
//	GET /api/plugins/:id/host/folders  feeds:read
//	GET /api/plugins/:id/host/filters  filters:read
//	GET /api/plugins/:id/host/entries  entries:read（Content 需 entries:full）
//
// 这里不写死任何具体插件：只按插件 id 校验「已启用 + 权限已授予」，再按通用查询返回数据。
// 语义与条目列表 / 旧只读分享保持同一口径：view 白名单 7 个内置内容视图（recommended 走推荐服务，
// 未装配明确 ErrPluginHostDataRecommendUnavailable→503）、folder 递归语义复用 EntryService.List、
// filter 仅允许 kind=view 的智能文件夹、feedIds 合并去重按发布时间/ID 倒序截断（缺失订阅跳过）。

const (
	pluginHostEntriesDefaultLimit = 50
	pluginHostEntriesMaxLimit     = 100
	pluginHostFeedsMaxCount       = 100
	pluginHostSummaryMaxRunes     = 300
)

// PluginHostDataDeps 宿主数据 API 依赖（都是现成服务/仓储的窄接口集合）。
// 未注入的部署调用 host 数据接口回 ErrPluginHostDataUnavailable，不静默返回空数据。
type PluginHostDataDeps struct {
	Entries   EntryService
	Folders   repository.FolderRepository
	Feeds     repository.FeedRepository
	Filters   repository.FilterRepository
	Recommend RecommendService
}

// WithPluginHostData 挂上宿主只读数据 API 的依赖。
func WithPluginHostData(deps PluginHostDataDeps) PluginServiceOption {
	return func(s *pluginService) {
		s.hostData = &deps
	}
}

// hostPermission 校验插件存在、已启用、且 perm 已授权（entries:read 内含于 entries:full）。
func (s *pluginService) hostPermission(ctx context.Context, pluginID, perm string) (plugin.Meta, map[string]bool, error) {
	meta, ok := s.registry.Meta(pluginID)
	if !ok {
		return plugin.Meta{}, nil, ErrPluginNotFound
	}
	if !s.registry.Enabled(pluginID) {
		return plugin.Meta{}, nil, ErrPluginDisabled
	}
	effective := s.effectivePermissions(ctx, meta)
	if !permissionAllowed(effective, perm) {
		return plugin.Meta{}, effective, fmt.Errorf("%w: %s", ErrPluginCapabilityNotGranted, perm)
	}
	return meta, effective, nil
}

func (s *pluginService) hostDataDeps() (*PluginHostDataDeps, error) {
	if s.hostData == nil || s.hostData.Feeds == nil || s.hostData.Folders == nil || s.hostData.Filters == nil || s.hostData.Entries == nil {
		return nil, ErrPluginHostDataUnavailable
	}
	return s.hostData, nil
}

// PluginHostFeeds 列出订阅展示字段（不含代理 / MCP / 同步字段 / 凭证配置等内部列）。
func (s *pluginService) PluginHostFeeds(ctx context.Context, pluginID string) ([]plugin.HostFeed, error) {
	if _, _, err := s.hostPermission(ctx, pluginID, permFeedsRead); err != nil {
		return nil, err
	}
	deps, err := s.hostDataDeps()
	if err != nil {
		return nil, err
	}
	feeds, err := deps.Feeds.List(ctx, nil)
	if err != nil {
		return nil, err
	}
	out := make([]plugin.HostFeed, 0, len(feeds))
	for _, feed := range feeds {
		item := plugin.HostFeed{
			ID:         strconv.FormatInt(feed.ID, 10),
			Title:      feed.Title,
			URL:        feed.URL,
			Type:       feed.Type,
			SourceType: feed.SourceType,
		}
		if feed.SiteURL != nil {
			item.SiteURL = *feed.SiteURL
		}
		if feed.FolderID != nil {
			item.FolderID = strconv.FormatInt(*feed.FolderID, 10)
		}
		out = append(out, item)
	}
	return out, nil
}

// PluginHostFolders 列出文件夹（feeds:read）。
func (s *pluginService) PluginHostFolders(ctx context.Context, pluginID string) ([]plugin.HostFolder, error) {
	if _, _, err := s.hostPermission(ctx, pluginID, permFeedsRead); err != nil {
		return nil, err
	}
	deps, err := s.hostDataDeps()
	if err != nil {
		return nil, err
	}
	folders, err := deps.Folders.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]plugin.HostFolder, 0, len(folders))
	for _, folder := range folders {
		item := plugin.HostFolder{ID: strconv.FormatInt(folder.ID, 10), Name: folder.Name}
		if folder.ParentID != nil {
			item.ParentID = strconv.FormatInt(*folder.ParentID, 10)
		}
		out = append(out, item)
	}
	return out, nil
}

// PluginHostFilters 列出过滤规则 / 智能文件夹（filters:read）。
func (s *pluginService) PluginHostFilters(ctx context.Context, pluginID string) ([]plugin.HostFilter, error) {
	if _, _, err := s.hostPermission(ctx, pluginID, permFiltersRead); err != nil {
		return nil, err
	}
	deps, err := s.hostDataDeps()
	if err != nil {
		return nil, err
	}
	filters, err := deps.Filters.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]plugin.HostFilter, 0, len(filters))
	for _, filter := range filters {
		out = append(out, plugin.HostFilter{
			ID:      strconv.FormatInt(filter.ID, 10),
			Name:    filter.Name,
			Kind:    filter.Kind,
			Enabled: filter.Enabled,
		})
	}
	return out, nil
}

// PluginHostEntries 按目标查询条目（entries:read，Content 需 entries:full）。
func (s *pluginService) PluginHostEntries(ctx context.Context, pluginID string, q plugin.HostEntriesQuery) ([]plugin.HostEntry, error) {
	_, effective, err := s.hostPermission(ctx, pluginID, permEntriesRead)
	if err != nil {
		return nil, err
	}
	hasFull := permissionAllowed(effective, permEntriesFull)
	deps, err := s.hostDataDeps()
	if err != nil {
		return nil, err
	}

	limit := q.Limit
	if limit <= 0 {
		limit = pluginHostEntriesDefaultLimit
	}
	if limit > pluginHostEntriesMaxLimit {
		limit = pluginHostEntriesMaxLimit
	}
	base, err := hostEntryQueryParams(q)
	if err != nil {
		return nil, err
	}
	base.Limit = limit

	view := strings.TrimSpace(q.View)
	folderRaw := strings.TrimSpace(q.FolderID)
	filterRaw := strings.TrimSpace(q.FilterID)
	feedIDsRaw := make([]string, 0, len(q.FeedIDs))
	for _, id := range q.FeedIDs {
		if id = strings.TrimSpace(id); id != "" {
			feedIDsRaw = append(feedIDsRaw, id)
		}
	}
	targetCount := 0
	if view != "" {
		targetCount++
	}
	if folderRaw != "" {
		targetCount++
	}
	if filterRaw != "" {
		targetCount++
	}
	if len(feedIDsRaw) > 0 {
		targetCount++
	}
	if targetCount != 1 {
		return nil, fmt.Errorf("%w: view / folderId / filterId / feedIds 必须且只能指定一个", ErrInvalid)
	}

	keyword := strings.TrimSpace(q.Keyword)
	var entries []model.Entry
	switch {
	case keyword != "":
		// 关键词检索走 SearchEntries；folder / filter / 多订阅 / recommended 范围暂不支持。
		if folderRaw != "" || filterRaw != "" || len(feedIDsRaw) > 1 || view == "recommended" {
			return nil, fmt.Errorf("%w: 关键词检索暂不支持该范围", ErrInvalid)
		}
		search := EntrySearchParams{
			Keyword:     keyword,
			Limit:       limit,
			Offset:      base.Offset,
			UnreadOnly:  base.UnreadOnly,
			StarredOnly: base.StarredOnly,
		}
		if len(feedIDsRaw) == 1 {
			fid, err := parseHostPositiveID(feedIDsRaw[0], "feedIds")
			if err != nil {
				return nil, err
			}
			search.FeedID = &fid
		}
		res, err := deps.Entries.SearchEntries(ctx, search)
		if err != nil {
			return nil, err
		}
		for _, hit := range res.Hits {
			entries = append(entries, hit.Entry)
		}
	case view != "":
		if !plugin.IsHostViewKey(view) {
			return nil, fmt.Errorf("%w: 未知内容视图 %q", ErrInvalid, view)
		}
		if view == "recommended" {
			if deps.Recommend == nil {
				return nil, ErrPluginHostDataRecommendUnavailable
			}
			result, err := deps.Recommend.ListRecommended(ctx, limit, base.Offset, RecommendQuery{})
			if err != nil {
				return nil, err
			}
			if result != nil {
				entries = result.Entries
			}
		} else {
			contentType := view
			params := base
			params.ContentType = &contentType
			entries, err = deps.Entries.List(ctx, params)
			if err != nil {
				return nil, err
			}
		}
	case folderRaw != "":
		folderID, err := parseHostPositiveID(folderRaw, "folderId")
		if err != nil {
			return nil, err
		}
		if _, err := deps.Folders.GetByID(ctx, folderID); err != nil {
			return nil, mapHostLookupError(err)
		}
		params := base
		params.FolderID = &folderID
		entries, err = deps.Entries.List(ctx, params)
		if err != nil {
			return nil, err
		}
	case filterRaw != "":
		filterID, err := parseHostPositiveID(filterRaw, "filterId")
		if err != nil {
			return nil, err
		}
		filter, err := deps.Filters.GetByID(ctx, filterID)
		if err != nil {
			return nil, mapHostLookupError(err)
		}
		if filter.Kind != model.FilterKindView {
			return nil, ErrNotFound
		}
		params := base
		viewID := filterID
		params.ViewID = &viewID
		entries, err = deps.Entries.List(ctx, params)
		if err != nil {
			return nil, err
		}
	case len(feedIDsRaw) > 0:
		feedIDs, err := normalizeHostFeedIDs(feedIDsRaw)
		if err != nil {
			return nil, err
		}
		entries, err = listHostFeedEntries(ctx, deps, feedIDs, base)
		if err != nil {
			return nil, err
		}
	}

	return s.hostEntriesOut(ctx, deps, entries, hasFull)
}

// hostEntryQueryParams 把插件查询的组合筛选维度映射到 EntryListParams；时间用 RFC3339 解析。
func hostEntryQueryParams(q plugin.HostEntriesQuery) (EntryListParams, error) {
	params := EntryListParams{Offset: q.Offset}
	if q.UnreadOnly != nil {
		if *q.UnreadOnly {
			params.UnreadOnly = true
		} else {
			params.ReadOnly = true
		}
	}
	params.StarredOnly = q.StarredOnly
	if v := strings.TrimSpace(q.Before); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			return EntryListParams{}, fmt.Errorf("%w: before 时间非法", ErrInvalid)
		}
		params.PublishedBefore = &t
	}
	if v := strings.TrimSpace(q.After); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			return EntryListParams{}, fmt.Errorf("%w: after 时间非法", ErrInvalid)
		}
		params.PublishedAfter = &t
	}
	return params, nil
}

func (s *pluginService) hostEntriesOut(ctx context.Context, deps *PluginHostDataDeps, entries []model.Entry, hasFull bool) ([]plugin.HostEntry, error) {
	feedIDSet := make(map[int64]struct{})
	for _, entry := range entries {
		if entry.FeedID > 0 {
			feedIDSet[entry.FeedID] = struct{}{}
		}
	}
	titles := make(map[int64]string, len(feedIDSet))
	if len(feedIDSet) > 0 {
		ids := make([]int64, 0, len(feedIDSet))
		for id := range feedIDSet {
			ids = append(ids, id)
		}
		// 取订阅标题即可；个别订阅删除不应让整个列表失败。
		if feeds, err := deps.Feeds.GetByIDs(ctx, ids); err == nil {
			for _, feed := range feeds {
				titles[feed.ID] = feed.Title
			}
		}
	}
	out := make([]plugin.HostEntry, 0, len(entries))
	for _, entry := range entries {
		item := plugin.HostEntry{
			ID:        strconv.FormatInt(entry.ID, 10),
			FeedID:    strconv.FormatInt(entry.FeedID, 10),
			FeedTitle: titles[entry.FeedID],
			Title:     derefString(entry.Title),
			URL:       derefString(entry.URL),
			Author:    derefString(entry.Author),
			Summary:   plainHostSummary(entry.ReadableContent, entry.Content),
		}
		if entry.PublishedAt != nil {
			item.PublishedAt = entry.PublishedAt.UTC().Format(time.RFC3339)
		}
		if hasFull {
			item.Content = hostEntryContent(entry.ReadableContent, entry.Content)
		}
		out = append(out, item)
	}
	return out, nil
}

func parseHostPositiveID(raw, field string) (int64, error) {
	id, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || id <= 0 {
		return 0, fmt.Errorf("%w: %s 非法", ErrInvalid, field)
	}
	return id, nil
}

func normalizeHostFeedIDs(raw []string) ([]int64, error) {
	seen := make(map[int64]struct{}, len(raw))
	out := make([]int64, 0, len(raw))
	for _, item := range raw {
		id, err := parseHostPositiveID(item, "feedIds")
		if err != nil {
			return nil, err
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: feedIds 不能为空", ErrInvalid)
	}
	if len(out) > pluginHostFeedsMaxCount {
		return nil, fmt.Errorf("%w: feedIds 超过 %d 个订阅", ErrInvalid, pluginHostFeedsMaxCount)
	}
	return out, nil
}

// listHostFeedEntries 与旧只读分享 / 列表同口径：逐订阅取→按条目 ID 去重→发布时间倒序（同刻 ID 倒序，nil 最后）→截断。
func listHostFeedEntries(ctx context.Context, deps *PluginHostDataDeps, feedIDs []int64, base EntryListParams) ([]model.Entry, error) {
	seen := make(map[int64]struct{})
	merged := make([]model.Entry, 0)
	for _, id := range feedIDs {
		params := base
		params.FeedID = &id
		list, err := deps.Entries.List(ctx, params)
		if errors.Is(err, ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range list {
			if _, ok := seen[entry.ID]; ok {
				continue
			}
			seen[entry.ID] = struct{}{}
			merged = append(merged, entry)
		}
	}
	sort.SliceStable(merged, func(i, j int) bool {
		pi, pj := merged[i].PublishedAt, merged[j].PublishedAt
		switch {
		case pi == nil && pj == nil:
			return merged[i].ID > merged[j].ID
		case pi == nil:
			return false
		case pj == nil:
			return true
		case !pi.Equal(*pj):
			return pi.After(*pj)
		default:
			return merged[i].ID > merged[j].ID
		}
	})
	if base.Limit > 0 && len(merged) > base.Limit {
		merged = merged[:base.Limit]
	}
	return merged, nil
}

func mapHostLookupError(err error) error {
	if errors.Is(err, repository.ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func hostEntryContent(readable, content *string) string {
	if readable != nil && strings.TrimSpace(*readable) != "" {
		return *readable
	}
	return derefString(content)
}

func plainHostSummary(readable, content *string) string {
	src := ""
	if readable != nil && strings.TrimSpace(*readable) != "" {
		src = *readable
	} else if content != nil {
		src = *content
	}
	plain := textutil.PlainText(src)
	runes := []rune(plain)
	if len(runes) > pluginHostSummaryMaxRunes {
		plain = string(runes[:pluginHostSummaryMaxRunes]) + "…"
	}
	return plain
}
