package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"krss/backend/internal/model"
)

var (
	// ErrFavoriteCooldown 平台风控后的冷却期内不允许继续同步 / 拉下一页。
	ErrFavoriteCooldown = errors.New("收藏同步冷却中")
	// ErrFavoriteScopeNotFound 分页抓取范围不存在（可能已被清理或账号被删除）。
	ErrFavoriteScopeNotFound = errors.New("收藏夹范围不存在")
)

type favoriteScopeAccess interface {
	List(ctx context.Context) (FavoriteScopeList, error)
	FetchPage(ctx context.Context, scope model.FavoriteScope) (FavoriteScopePage, error)
}

type cookieScopeAccess struct {
	adapter favoriteProgressiveAdapter
	client  *http.Client
	cookie  string
}

func (c cookieScopeAccess) List(ctx context.Context) (FavoriteScopeList, error) {
	return c.adapter.ListFavoriteScopes(ctx, c.client, c.cookie)
}

func (c cookieScopeAccess) FetchPage(ctx context.Context, scope model.FavoriteScope) (FavoriteScopePage, error) {
	return c.adapter.FetchFavoriteScopePage(ctx, c.client, c.cookie, scope)
}

type progressiveRun struct {
	s           *favoriteService
	source      string
	now         time.Time
	existing    map[string]time.Time
	urlToID     map[string]string
	added       int
	updated     int
	fallbackSeq int
}

type progressiveAccountOutcome struct {
	Listed         bool
	Fetched        int
	Incomplete     bool
	Warnings       []string
	Removed        int
	FirstPageError error
}

func favoriteScopeKey(accountKey, kind, externalKey string) string {
	externalKey = strings.TrimSpace(externalKey)
	if externalKey == "" {
		externalKey = kind
	}
	return accountKey + "|" + kind + "|" + externalKey
}

func favoriteScopePageSize(kind string) int {
	if kind == model.FavoriteScopeKindBilibiliSeason {
		return bilibiliSeasonScopePageSize
	}
	return 20
}

func firstScopeCursor(kind string) string {
	switch kind {
	case model.FavoriteScopeKindBilibiliFolder, model.FavoriteScopeKindBilibiliSeason, model.FavoriteScopeKindBilibiliPublic:
		return "1"
	case model.FavoriteScopeKindZhihuCollection:
		return "0"
	default:
		return ""
	}
}

func scopeCursorAfterCount(kind string, count, pageSize int) string {
	if count <= 0 || pageSize <= 0 {
		return firstScopeCursor(kind)
	}
	pages := (count + pageSize - 1) / pageSize
	switch kind {
	case model.FavoriteScopeKindBilibiliFolder, model.FavoriteScopeKindBilibiliSeason, model.FavoriteScopeKindBilibiliPublic:
		return strconv.Itoa(pages + 1)
	case model.FavoriteScopeKindZhihuCollection:
		return strconv.Itoa(pages * pageSize)
	default:
		return firstScopeCursor(kind)
	}
}

func (s *favoriteService) listScopeProgress(ctx context.Context, source, account string) ([]FavoriteScopeProgress, error) {
	scopes, err := s.repo.ListScopes(ctx, source, account)
	if err != nil {
		return nil, err
	}
	now := s.now()
	states := make(map[string]favoriteSyncState)
	cooldownFor := func(src string) *time.Time {
		state, ok := states[src]
		if !ok {
			state = s.getSyncState(ctx, src)
			states[src] = state
		}
		if state.CooldownUntil != nil && state.CooldownUntil.After(now) {
			until := *state.CooldownUntil
			return &until
		}
		return nil
	}
	result := make([]FavoriteScopeProgress, 0, len(scopes))
	for _, scope := range scopes {
		progress := favoriteScopeProgress(scope, cooldownFor(scope.Source))
		progress.LastError = sanitizeScopeError(progress.LastError)
		result = append(result, progress)
	}
	return result, nil
}

func sanitizeScopeError(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if strings.Contains(raw, "10 分钟后再试") || strings.Contains(raw, "已暂停请求") {
		return ""
	}
	return raw
}

func favoriteScopeProgress(scope model.FavoriteScope, cooldown *time.Time) FavoriteScopeProgress {
	var updatedAt *time.Time
	if !scope.UpdatedAt.IsZero() {
		t := scope.UpdatedAt
		updatedAt = &t
	}
	return FavoriteScopeProgress{
		ID:            strconv.FormatInt(scope.ID, 10),
		Source:        scope.Source,
		Account:       scope.AccountKey,
		Kind:          scope.Kind,
		Folder:        scope.Folder,
		Title:         scope.Title,
		Loaded:        scope.Loaded,
		Total:         scope.Total,
		HasMore:       scope.HasMore,
		LastError:     scope.LastError,
		CooldownUntil: cooldown,
		UpdatedAt:     updatedAt,
	}
}

