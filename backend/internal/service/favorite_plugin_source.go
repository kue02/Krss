package service

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
)

// 收藏链路里对「插件来源」的分流（与内置 cookie 来源同一份仓储）。
//
// 桥接未装配（pluginExtBridge() == nil）时本文件全部落空：行为与既有版本零变化。
// 插件来源在仓储 source 列值 = `<pluginId>.<sourceId>`（见 plugin_favorite_source.go）。

// pluginExtFavoriteSources 桥接当前可用的插件收藏来源（未装配返回空）。
func (s *favoriteService) pluginExtFavoriteSources(ctx context.Context) []plugin.FavoriteSourceEntry {
	bridge := pluginExtBridge()
	if bridge == nil {
		return nil
	}
	return bridge.FavoriteSources(ctx)
}

// pluginExtEntry 按仓储 source 列值取插件来源条目（未装配 / 未注册返回 ok=false）。
func pluginExtEntry(ctx context.Context, sourceKey string) (plugin.FavoriteSourceEntry, bool) {
	bridge := pluginExtBridge()
	if bridge == nil {
		return plugin.FavoriteSourceEntry{}, false
	}
	for _, entry := range bridge.FavoriteSources(ctx) {
		if pluginFavoriteSourceKey(entry.PluginID, entry.Desc.ID) == sourceKey {
			return entry, true
		}
	}
	return plugin.FavoriteSourceEntry{}, false
}

// pluginExtStatus 追加插件来源的状态行（未装配 / 无插件来源时为空）。
// 账号集合 = 凭证库账号（desc.CredentialSite）+ 已存公开账号；状态来自同步落盘的收藏状态。
func (s *favoriteService) pluginExtStatus(ctx context.Context, counts map[string]int64, accountCounts map[string]int64) []FavoriteSourceStatus {
	bridge := pluginExtBridge()
	if bridge == nil {
		return nil
	}
	entries := bridge.FavoriteSources(ctx)
	out := make([]FavoriteSourceStatus, 0, len(entries))
	for _, entry := range entries {
		sourceKey := pluginFavoriteSourceKey(entry.PluginID, entry.Desc.ID)
		state := s.getSyncState(ctx, sourceKey)
		accounts := s.pluginExtAccounts(ctx, entry)
		configured := len(accounts) > 0
		out = append(out, FavoriteSourceStatus{
			Source:         sourceKey,
			PluginID:       entry.PluginID,
			SourceID:       entry.Desc.ID,
			Name:           entry.Desc.Label,
			Configured:     configured,
			Count:          counts[sourceKey],
			LastSyncAt:     state.LastSyncAt,
			LastError:      state.LastError,
			SupportsPublic: entry.Desc.SupportsPublicAccounts,
			CookieHint:     entry.Desc.CookieHint,
			Accounts:       accounts,
		})
	}
	return out
}

// pluginExtAccounts 组装一个插件来源下的账号视图（凭证库账号 + 公开账号）。
func (s *favoriteService) pluginExtAccounts(ctx context.Context, entry plugin.FavoriteSourceEntry) []FavoriteAccountInfo {
	sourceKey := pluginFavoriteSourceKey(entry.PluginID, entry.Desc.ID)
	accounts := make([]FavoriteAccountInfo, 0)
	if site := entry.Desc.CredentialSite; site != "" {
		for _, account := range s.creds.ListAccounts(ctx, site) {
			if account.ID == "" {
				continue
			}
			accounts = append(accounts, FavoriteAccountInfo{
				ID:      account.ID,
				Name:    account.Name,
				Avatar:  account.Avatar,
				Kind:    "cookie",
				Primary: account.Primary,
			})
		}
	}
	publicAccounts, _ := s.loadPublicAccounts(ctx)
	for _, account := range publicAccounts {
		if account.Source != sourceKey || account.ID == "" {
			continue
		}
		name := account.Name
		if name == "" {
			name = account.Label
		}
		if name == "" {
			name = account.Input
		}
		accounts = append(accounts, FavoriteAccountInfo{
			ID:     account.ID,
			Name:   name,
			Avatar: account.Avatar,
			Kind:   "public",
		})
	}
	return accounts
}

