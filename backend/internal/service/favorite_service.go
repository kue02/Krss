package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/pkg/network"
)

type FavoriteListResult struct {
	Items      []model.Favorite `json:"items"`
	Total      int64            `json:"total"`
	Counts     map[string]int64 `json:"counts"`
	KindCounts map[string]int64 `json:"kindCounts"`
}

type FavoriteSourceStatus struct {
	Source          string     `json:"source"`
	Name            string     `json:"name"`
	Configured      bool       `json:"configured"`
	Count           int64      `json:"count"`
	LastSyncAt      *time.Time `json:"lastSyncAt,omitempty"`
	LastError       string     `json:"lastError,omitempty"`
	SupportsQRLogin bool       `json:"supportsQrLogin"`
	CookieHint      string     `json:"cookieHint,omitempty"`
}

type FavoriteSyncResult struct {
	Source    string `json:"source"`
	Added     int    `json:"added"`
	Updated   int    `json:"updated"`
	Removed   int    `json:"removed"`
	Total     int    `json:"total"`
	Truncated bool   `json:"truncated"`
	Error     string `json:"error,omitempty"`
}

type FavoriteService interface {
	List(ctx context.Context, params repository.FavoriteListParams) (FavoriteListResult, error)
	Get(ctx context.Context, favoriteID int64) (model.Favorite, error)
	Status(ctx context.Context) ([]FavoriteSourceStatus, error)
	Count(ctx context.Context) (int64, error)
	// Sync 同步一个来源（source 为空 = 所有已配置来源）。单个来源失败写在对应结果的 Error 里，
	// 不让一个平台的登录失效挡住另外两个平台。
	Sync(ctx context.Context, source string) ([]FavoriteSyncResult, error)
	// Remove 取消收藏：先回原平台取消，成功了再删本地；平台失败时本地保留，避免「看着删了其实还在」。
	Remove(ctx context.Context, favoriteID int64) error
	// SetKind 手动标注内容形态（kind = auto/video/article/music/other）；
	// auto 会按链接重新自动识别，其它值记为手动标注、同步时不覆盖。
	SetKind(ctx context.Context, favoriteID int64, kind string) (model.Favorite, error)
	// ResolveContent 按当前内容形态解析详情页要加载的正文/音频等（文章抓全文、音乐解析音频）。
	ResolveContent(ctx context.Context, favoriteID int64) (FavoriteContent, error)
}

type favoriteSourceDef struct {
	ID              string
	Name            string
	SupportsQRLogin bool
	CookieHint      string
}

// 展示顺序固定：B站 → 知乎 → X。
var favoriteSourceDefs = []favoriteSourceDef{
	{ID: model.FavoriteSourceBilibili, Name: "B站", SupportsQRLogin: true},
	{ID: model.FavoriteSourceZhihu, Name: "知乎", SupportsQRLogin: true},
	{ID: model.FavoriteSourceX, Name: "X", SupportsQRLogin: false, CookieHint: "需要浏览器 Cookie 里的 auth_token 与 ct0"},
}

type favoriteSyncState struct {
	LastSyncAt *time.Time `json:"lastSyncAt,omitempty"`
	LastError  string     `json:"lastError,omitempty"`
}

type favoriteService struct {
	repo          repository.FavoriteRepository
	settings      repository.SettingsRepository
	creds         SiteCredentialService
	clientFactory *network.ClientFactory
	testClient    *http.Client
	adapters      map[string]FavoriteSourceAdapter
	readability   favoriteReadability
	audioResolver favoriteAudioResolver
	now           func() time.Time
}

func NewFavoriteService(
	repo repository.FavoriteRepository,
	settings repository.SettingsRepository,
	creds SiteCredentialService,
	clientFactory *network.ClientFactory,
) *favoriteService {
	s := &favoriteService{
		repo:          repo,
		settings:      settings,
		creds:         creds,
		clientFactory: clientFactory,
		adapters:      make(map[string]FavoriteSourceAdapter),
		now:           func() time.Time { return time.Now().UTC() },
	}
	for _, adapter := range []FavoriteSourceAdapter{
		NewBilibiliFavoriteAdapter(""),
		NewZhihuFavoriteAdapter(""),
		NewXFavoriteAdapter(""),
	} {
		s.adapters[adapter.ID()] = adapter
	}
	return s
}

// WithHTTPClient 测试用：替换出网客户端（配 httptest.Server）。
func (s *favoriteService) WithHTTPClient(client *http.Client) *favoriteService {
	s.testClient = client
	return s
}

// WithAdapter 测试/扩展用：按 ID 替换某个来源适配器。
func (s *favoriteService) WithAdapter(adapter FavoriteSourceAdapter) *favoriteService {
	s.adapters[adapter.ID()] = adapter
	return s
}