func remainingFromScopes(scopes []model.FavoriteScope) int {
	remaining := 0
	for _, scope := range scopes {
		if !scope.HasMore || scope.Total <= 0 || scope.Loaded >= scope.Total {
			continue
		}
		remaining += scope.Total - scope.Loaded
	}
	return remaining
}

func progressiveCooldownError(until time.Time, now time.Time) error {
	minutes := int(until.Sub(now).Minutes())
	if minutes < 1 {
		minutes = 1
	}
	return fmt.Errorf("%w：平台风控冷却中，约 %d 分钟后可重试", ErrFavoriteCooldown, minutes)
}

func (s *favoriteService) markRiskCooldown(ctx context.Context, source string, now time.Time) time.Time {
	state := s.getSyncState(ctx, source)
	until := now.Add(s.cooldownDuration)
	state.CooldownUntil = &until
	s.saveSyncState(ctx, source, state)
	return until
}

func (s *favoriteService) clearExpiredCooldown(ctx context.Context, source string) {
	state := s.getSyncState(ctx, source)
	if state.CooldownUntil == nil {
		return
	}
	if state.CooldownUntil.After(s.now()) {
		return
	}
	state.CooldownUntil = nil
	s.saveSyncState(ctx, source, state)
}

// syncAccountsProgressive 是 B站/知乎 的渐进式同步入口：
// 每个收藏夹/列表只刷新第一页并持久化分页游标；旧页不重复拉，等用户点开收藏夹/滚到底部时再续拉。
// 所有拉到的条目元数据、正文与范围进度都落库，后续同步直接复用本地缓存。
func (s *favoriteService) syncAccountsProgressive(ctx context.Context, source, targetAccountID string, cookieAccounts []SiteCookieAccount, publicForSource []FavoritePublicAccount, adapter favoriteProgressiveAdapter) FavoriteSyncResult {
	result := FavoriteSyncResult{Source: source}
	state := s.getSyncState(ctx, source)
	persistState := targetAccountID == ""
	now := s.now()
	fail := func(err error) FavoriteSyncResult {
		result.Error = err.Error()
		if persistState {
			latest := s.getSyncState(ctx, source)
			latest.LastError = err.Error()
			latest.LastSyncAt = &now
			s.saveSyncState(ctx, source, latest)
		}
		return result
	}
	if len(cookieAccounts) == 0 && len(publicForSource) == 0 {
		return fail(fmt.Errorf("%w: 请先登录 / 配置 %s Cookie 或添加公开主页", ErrFavoriteLoginRequired, source))
	}
	if state.CooldownUntil != nil && state.CooldownUntil.After(now) {
		return fail(progressiveCooldownError(*state.CooldownUntil, now))
	}
	existing, err := s.repo.ListSavedAt(ctx, source)
	if err != nil {
		return fail(fmt.Errorf("读取本收藏失败: %w", err))
	}
	existingURLIndex, err := s.repo.ListURLIndex(ctx, source)
	if err != nil {
		return fail(fmt.Errorf("读取本收藏链接索引失败: %w", err))
	}
	urlToID := make(map[string]string, len(existingURLIndex))
	for rawURL, itemID := range existingURLIndex {
		urlToID[rawURL] = itemID
	}
	run := &progressiveRun{
		s:        s,
		source:   source,
		now:      now,
		existing: existing,
		urlToID:  urlToID,
	}
	warnings := make([]string, 0)
	successCount := 0
	removed := 0
	truncated := false
	fatalRisk := error(nil)

	// 整来源同步时记录待删除检查的公开账号（目标公开账号在单账号刷新时单独检查）。
	isPublicTarget := targetAccountID != "" && len(cookieAccounts) == 0 && len(publicForSource) > 0
	livePublic := map[string]bool{}
	if len(publicForSource) > 0 {
		accounts, loadErr := s.loadPublicAccounts(ctx)
		if loadErr != nil {
			return fail(fmt.Errorf("读取公开来源失败: %w", loadErr))
		}
		for _, account := range accounts {
			if account.Source == source {
				livePublic[account.ID] = true
			}
		}
		if isPublicTarget && !livePublic[targetAccountID] {
			result.Error = ErrFavoritePublicAccountNotFound.Error()
			return result
		}
	}

	for _, account := range cookieAccounts {
		label := favoriteAccountDisplayName(source, account)
		access := cookieScopeAccess{adapter: adapter, client: s.httpClient(ctx), cookie: account.Cookie}
		addedBefore, updatedBefore := run.added, run.updated
		outcome := s.syncAccountScopes(ctx, run, account.ID, access, now)
		warnings = append(warnings, outcome.Warnings...)
		removed += outcome.Removed
		if outcome.Incomplete {
			truncated = true
		}
		if outcome.FirstPageError != nil && errors.Is(outcome.FirstPageError, ErrFavoriteRiskControl) {
			fatalRisk = outcome.FirstPageError
			run.added, run.updated = addedBefore, updatedBefore
			break
		}
		if !outcome.Listed {
			if outcome.FirstPageError != nil {
				warnings = append(warnings, label+"："+outcome.FirstPageError.Error())
			}
			continue
		}
		successCount++
	}

	if fatalRisk == nil {
		for _, account := range publicForSource {
			label := strings.TrimSpace(account.Label)
			if label == "" {
				label = strings.TrimSpace(account.Input)
			}
			if label == "" {
				label = account.ID
			}
			addedBefore, updatedBefore := run.added, run.updated
			accountWarnings, ok, truncatedAccount, removedAccount, accountErr, riskErr := s.syncPublicAccountProgressive(ctx, run, source, account, now)
			warnings = append(warnings, accountWarnings...)
			removed += removedAccount
			if truncatedAccount {
				truncated = true
			}
			if riskErr != nil {
				fatalRisk = riskErr
				run.added, run.updated = addedBefore, updatedBefore
				break
			}
			if ok {
				successCount++
			} else if accountErr != nil {
				warnings = append(warnings, "公开来源「"+label+"」："+accountErr.Error())
			}
			// 再检查一次公开账号是否仍在（抓取期间可能被用户删除）：删除后不保留刚写入的条目/范围。
			accounts, loadErr := s.loadPublicAccounts(ctx)
			if loadErr == nil {
				stillLive := false
				for _, live := range accounts {
					if live.Source == source && live.ID == account.ID {
						stillLive = true
						break
					}
				}
				if !stillLive {
					run.added, run.updated = addedBefore, updatedBefore
					if ok && successCount > 0 {
						successCount--
					}
					s.cleanupAccountScopes(ctx, source, account.ID)
					warnings = append(warnings, "公开来源「"+label+"」在同步期间被删除，本次已跳过清理")
					if successCount == 0 && targetAccountID == "" {
						result.Error = ErrFavoritePublicAccountNotFound.Error()
						if persistState {
							latest := s.getSyncState(ctx, source)
							latest.LastError = result.Error
							s.saveSyncState(ctx, source, latest)
						}
						result.Warnings = warnings
						return result
					}
				}
			}
		}
	}

	if fatalRisk != nil {
		until := s.markRiskCooldown(ctx, source, now)
		err := fmt.Errorf("%w: %v", progressiveCooldownError(until, now), fatalRisk)
		result.Error = err.Error()
		result.Warnings = warnings
		if persistState {
			latest := s.getSyncState(ctx, source)
			latest.LastError = err.Error()
			latest.LastSyncAt = &now
			s.saveSyncState(ctx, source, latest)
		}
		return result
	}
	if successCount == 0 {
		message := strings.Join(warnings, "；")
		if message == "" {
			message = "同步失败"
		}
		return fail(errors.New(message))
	}
	s.clearExpiredCooldown(ctx, source)
	scopeAccount := ""
	if targetAccountID != "" {
		// 单账号刷新只汇报该账号名下的未加载数量，不能把同来源别的账号也算进去。
		scopeAccount = targetAccountID
	}
	scopes, _ := s.repo.ListScopes(ctx, source, scopeAccount)
	result.Warnings = warnings
	result.Truncated = truncated
	result.Removed = removed
	result.Added = run.added
	result.Updated = run.updated
	result.Total = len(run.existing)
	result.Remaining = remainingFromScopes(scopes)
	if persistState {
		latest := s.getSyncState(ctx, source)
		latest.LastSyncAt = &now
		if len(warnings) > 0 {
			latest.LastError = strings.Join(warnings, "；")
		} else {
			latest.LastError = ""
		}
		latest.CooldownUntil = nil
		s.saveSyncState(ctx, source, latest)
	}
	return result
}