// syncPluginSource 同步一个插件来源：按账号（凭证库 / 公开主页）分页拉全量 → 入库 → 清理本次未返回的旧条目。
// 支持范围分页（desc.SupportsScopes）的来源先列范围再逐范围翻页；否则平铺翻页。
// 结构化收藏错误（*plugin.FavoriteError）写入来源状态：风控 / 限流按 RetryAfterSeconds 落冷却截止。
func (s *favoriteService) syncPluginSource(ctx context.Context, sourceKey string) FavoriteSyncResult {
	result := FavoriteSyncResult{Source: sourceKey}
	bridge := pluginExtBridge()
	if bridge == nil {
		result.Error = "插件收藏扩展未装配"
		return result
	}
	entry, ok := pluginExtEntry(ctx, sourceKey)
	if !ok {
		result.Error = "插件收藏来源未注册"
		return result
	}
	mu := s.sourceSyncMutex(sourceKey)
	mu.Lock()
	defer mu.Unlock()

	state := s.getSyncState(ctx, sourceKey)
	if state.CooldownUntil != nil && state.CooldownUntil.After(s.now()) {
		result.Error = state.LastError
		return result
	}

	credAccounts := make([]FavoriteCookieAccount, 0)
	if site := entry.Desc.CredentialSite; site != "" {
		credAccounts = s.creds.ListAccounts(ctx, site)
	}
	publicAccounts, _ := s.loadPublicAccounts(ctx)
	publicForSource := make([]FavoritePublicAccount, 0, len(publicAccounts))
	for _, account := range publicAccounts {
		if account.Source == sourceKey {
			publicForSource = append(publicForSource, account)
		}
	}
	// 无账号来源（既未声明凭证站点、也没有公开主页）：单次隐式拉取，账号 ID 留空。
	implicit := len(credAccounts) == 0 && len(publicForSource) == 0

	keepIDs := make([]string, 0)
	added, updated := 0, 0
	var errs []string
	var firstErr *plugin.FavoriteError
	allSucceeded := true
	pullAccount := func(accountID string) {
		ids, nAdd, nUp, err := s.pullPluginAccount(ctx, bridge, sourceKey, entry.Desc, accountID, "")
		if err != nil {
			allSucceeded = false
			errs = append(errs, err.Error())
			if firstErr == nil {
				firstErr = classifyFavoritePullError(err)
			}
			return
		}
		keepIDs = append(keepIDs, ids...)
		added += nAdd
		updated += nUp
	}
	for _, account := range credAccounts {
		pullAccount(account.ID)
	}
	for _, account := range publicForSource {
		ids, nAdd, nUp, err := s.pullPluginPublicAccount(ctx, bridge, sourceKey, entry.Desc, account)
		if err != nil {
			allSucceeded = false
			errs = append(errs, err.Error())
			if firstErr == nil {
				firstErr = classifyFavoritePullError(err)
			}
			continue
		}
		keepIDs = append(keepIDs, ids...)
		added += nAdd
		updated += nUp
	}
	if implicit {
		pullAccount("")
	}

	// 本轮全部账号成功才清理平台侧已取消收藏的条目（截断 / 报错时不删，避免误清）。
	if allSucceeded {
		removed, err := s.repo.DeleteMissing(ctx, sourceKey, keepIDs)
		if err != nil {
			result.Error = err.Error()
			savePluginSyncError(ctx, s, sourceKey, result.Error, nil)
			return result
		}
		result.Removed = int(removed)
	} else {
		result.Error = joinPluginErrors(errs)
		savePluginSyncError(ctx, s, sourceKey, result.Error, firstErr)
		return result
	}

	result.Added, result.Updated, result.Total = added, updated, len(keepIDs)
	state.LastError = ""
	state.LastSyncAt = ptrTime(s.now())
	s.saveSyncState(ctx, sourceKey, state)
	return result
}