func (s *favoriteService) httpClient(ctx context.Context) *http.Client {
	if s.testClient != nil {
		return s.testClient
	}
	if s.clientFactory != nil {
		return s.clientFactory.NewHTTPClientGlobal(ctx, 45*time.Second)
	}
	return &http.Client{Timeout: 45 * time.Second}
}

func (s *favoriteService) List(ctx context.Context, params repository.FavoriteListParams) (FavoriteListResult, error) {
	items, total, err := s.repo.List(ctx, params)
	if err != nil {
		return FavoriteListResult{}, err
	}
	counts, err := s.repo.CountBySource(ctx)
	if err != nil {
		return FavoriteListResult{}, err
	}
	for _, def := range favoriteSourceDefs {
		if _, ok := counts[def.ID]; !ok {
			counts[def.ID] = 0
		}
	}
	kindCounts, err := s.repo.CountByKind(ctx)
	if err != nil {
		return FavoriteListResult{}, err
	}
	for _, kind := range []string{model.FavoriteKindVideo, model.FavoriteKindArticle, model.FavoriteKindMusic, model.FavoriteKindOther} {
		if _, ok := kindCounts[kind]; !ok {
			kindCounts[kind] = 0
		}
	}
	return FavoriteListResult{Items: items, Total: total, Counts: counts, KindCounts: kindCounts}, nil
}

func (s *favoriteService) Get(ctx context.Context, favoriteID int64) (model.Favorite, error) {
	item, err := s.repo.GetByID(ctx, favoriteID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return model.Favorite{}, ErrFavoriteNotFound
		}
		return model.Favorite{}, err
	}
	return item, nil
}

func (s *favoriteService) Count(ctx context.Context) (int64, error) {
	counts, err := s.repo.CountBySource(ctx)
	if err != nil {
		return 0, err
	}
	var total int64
	for _, count := range counts {
		total += count
	}
	return total, nil
}

func (s *favoriteService) syncStateKey(source string) string {
	return "favorites.sync." + source
}

func (s *favoriteService) getSyncState(ctx context.Context, source string) favoriteSyncState {
	if s.settings == nil {
		return favoriteSyncState{}
	}
	setting, err := s.settings.Get(ctx, s.syncStateKey(source))
	if err != nil || setting == nil || setting.Value == "" {
		return favoriteSyncState{}
	}
	var state favoriteSyncState
	if err := json.Unmarshal([]byte(setting.Value), &state); err != nil {
		return favoriteSyncState{}
	}
	return state
}

func (s *favoriteService) saveSyncState(ctx context.Context, source string, state favoriteSyncState) {
	if s.settings == nil {
		return
	}
	data, err := json.Marshal(state)
	if err != nil {
		return
	}
	_ = s.settings.Set(ctx, s.syncStateKey(source), string(data))
}

func (s *favoriteService) Status(ctx context.Context) ([]FavoriteSourceStatus, error) {
	counts, err := s.repo.CountBySource(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]FavoriteSourceStatus, 0, len(favoriteSourceDefs))
	for _, def := range favoriteSourceDefs {
		state := s.getSyncState(ctx, def.ID)
		result = append(result, FavoriteSourceStatus{
			Source:          def.ID,
			Name:            def.Name,
			Configured:      s.creds.GetCookie(ctx, def.ID) != "",
			Count:           counts[def.ID],
			LastSyncAt:      state.LastSyncAt,
			LastError:       state.LastError,
			SupportsQRLogin: def.SupportsQRLogin,
			CookieHint:      def.CookieHint,
		})
	}
	return result, nil
}

func (s *favoriteService) Sync(ctx context.Context, source string) ([]FavoriteSyncResult, error) {
	if source != "" {
		if _, ok := s.adapters[source]; !ok {
			return nil, ErrFavoriteSourceUnknown
		}
	}
	sources := make([]string, 0, len(favoriteSourceDefs))
	for _, def := range favoriteSourceDefs {
		if source != "" {
			if def.ID == source {
				sources = append(sources, def.ID)
			}
			continue
		}
		// 全部同步：只跑已经登录的来源，没配的跳过（前端另有登录引导）
		if s.creds.GetCookie(ctx, def.ID) != "" {
			sources = append(sources, def.ID)
		}
	}
	results := make([]FavoriteSyncResult, 0, len(sources))
	for _, src := range sources {
		results = append(results, s.syncOne(ctx, src))
	}
	return results, nil
}