func (s *favoriteService) syncAccountScopes(ctx context.Context, run *progressiveRun, accountKey string, access favoriteScopeAccess, now time.Time) progressiveAccountOutcome {
	outcome := progressiveAccountOutcome{}
	prevScopes, err := s.repo.ListScopes(ctx, run.source, accountKey)
	if err != nil {
		outcome.FirstPageError = fmt.Errorf("读取分页状态失败: %w", err)
		return outcome
	}
	prevByKey := make(map[string]model.FavoriteScope, len(prevScopes))
	for _, scope := range prevScopes {
		prevByKey[scope.ScopeKey] = scope
	}
	list, err := access.List(ctx)
	if err != nil {
		if errors.Is(err, ErrFavoriteRiskControl) {
			outcome.FirstPageError = err
			return outcome
		}
		// 直连 B站公开收藏夹「无公开数据」是权威结论，不回退 RSSHub
		if strings.Contains(err.Error(), "该用户没有公开收藏夹") {
			outcome.FirstPageError = err
			return outcome
		}
		outcome.FirstPageError = err
		return outcome
	}
	outcome.Listed = true
	outcome.Warnings = append(outcome.Warnings, list.Warnings...)
	seen := make(map[string]bool, len(list.Scopes))
	cleanupAllowed := list.Complete
	pageFailures := make([]string, 0)
	for _, scope := range list.Scopes {
		external := strings.TrimSpace(scope.ExternalKey)
		if external == "" {
			external = strings.TrimSpace(scope.ScopeKey)
		}
		scope.ExternalKey = external
		scope.ScopeKey = favoriteScopeKey(accountKey, scope.Kind, external)
		scope.Source = run.source
		scope.AccountKey = accountKey
		seen[scope.ScopeKey] = true
		prev, hasPrev := prevByKey[scope.ScopeKey]
		_, pageErr := s.syncScopeHead(ctx, run, access, accountKey, scope, prev, hasPrev, now, 0, seen, prevByKey, &outcome)
		if pageErr != nil {
			if errors.Is(pageErr, ErrFavoriteRiskControl) {
				outcome.FirstPageError = pageErr
				return outcome
			}
			if outcome.FirstPageError == nil {
				outcome.FirstPageError = pageErr
			}
			cleanupAllowed = false
			outcome.Incomplete = true
			name := strings.TrimSpace(scope.Title)
			if name == "" {
				name = strings.TrimSpace(scope.Folder)
			}
			if name == "" {
				name = "收藏夹"
			}
			pageFailures = append(pageFailures, fmt.Sprintf("收藏夹「%s」：%v", name, pageErr))
			continue
		}
		outcome.Fetched++
	}
	if len(pageFailures) > 0 {
		outcome.Warnings = append(outcome.Warnings, "部分收藏夹拉取失败："+strings.Join(pageFailures, "；"))
	}
	if cleanupAllowed {
		removeIDs := make([]int64, 0)
		for _, prev := range prevScopes {
			if seen[prev.ScopeKey] {
				continue
			}
			deleted, delErr := s.repo.DeleteFavoritesForScope(ctx, run.source, accountKey, prev.ScopeKey)
			if delErr != nil {
				outcome.Warnings = append(outcome.Warnings, fmt.Sprintf("清理已删除收藏夹「%s」失败：%v", prev.Title, delErr))
				continue
			}
			outcome.Removed += int(deleted)
			removeIDs = append(removeIDs, prev.ID)
		}
		if len(removeIDs) > 0 {
			if err := s.repo.DeleteScopes(ctx, removeIDs); err != nil {
				outcome.Warnings = append(outcome.Warnings, fmt.Sprintf("删除收藏夹范围记录失败：%v", err))
			}
		}
	}
	return outcome
}