// pullPluginAccount 拉一个凭证库账号的收藏（范围分支 / 平铺分支），返回保留的条目 ID 与入库计数。
func (s *favoriteService) pullPluginAccount(ctx context.Context, bridge PluginExtensionBridge, sourceKey string, desc plugin.FavoriteSourceDescriptor, accountID, scopeMeta string) ([]string, int, int, error) {
	if desc.SupportsScopes {
		scopes, err := bridge.FavoriteScopes(ctx, sourceKey, accountID)
		if err != nil {
			return nil, 0, 0, err
		}
		keepIDs := make([]string, 0)
		added, updated := 0, 0
		for _, scope := range scopes.Scopes {
			ids, nAdd, nUp, err := s.pullPluginScopePage(ctx, bridge, sourceKey, accountID, scope.ScopeKey, scope.Meta)
			if err != nil {
				return keepIDs, added, updated, err
			}
			keepIDs = append(keepIDs, ids...)
			added += nAdd
			updated += nUp
		}
		return keepIDs, added, updated, nil
	}
	return s.pullPluginScopePage(ctx, bridge, sourceKey, accountID, "", scopeMeta)
}

// pullPluginScopePage 平铺翻页拉某账号 / 范围的收藏（游标循环直到 Done）。
func (s *favoriteService) pullPluginScopePage(ctx context.Context, bridge PluginExtensionBridge, sourceKey, accountID, scopeKey, meta string) ([]string, int, int, error) {
	keepIDs := make([]string, 0)
	added, updated := 0, 0
	cursor := ""
	for {
		var list plugin.FavoriteList
		var err error
		if scopeKey != "" {
			page, err := bridge.FavoriteScopePage(ctx, sourceKey, accountID, scopeKey, cursor, meta)
			if err != nil {
				return keepIDs, added, updated, err
			}
			list = plugin.FavoriteList{Items: page.Items, NextCursor: page.NextCursor, Done: !page.HasMore}
		} else {
			list, err = bridge.FavoritePullAccount(ctx, sourceKey, accountID, cursor)
			if err != nil {
				return keepIDs, added, updated, err
			}
		}
		items := make([]model.Favorite, 0, len(list.Items))
		for _, item := range list.Items {
			items = append(items, pluginFavoriteToModel(sourceKey, item))
			keepIDs = append(keepIDs, item.ID)
		}
		if len(items) > 0 {
			if err := s.repo.UpsertMany(ctx, items); err != nil {
				return keepIDs, added, updated, err
			}
			added += len(items)
		}
		if list.Done || list.NextCursor == "" {
			break
		}
		cursor = list.NextCursor
	}
	return keepIDs, added, updated, nil
}

// pullPluginPublicAccount 经公开主页 provider 拉取某公开账号条目。
func (s *favoriteService) pullPluginPublicAccount(ctx context.Context, bridge PluginExtensionBridge, sourceKey string, desc plugin.FavoriteSourceDescriptor, account FavoritePublicAccount) ([]string, int, int, error) {
	spec := plugin.FavoritePublicAccountSpec{
		ID: account.ID, Source: account.Source, Input: account.Input, Label: account.Label,
		Name: account.Name, Avatar: account.Avatar, UID: account.UID, Routes: account.Routes,
	}
	list, err := bridge.FetchPublicAccount(ctx, sourceKey, spec)
	if err != nil {
		return nil, 0, 0, err
	}
	keepIDs := make([]string, 0, len(list.Items))
	items := make([]model.Favorite, 0, len(list.Items))
	for _, item := range list.Items {
		items = append(items, pluginFavoriteToModel(sourceKey, item))
		keepIDs = append(keepIDs, item.ID)
	}
	if len(items) > 0 {
		if err := s.repo.UpsertMany(ctx, items); err != nil {
			return keepIDs, 0, 0, err
		}
	}
	return keepIDs, len(items), 0, nil
}