func (s *favoriteService) syncOne(ctx context.Context, source string) FavoriteSyncResult {
	result := FavoriteSyncResult{Source: source}
	adapter := s.adapters[source]
	state := s.getSyncState(ctx, source)
	fail := func(err error) FavoriteSyncResult {
		result.Error = err.Error()
		state.LastError = err.Error()
		s.saveSyncState(ctx, source, state)
		return result
	}
	cookie := s.creds.GetCookie(ctx, source)
	if cookie == "" {
		return fail(fmt.Errorf("%w: 请先登录 / 配置 %s Cookie", ErrFavoriteLoginRequired, source))
	}
	items, truncated, err := adapter.Fetch(ctx, s.httpClient(ctx), cookie)
	if err != nil {
		return fail(err)
	}
	existing, err := s.repo.ListSavedAt(ctx, source)
	if err != nil {
		return fail(fmt.Errorf("读取本收藏失败: %w", err))
	}
	now := s.now()
	seen := make(map[string]bool, len(items))
	added, updated := 0, 0
	cleaned := make([]model.Favorite, 0, len(items))
	for i := range items {
		item := items[i]
		if item.SourceItemID == "" {
			continue
		}
		if item.Source == "" {
			item.Source = source
		}
		item.ID = 0 // 由仓储按唯一键决定新增或覆盖，不携带适配器临时 id
		item.Kind = model.ClassifyFavoriteKind(item.Source, item.URL, item.Title, item.Summary)
		item.KindSource = model.FavoriteKindSourceAuto
		item.UpdatedAt = now
		item.CreatedAt = now
		if item.SavedAt.IsZero() {
			if prev, ok := existing[item.SourceItemID]; ok {
				item.SavedAt = prev
			} else {
				// 平台不给收藏时间（X）：按接口返回顺序（新→旧）依次错开 1 秒，保证首屏排序稳定
				item.SavedAt = now.Add(-time.Duration(i) * time.Second)
			}
		}
		if !seen[item.SourceItemID] {
			seen[item.SourceItemID] = true
			if _, ok := existing[item.SourceItemID]; ok {
				updated++
			} else {
				added++
			}
		}
		cleaned = append(cleaned, item)
	}
	if err := s.repo.UpsertMany(ctx, cleaned); err != nil {
		return fail(fmt.Errorf("保存收藏失败: %w", err))
	}
	removed := int64(0)
	if !truncated {
		keep := make([]string, 0, len(seen))
		for id := range seen {
			keep = append(keep, id)
		}
		removed, err = s.repo.DeleteMissing(ctx, source, keep)
		if err != nil {
			return fail(fmt.Errorf("清理已取消的收藏失败: %w", err))
		}
	}
	result.Added = added
	result.Updated = updated
	result.Removed = int(removed)
	result.Total = len(seen)
	result.Truncated = truncated
	state.LastSyncAt = &now
	state.LastError = ""
	s.saveSyncState(ctx, source, state)
	return result
}

func (s *favoriteService) Remove(ctx context.Context, favoriteID int64) error {
	fav, err := s.repo.GetByID(ctx, favoriteID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrFavoriteNotFound
		}
		return err
	}
	adapter, ok := s.adapters[fav.Source]
	if !ok {
		return ErrFavoriteSourceUnknown
	}
	cookie := s.creds.GetCookie(ctx, fav.Source)
	if cookie == "" {
		return fmt.Errorf("%w: 请先登录 %s 再取消收藏", ErrFavoriteLoginRequired, fav.Source)
	}
	if err := adapter.Remove(ctx, s.httpClient(ctx), cookie, fav); err != nil {
		return err
	}
	return s.repo.Delete(ctx, favoriteID)
}

// SetKind 手动标注收藏的内容形态；kind = "auto" 时恢复自动识别。
func (s *favoriteService) SetKind(ctx context.Context, favoriteID int64, kind string) (model.Favorite, error) {
	item, err := s.Get(ctx, favoriteID)
	if err != nil {
		return model.Favorite{}, err
	}
	kind = strings.TrimSpace(strings.ToLower(kind))
	if kind == "" || kind == "auto" {
		kind = model.ClassifyFavoriteKind(item.Source, item.URL, item.Title, item.Summary)
		if err := s.repo.UpdateKind(ctx, item.ID, kind, model.FavoriteKindSourceAuto); err != nil {
			return model.Favorite{}, err
		}
		return s.Get(ctx, favoriteID)
	}
	if !model.IsValidFavoriteKind(kind) {
		return model.Favorite{}, ErrFavoriteInvalidKind
	}
	if err := s.repo.UpdateKind(ctx, item.ID, kind, model.FavoriteKindSourceManual); err != nil {
		return model.Favorite{}, err
	}
	return s.Get(ctx, favoriteID)
}