func (s *favoriteService) syncScopeHead(
	ctx context.Context,
	run *progressiveRun,
	access favoriteScopeAccess,
	accountKey string,
	scope model.FavoriteScope,
	prev model.FavoriteScope,
	hasPrev bool,
	now time.Time,
	depth int,
	seen map[string]bool,
	prevByKey map[string]model.FavoriteScope,
	outcome *progressiveAccountOutcome,
) (model.FavoriteScope, error) {
	stored := scope
	stored.Source = run.source
	stored.AccountKey = accountKey
	stored.UpdatedAt = now
	if hasPrev {
		stored.ID = prev.ID
		stored.CreatedAt = prev.CreatedAt
		if strings.TrimSpace(prev.Meta) != "" {
			stored.Meta = prev.Meta
		}
		if stored.Total == 0 {
			stored.Total = prev.Total
		}
		stored.Loaded = prev.Loaded
		stored.NextCursor = prev.NextCursor
		stored.HasMore = prev.HasMore
		stored.LoadedAt = prev.LoadedAt
		if strings.TrimSpace(stored.Folder) == "" {
			stored.Folder = prev.Folder
		}
		if strings.TrimSpace(stored.Title) == "" {
			stored.Title = prev.Title
		}
		if strings.TrimSpace(stored.NextCursor) == "" {
			stored.NextCursor = firstScopeCursor(stored.Kind)
		}
	} else {
		boot := 0
		if stored.Total > 0 && strings.TrimSpace(stored.Folder) != "" {
			if count, err := s.repo.CountByFolderForAccount(ctx, run.source, accountKey, stored.Folder); err == nil {
				boot = int(count)
				if boot > stored.Total {
					boot = stored.Total
				}
			}
		}
		stored.Loaded = boot
		stored.NextCursor = scopeCursorAfterCount(stored.Kind, boot, favoriteScopePageSize(stored.Kind))
		stored.HasMore = stored.Total <= 0 || boot < stored.Total
	}
	if stored.CreatedAt.IsZero() {
		stored.CreatedAt = now
	}
	// 已知空收藏夹（如 B站公开收藏夹 media_count=0）：不打上游，直接记录空范围。
	if !hasPrev && !stored.HasMore && stored.Total == 0 {
		stored.SyncedAt = &now
		stored.LastError = ""
		return s.repo.UpsertScope(ctx, stored)
	}
	baseLoaded := stored.Loaded
	resumeCursor := stored.NextCursor
	resumeHasMore := stored.HasMore

	pageScope := stored
	pageScope.NextCursor = firstScopeCursor(stored.Kind)
	page, err := access.FetchPage(ctx, pageScope)
	if err != nil {
		stored.LastError = err.Error()
		if _, saveErr := s.repo.UpsertScope(ctx, stored); saveErr != nil {
			return stored, saveErr
		}
		return stored, err
	}
	fresh, keptIDs, err := run.upsertScopeItems(ctx, &stored, page.Items)
	if err != nil {
		return stored, fmt.Errorf("保存收藏失败: %w", err)
	}
	if page.Folder != "" {
		stored.Folder = page.Folder
		if strings.TrimSpace(stored.Title) == "" {
			stored.Title = page.Folder
		}
	}
	if page.Title != "" {
		stored.Title = page.Title
	} else if strings.TrimSpace(stored.Title) == "" {
		stored.Title = stored.Folder
	}
	if page.Total > 0 {
		stored.Total = page.Total
	}
	if page.Meta != "" {
		stored.Meta = page.Meta
	}
	if baseLoaded > 0 {
		loaded := baseLoaded + fresh
		if stored.Total > 0 && loaded > stored.Total {
			loaded = stored.Total
		}
		stored.Loaded = loaded
		stored.NextCursor = resumeCursor
		if strings.TrimSpace(stored.NextCursor) == "" {
			stored.NextCursor = page.NextCursor
		}
		stored.HasMore = resumeHasMore
		if stored.Total > 0 && stored.Loaded < stored.Total {
			stored.HasMore = true
		}
		if !resumeHasMore {
			if stored.Total > 0 {
				stored.HasMore = stored.Loaded < stored.Total
			} else if fresh > 0 {
				stored.HasMore = true
			}
		}
	} else {
		// 以实际去重后写入本范围的条目数为准：赞同列表里与收藏夹重复的条目会被跳过，不能算作已加载。
		loaded := len(keptIDs)
		if stored.Total > 0 && loaded > stored.Total {
			loaded = stored.Total
		}
		stored.Loaded = loaded
		stored.HasMore = page.HasMore
		stored.NextCursor = page.NextCursor
		if strings.TrimSpace(stored.NextCursor) == "" {
			stored.NextCursor = firstScopeCursor(stored.Kind)
		}
	}
	if stored.Total > 0 && stored.Loaded >= stored.Total {
		stored.HasMore = false
		stored.Loaded = stored.Total
	}
	// 之前已完全加载的小范围（不再翻旧页）刷新首页时，首页就是权威全量：
	// 若接口确认没有更多，则删掉不再出现在范围里的旧条目（取消收藏 / 收藏夹被清空）。
	authoritativeRefresh := baseLoaded > 0 && !resumeHasMore && !page.HasMore
	if authoritativeRefresh {
		if deleted, delErr := s.repo.DeleteMissingInScope(ctx, run.source, accountKey, stored.ScopeKey, keptIDs); delErr == nil {
			if outcome != nil {
				outcome.Removed += int(deleted)
			}
		} else if outcome != nil {
			outcome.Warnings = append(outcome.Warnings, fmt.Sprintf("清理「%s」已取消收藏失败：%v", stored.Title, delErr))
		}
		stored.Loaded = len(keptIDs)
		stored.HasMore = false
		if len(keptIDs) == 0 {
			stored.Total = 0
		}
	}
	if baseLoaded == 0 || fresh > 0 {
		stored.LoadedAt = &now
	}
	stored.SyncedAt = &now
	stored.LastError = ""
	saved, err := s.repo.UpsertScope(ctx, stored)
	if err != nil {
		return stored, err
	}
	if depth < 2 {
		for _, child := range page.Children {
			external := strings.TrimSpace(child.ExternalKey)
			if external == "" {
				external = strings.TrimSpace(child.ScopeKey)
			}
			child.ExternalKey = external
			child.ScopeKey = favoriteScopeKey(accountKey, child.Kind, external)
			if seen[child.ScopeKey] {
				continue
			}
			seen[child.ScopeKey] = true
			child.Source = run.source
			child.AccountKey = accountKey
			if strings.TrimSpace(child.Folder) == "" {
				child.Folder = saved.Folder
			}
			if strings.TrimSpace(child.Title) == "" {
				child.Title = child.Folder
			}
			if strings.TrimSpace(child.NextCursor) == "" {
				child.NextCursor = firstScopeCursor(child.Kind)
			}
			prevChild, hasPrevChild := prevByKey[child.ScopeKey]
			if _, childErr := s.syncScopeHead(ctx, run, access, accountKey, child, prevChild, hasPrevChild, now, depth+1, seen, prevByKey, outcome); childErr != nil {
				if errors.Is(childErr, ErrFavoriteRiskControl) {
					return saved, childErr
				}
				if outcome != nil {
					outcome.Warnings = append(outcome.Warnings, fmt.Sprintf("合集「%s」：%v", child.Title, childErr))
				}
			} else if outcome != nil {
				outcome.Fetched++
			}
		}
	}
	return saved, nil
}