// syncPluginAccount 单账号刷新一个插件来源：只拉该账号（凭证库账号或公开主页），
// 不做跨账号清理（避免误删同来源其它账号的收藏）。
func (s *favoriteService) syncPluginAccount(ctx context.Context, sourceKey, accountID string) FavoriteSyncResult {
	result := FavoriteSyncResult{Source: sourceKey}
	bridge := pluginExtBridge()
	if bridge == nil {
		result.Error = "插件收藏扩展未装配"
		return result
	}
	entry, ok := pluginExtEntry(ctx, sourceKey)
	if !ok {
		result.Error = "插件收藏来源未注册"
		return result
	}
	mu := s.sourceSyncMutex(sourceKey)
	mu.Lock()
	defer mu.Unlock()

	if accountID == "" {
		result.Error = "账号不存在"
		return result
	}
	ids, added, updated, err := s.pullPluginAccount(ctx, bridge, sourceKey, entry.Desc, accountID, "")
	if err != nil {
		result.Error = err.Error()
		savePluginSyncError(ctx, s, sourceKey, result.Error, classifyFavoritePullError(err))
		return result
	}
	result.Added, result.Updated, result.Total = added, updated, len(ids)
	return result
}

// removePluginFavorite 经桥接取消插件来源收藏，成功后删本地记录。
func (s *favoriteService) removePluginFavorite(ctx context.Context, fav model.Favorite) error {
	bridge := pluginExtBridge()
	if bridge == nil {
		return ErrPluginFavoriteSourceUnavailable
	}
	ref := plugin.FavoriteRef{
		SourceID: fav.Source,
		ItemID:   fav.SourceItemID,
		URL:      fav.URL,
		Meta:     fav.SourceMeta,
	}
	if err := bridge.FavoriteRemove(ctx, fav.Source, ref); err != nil {
		return err
	}
	return s.repo.Delete(ctx, fav.ID)
}

// savePluginSyncError 把同步失败文案落盘到来源状态；风控 / 限流错误带冷却截止。
func savePluginSyncError(ctx context.Context, s *favoriteService, sourceKey, message string, ferr *plugin.FavoriteError) {
	state := s.getSyncState(ctx, sourceKey)
	state.LastError = message
	state.CooldownUntil = nil
	if ferr != nil && ferr.RetryAfterSeconds > 0 {
		until := s.now().Add(time.Duration(ferr.RetryAfterSeconds) * time.Second)
		state.CooldownUntil = &until
	}
	s.saveSyncState(ctx, sourceKey, state)
}

// classifyFavoriteError 从调用错误里还原结构化收藏错误（无结构化错误返回 nil）。
func classifyFavoritePullError(err error) *plugin.FavoriteError {
	var fe *plugin.FavoriteError
	if errors.As(err, &fe) {
		return fe
	}
	return nil
}

func joinPluginErrors(errs []string) string {
	out := ""
	for i, e := range errs {
		if i > 0 {
			out += "；"
		}
		out += e
	}
	return out
}

// pluginFavoriteToModel 把 SDK 收藏条目投影成仓储模型。
func pluginFavoriteToModel(sourceKey string, item plugin.FavoriteItem) model.Favorite {
	fav := model.Favorite{
		Source:       sourceKey,
		SourceItemID: item.ID,
		Title:        item.Title,
		URL:          item.URL,
		Author:       item.Author,
		AuthorURL:    item.AuthorURL,
		CoverURL:     item.ImageURL,
		Summary:      item.Summary,
		Content:      item.Content,
		Folder:       item.FeedTitle,
		SourceMeta:   item.Meta,
		Stats:        favoriteStatsJSON(item.Stats),
		Kind:         model.ClassifyFavoriteKind(sourceKey, item.URL, item.Title, item.Summary),
		KindSource:   model.FavoriteKindSourceAuto,
	}
	if item.PublishedAt != "" {
		if t, err := time.Parse(time.RFC3339, item.PublishedAt); err == nil {
			fav.PublishedAt = &t
		}
	}
	return fav
}

// favoriteStatsJSON 序列化插件返回的统计计数；nil / 空结构返回空串（仓储层保留旧值）。
func favoriteStatsJSON(stats *plugin.FavoriteStats) string {
	if stats == nil {
		return ""
	}
	raw, err := json.Marshal(stats)
	if err != nil {
		return ""
	}
	out := string(raw)
	if out == "{}" {
		return ""
	}
	return out
}

func ptrTime(t time.Time) *time.Time { return &t }