func (r *progressiveRun) upsertScopeItems(ctx context.Context, scope *model.FavoriteScope, items []model.Favorite) (int, []string, error) {
	if len(items) == 0 {
		return 0, nil, nil
	}
	cleaned := make([]model.Favorite, 0, len(items))
	ids := make([]string, 0, len(items))
	fresh := 0
	for _, item := range items {
		item.Source = strings.TrimSpace(item.Source)
		if item.Source == "" {
			item.Source = r.source
		}
		item.SourceItemID = strings.TrimSpace(item.SourceItemID)
		if item.SourceItemID == "" {
			continue
		}
		rawURL := strings.TrimSpace(item.URL)
		// 知乎赞同列表只补收藏夹/划线里没有的内容，避免同一回答在收藏视图里出现两次。
		if scope.Kind == model.FavoriteScopeKindZhihuVoted && rawURL != "" {
			if existingID, ok := r.urlToID[rawURL]; ok && existingID != "" && !strings.HasPrefix(existingID, "vote:") {
				continue
			}
		}
		if rawURL != "" {
			if existingID, ok := r.urlToID[rawURL]; ok && existingID != "" {
				item.SourceItemID = existingID
			} else {
				r.urlToID[rawURL] = item.SourceItemID
			}
		}
		item.ScopeKey = scope.ScopeKey
		item.ID = 0
		item.Kind = model.ClassifyFavoriteKind(item.Source, item.URL, item.Title, item.Summary)
		item.KindSource = model.FavoriteKindSourceAuto
		item.UpdatedAt = r.now
		item.CreatedAt = r.now
		if item.SavedAt.IsZero() {
			if prev, ok := r.existing[item.SourceItemID]; ok {
				item.SavedAt = prev
			} else {
				item.SavedAt = r.now.Add(-time.Duration(r.fallbackSeq) * time.Second)
				r.fallbackSeq++
			}
		}
		if _, ok := r.existing[item.SourceItemID]; ok {
			r.updated++
		} else {
			r.added++
			fresh++
		}
		r.existing[item.SourceItemID] = item.SavedAt
		cleaned = append(cleaned, item)
		ids = append(ids, item.SourceItemID)
	}
	if len(cleaned) == 0 {
		return 0, nil, nil
	}
	if err := r.s.repo.UpsertMany(ctx, cleaned); err != nil {
		return 0, nil, err
	}
	if err := r.s.repo.AddAccountLinks(ctx, r.source, scope.AccountKey, ids); err != nil {
		return 0, nil, err
	}
	return fresh, ids, nil
}

// syncPublicAccountProgressive 处理公开来源：
// B站公开收藏夹走直连分页范围（无 50 夹 / 5 页 / 500 条硬上限）；
// 单夹直连失败或知乎公开来源仍由 RSSHub 抓取，抓到的条目也全部写入本地并记一条 synthetic 范围。
func (s *favoriteService) syncPublicAccountProgressive(ctx context.Context, run *progressiveRun, source string, account FavoritePublicAccount, now time.Time) (warnings []string, ok bool, truncated bool, removed int, accountErr error, riskErr error) {
	if source == model.FavoriteSourceBilibili && s.directPublicFetchEnabled() {
		access := publicBilibiliScopeAccess{service: s, account: account}
		outcome := s.syncAccountScopes(ctx, run, account.ID, access, now)
		warnings = append(warnings, outcome.Warnings...)
		removed += outcome.Removed
		if errors.Is(outcome.FirstPageError, ErrFavoriteRiskControl) {
			return warnings, false, false, removed, outcome.FirstPageError, outcome.FirstPageError
		}
		if outcome.Listed && outcome.Fetched > 0 {
			removed += s.pruneLegacyPublicForAccount(ctx, source, account.ID)
			if s.accountScopesAllEmpty(ctx, source, account.ID) {
				warnings = append(warnings, "该收藏夹暂无公开收藏数据，请在 B站空间「收藏」中将收藏夹设为公开后再刷新")
			}
			return warnings, true, outcome.Incomplete, removed, nil, nil
		}
		if outcome.FirstPageError != nil && strings.Contains(outcome.FirstPageError.Error(), "该用户没有公开收藏夹") {
			return warnings, false, false, removed, outcome.FirstPageError, nil
		}
		if outcome.Listed && outcome.FirstPageError == nil {
			// 整主页但没有任何公开收藏夹（List 已拦截）；走到这里按成功 0 条处理。
			removed += s.pruneLegacyPublicForAccount(ctx, source, account.ID)
			return warnings, true, outcome.Incomplete, removed, nil, nil
		}
		if outcome.FirstPageError != nil {
			warnings = append(warnings, "B站公开收藏夹直连失败，回退 RSSHub："+outcome.FirstPageError.Error())
		}
	}
	items, trunc, publicWarnings, err := s.fetchPublicAccount(ctx, account)
	warnings = append(warnings, publicWarnings...)
	if err != nil {
		return warnings, false, false, removed, err, nil
	}
	// RSSHub 公开来源在当前实现里是单条 feed，没有可续拉的游标；抓到多少全部落库并记一条范围。
	scopeKey := favoriteScopeKey(account.ID, model.FavoriteScopeKindPublicFeed, "rsshub")
	prevScopes, _ := s.repo.ListScopes(ctx, source, account.ID)
	var prev *model.FavoriteScope
	for i := range prevScopes {
		if prevScopes[i].ScopeKey == scopeKey {
			prev = &prevScopes[i]
			break
		}
	}
	scope := model.FavoriteScope{
		ScopeKey:    scopeKey,
		Source:      source,
		AccountKey:  account.ID,
		Kind:        model.FavoriteScopeKindPublicFeed,
		ExternalKey: "rsshub",
		Title:       "RSSHub 公开内容",
		Folder:      "",
		Total:       len(items),
		Loaded:      len(items),
		HasMore:     false,
		NextCursor:  "",
		Meta:        "{}",
		SyncedAt:    &now,
		LoadedAt:    &now,
		UpdatedAt:   now,
	}
	if prev != nil {
		scope.ID = prev.ID
		scope.CreatedAt = prev.CreatedAt
		scope.Title = prev.Title
	}
	if _, _, err := run.upsertScopeItems(ctx, &scope, items); err != nil {
		return warnings, false, false, removed, fmt.Errorf("保存收藏失败: %w", err), nil
	}
	if _, err := s.repo.UpsertScope(ctx, scope); err != nil {
		warnings = append(warnings, fmt.Sprintf("保存公开来源进度失败：%v", err))
	}
	removed += s.pruneLegacyPublicForAccount(ctx, source, account.ID)
	return warnings, true, trunc, removed, nil, nil
}

func (s *favoriteService) accountScopesAllEmpty(ctx context.Context, source, accountKey string) bool {
	scopes, err := s.repo.ListScopes(ctx, source, accountKey)
	if err != nil || len(scopes) == 0 {
		return false
	}
	for _, scope := range scopes {
		if scope.Loaded > 0 {
			return false
		}
	}
	return true
}

func (s *favoriteService) pruneLegacyPublicForAccount(ctx context.Context, source, accountKey string) int {
	folders, prefix := legacyPublicOutOfScope(source)
	if len(folders) == 0 && prefix == "" {
		return 0
	}
	pruned, err := s.repo.PruneLegacyPublicOutOfScope(ctx, source, accountKey, folders, prefix)
	if err != nil {
		return 0
	}
	return int(pruned)
}

func (s *favoriteService) cleanupAccountScopes(ctx context.Context, source, accountKey string) {
	scopes, err := s.repo.ListScopes(ctx, source, accountKey)
	if err != nil || len(scopes) == 0 {
		return
	}
	ids := make([]int64, 0, len(scopes))
	for _, scope := range scopes {
		_, _ = s.repo.DeleteFavoritesForScope(ctx, source, accountKey, scope.ScopeKey)
		ids = append(ids, scope.ID)
	}
	_ = s.repo.DeleteScopes(ctx, ids)
}

func (s *favoriteService) findProgressiveAccess(ctx context.Context, scope model.FavoriteScope) (favoriteScopeAccess, error) {
	switch scope.Kind {
	case model.FavoriteScopeKindBilibiliFolder, model.FavoriteScopeKindBilibiliSeason,
		model.FavoriteScopeKindZhihuCollection, model.FavoriteScopeKindZhihuVoted, model.FavoriteScopeKindZhihuSegments:
		if s.creds != nil {
			for _, account := range s.creds.GetCookieAccounts(ctx, scope.Source) {
				if account.ID != scope.AccountKey {
					continue
				}
				adapter, ok := s.adapters[scope.Source].(favoriteProgressiveAdapter)
				if !ok {
					return nil, ErrFavoriteSourceUnknown
				}
				return cookieScopeAccess{adapter: adapter, client: s.httpClient(ctx), cookie: account.Cookie}, nil
			}
		}
		return nil, fmt.Errorf("%w: 对应登录账号已不存在", ErrFavoriteScopeNotFound)
	case model.FavoriteScopeKindBilibiliPublic:
		accounts, err := s.loadPublicAccounts(ctx)
		if err != nil {
			return nil, err
		}
		for _, account := range accounts {
			if account.ID == scope.AccountKey && account.Source == scope.Source {
				if !s.directPublicFetchEnabled() {
					return nil, fmt.Errorf("%w: 当前环境未启用直连公开接口", ErrFavoriteScopeNotFound)
				}
				return publicBilibiliScopeAccess{service: s, account: account}, nil
			}
		}
		return nil, fmt.Errorf("%w: 对应公开账号已不存在", ErrFavoriteScopeNotFound)
	default:
		return nil, fmt.Errorf("%w: 该范围不支持继续加载", ErrFavoriteScopeNotFound)
	}
}

// LoadMoreScope 按持久化游标继续拉取某个收藏夹/列表的下一页并入库。
func (s *favoriteService) LoadMoreScope(ctx context.Context, scopeID int64) (FavoriteScopeLoadResult, error) {
	scope, err := s.repo.GetScopeByID(ctx, scopeID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return FavoriteScopeLoadResult{}, ErrFavoriteScopeNotFound
		}
		return FavoriteScopeLoadResult{}, err
	}
	if scope.Kind == model.FavoriteScopeKindPublicFeed {
		return FavoriteScopeLoadResult{}, fmt.Errorf("%w: 公开来源没有可继续翻页的游标", ErrFavoriteScopeNotFound)
	}
	mu := s.sourceSyncMutex(scope.Source)
	mu.Lock()
	defer mu.Unlock()
	now := s.now()
	state := s.getSyncState(ctx, scope.Source)
	if state.CooldownUntil != nil && state.CooldownUntil.After(now) {
		return FavoriteScopeLoadResult{}, progressiveCooldownError(*state.CooldownUntil, now)
	}
	if !scope.HasMore {
		progress := favoriteScopeProgress(scope, nil)
		return FavoriteScopeLoadResult{Scope: progress}, nil
	}
	access, err := s.findProgressiveAccess(ctx, scope)
	if err != nil {
		return FavoriteScopeLoadResult{}, err
	}
	existing, err := s.repo.ListSavedAt(ctx, scope.Source)
	if err != nil {
		return FavoriteScopeLoadResult{}, fmt.Errorf("读取本收藏失败: %w", err)
	}
	existingURLIndex, err := s.repo.ListURLIndex(ctx, scope.Source)
	if err != nil {
		return FavoriteScopeLoadResult{}, fmt.Errorf("读取本收藏链接索引失败: %w", err)
	}
	urlToID := make(map[string]string, len(existingURLIndex))
	for rawURL, itemID := range existingURLIndex {
		urlToID[rawURL] = itemID
	}
	run := &progressiveRun{
		s:        s,
		source:   scope.Source,
		now:      now,
		existing: existing,
		urlToID:  urlToID,
	}
	pageScope := scope
	if strings.TrimSpace(pageScope.NextCursor) == "" {
		pageScope.NextCursor = firstScopeCursor(scope.Kind)
	}
	page, err := access.FetchPage(ctx, pageScope)
	if err != nil {
		scope.LastError = err.Error()
		scope.UpdatedAt = now
		if saved, saveErr := s.repo.UpsertScope(ctx, scope); saveErr == nil {
			scope = saved
		}
		if errors.Is(err, ErrFavoriteRiskControl) {
			until := s.markRiskCooldown(ctx, scope.Source, now)
			return FavoriteScopeLoadResult{}, fmt.Errorf("%w: %v", progressiveCooldownError(until, now), err)
		}
		return FavoriteScopeLoadResult{}, err
	}
	if _, _, err := run.upsertScopeItems(ctx, &scope, page.Items); err != nil {
		return FavoriteScopeLoadResult{}, fmt.Errorf("保存收藏失败: %w", err)
	}
	if page.Folder != "" {
		scope.Folder = page.Folder
		if strings.TrimSpace(scope.Title) == "" {
			scope.Title = page.Folder
		}
	}
	if page.Title != "" {
		scope.Title = page.Title
	}
	if page.Total > 0 {
		scope.Total = page.Total
	}
	if page.Meta != "" {
		scope.Meta = page.Meta
	}
	scope.Loaded += len(page.Items)
	if scope.Total > 0 && scope.Loaded > scope.Total {
		scope.Loaded = scope.Total
	}
	scope.HasMore = page.HasMore
	if !scope.HasMore && scope.Total > 0 {
		scope.Loaded = scope.Total
	}
	if strings.TrimSpace(page.NextCursor) != "" {
		scope.NextCursor = page.NextCursor
	}
	scope.LastError = ""
	scope.LoadedAt = &now
	scope.UpdatedAt = now
	saved, err := s.repo.UpsertScope(ctx, scope)
	if err != nil {
		return FavoriteScopeLoadResult{}, fmt.Errorf("保存分页进度失败: %w", err)
	}
	s.clearExpiredCooldown(ctx, scope.Source)
	allScopes, _ := s.repo.ListScopes(ctx, scope.Source, "")
	nextState := s.getSyncState(ctx, scope.Source)
	var cooldown *time.Time
	if nextState.CooldownUntil != nil && nextState.CooldownUntil.After(now) {
		until := *nextState.CooldownUntil
		cooldown = &until
	}
	return FavoriteScopeLoadResult{
		Scope:     favoriteScopeProgress(saved, cooldown),
		Added:     run.added,
		Updated:   run.updated,
		Remaining: remainingFromScopes(allScopes),
	}, nil
}
