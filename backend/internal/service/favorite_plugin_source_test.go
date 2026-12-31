package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// fakeFavoriteBridge 收藏来源宿主桥接的测试替身：各能力用闭包注入，未注入的返回未实现。
type fakeFavoriteBridge struct {
	entries []plugin.FavoriteSourceEntry

	pull       func(ctx context.Context, sourceKey, accountID, cursor string) (plugin.FavoriteList, error)
	scopes     func(ctx context.Context, sourceKey, accountID string) (plugin.FavoriteScopeList, error)
	scopePage  func(ctx context.Context, sourceKey, accountID, scopeKey, cursor, meta string) (plugin.FavoriteScopePage, error)
	content    func(ctx context.Context, sourceKey, accountID, itemID, url string) (plugin.FavoriteContent, error)
	parsePub   func(ctx context.Context, sourceKey, input, label string) (plugin.FavoritePublicAccountSpec, error)
	refreshPub func(ctx context.Context, sourceKey string, account plugin.FavoritePublicAccountSpec) (plugin.FavoritePublicAccountSpec, error)
	fetchPub   func(ctx context.Context, sourceKey string, account plugin.FavoritePublicAccountSpec) (plugin.FavoriteList, error)
}

func (b *fakeFavoriteBridge) FavoriteSources(_ context.Context) []plugin.FavoriteSourceEntry {
	return b.entries
}

func (b *fakeFavoriteBridge) FavoritePull(_ context.Context, sourceKey, cursor string) (plugin.FavoriteList, error) {
	return b.FavoritePullAccount(context.Background(), sourceKey, "", cursor)
}

func (b *fakeFavoriteBridge) FavoritePullAccount(_ context.Context, sourceKey, accountID, cursor string) (plugin.FavoriteList, error) {
	if b.pull == nil {
		return plugin.FavoriteList{}, service.ErrPluginCapabilityUnknown
	}
	return b.pull(context.Background(), sourceKey, accountID, cursor)
}

func (b *fakeFavoriteBridge) FavoriteRemove(_ context.Context, _ string, _ plugin.FavoriteRef) error {
	return nil
}

func (b *fakeFavoriteBridge) FavoriteScopes(_ context.Context, sourceKey, accountID string) (plugin.FavoriteScopeList, error) {
	if b.scopes == nil {
		return plugin.FavoriteScopeList{}, service.ErrPluginCapabilityUnknown
	}
	return b.scopes(context.Background(), sourceKey, accountID)
}

func (b *fakeFavoriteBridge) FavoriteScopePage(_ context.Context, sourceKey, accountID, scopeKey, cursor, meta string) (plugin.FavoriteScopePage, error) {
	if b.scopePage == nil {
		return plugin.FavoriteScopePage{}, service.ErrPluginCapabilityUnknown
	}
	return b.scopePage(context.Background(), sourceKey, accountID, scopeKey, cursor, meta)
}

func (b *fakeFavoriteBridge) FavoriteContent(_ context.Context, sourceKey, accountID, itemID, url string) (plugin.FavoriteContent, error) {
	if b.content == nil {
		return plugin.FavoriteContent{}, service.ErrPluginCapabilityUnknown
	}
	return b.content(context.Background(), sourceKey, accountID, itemID, url)
}

func (b *fakeFavoriteBridge) ParsePublicAccount(_ context.Context, sourceKey, input, label string) (plugin.FavoritePublicAccountSpec, error) {
	if b.parsePub == nil {
		return plugin.FavoritePublicAccountSpec{}, service.ErrPluginCapabilityUnknown
	}
	return b.parsePub(context.Background(), sourceKey, input, label)
}

func (b *fakeFavoriteBridge) RefreshPublicAccount(_ context.Context, sourceKey string, account plugin.FavoritePublicAccountSpec) (plugin.FavoritePublicAccountSpec, error) {
	if b.refreshPub == nil {
		return plugin.FavoritePublicAccountSpec{}, service.ErrPluginCapabilityUnknown
	}
	return b.refreshPub(context.Background(), sourceKey, account)
}

func (b *fakeFavoriteBridge) FetchPublicAccount(_ context.Context, sourceKey string, account plugin.FavoritePublicAccountSpec) (plugin.FavoriteList, error) {
	if b.fetchPub == nil {
		return plugin.FavoriteList{}, service.ErrPluginCapabilityUnknown
	}
	return b.fetchPub(context.Background(), sourceKey, account)
}

func (b *fakeFavoriteBridge) MCPTools(_ context.Context) []plugin.MCPToolEntry { return nil }
func (b *fakeFavoriteBridge) MCPCall(_ context.Context, _ string, _ map[string]any) (plugin.MCPToolResult, error) {
	return plugin.MCPToolResult{}, nil
}
func (b *fakeFavoriteBridge) SearchProviders(_ context.Context) []plugin.SearchProviderEntry {
	return nil
}
func (b *fakeFavoriteBridge) SearchQuery(_ context.Context, _ string) ([]plugin.SearchHit, error) {
	return nil, nil
}

func newFavoritePluginService(t *testing.T) (service.FavoriteService, repository.FavoriteRepository) {
	t.Helper()
	db := testutil.NewTestDB(t)
	favRepo := repository.NewFavoriteRepository(db)
	settingsRepo := repository.NewSettingsRepository(db)
	creds := service.NewSiteCredentialService(settingsRepo)
	svc := service.NewFavoriteService(favRepo, settingsRepo, creds, nil)
	return svc, favRepo
}

// 插件来源同步：条目投影带统计计数（Stats JSON），入库后可从仓储读回。
func TestFavoritePluginSource_SyncProjectStats(t *testing.T) {
	ctx := context.Background()
	svc, favRepo := newFavoritePluginService(t)
	bridge := &fakeFavoriteBridge{
		entries: []plugin.FavoriteSourceEntry{{
			PluginID: "ghstars",
			Desc:     plugin.FavoriteSourceDescriptor{ID: "stars", Label: "GitHub 星标"},
		}},
		pull: func(_ context.Context, sourceKey, _, _ string) (plugin.FavoriteList, error) {
			return plugin.FavoriteList{Items: []plugin.FavoriteItem{{
				ID:     "repo-1",
				Title:  "krss",
				URL:    "https://github.com/kue02/krss",
				Author: "kue02",
				Stats:  &plugin.FavoriteStats{HasStars: true, Stars: 128, Language: "Go"},
			}}, Done: true}, nil
		},
	}
	service.SetPluginExtensionBridge(bridge)
	t.Cleanup(func() { service.SetPluginExtensionBridge(nil) })

	results, err := svc.Sync(ctx, "ghstars.stars")
	require.NoError(t, err)
	require.Len(t, results, 1)
	require.Empty(t, results[0].Error)
	require.Equal(t, 1, results[0].Added)

	list, _, err := favRepo.List(ctx, repository.FavoriteListParams{Source: "ghstars.stars"})
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Equal(t, "repo-1", list[0].SourceItemID)
	require.Contains(t, list[0].Stats, "128")
	require.Contains(t, list[0].Stats, "Go")
}

// 插件公开主页：经桥接解析输入后落库，列表能读到账号。
func TestFavoritePluginSource_PublicAccountProxy(t *testing.T) {
	ctx := context.Background()
	svc, _ := newFavoritePluginService(t)
	bridge := &fakeFavoriteBridge{
		entries: []plugin.FavoriteSourceEntry{{
			PluginID: "xfavorites",
			Desc:     plugin.FavoriteSourceDescriptor{ID: "x", Label: "X", SupportsPublicAccounts: true},
		}},
		parsePub: func(_ context.Context, _, input, label string) (plugin.FavoritePublicAccountSpec, error) {
			return plugin.FavoritePublicAccountSpec{
				ID: "pub_x_alice", Source: "xfavorites.x", Input: input, Label: label,
				Name: "alice", Avatar: "https://example.com/a.png", UID: "alice",
				Routes: []string{"/x/user/alice"},
			}, nil
		},
	}
	service.SetPluginExtensionBridge(bridge)
	t.Cleanup(func() { service.SetPluginExtensionBridge(nil) })

	account, err := svc.AddPublicAccount(ctx, "xfavorites.x", "https://x.com/alice", "爱丽丝")
	require.NoError(t, err)
	require.Equal(t, "pub_x_alice", account.ID)
	require.Equal(t, "alice", account.Name)

	accounts, err := svc.ListPublicAccounts(ctx)
	require.NoError(t, err)
	require.Len(t, accounts, 1)
	require.Equal(t, "pub_x_alice", accounts[0].ID)
}

// 插件来源正文解析：桥接返回的正文 / 音频直接进详情结果。
func TestFavoritePluginSource_ContentDispatch(t *testing.T) {
	ctx := context.Background()
	svc, favRepo := newFavoritePluginService(t)
	bridge := &fakeFavoriteBridge{
		entries: []plugin.FavoriteSourceEntry{{
			PluginID: "ghstars",
			Desc:     plugin.FavoriteSourceDescriptor{ID: "stars", Label: "GitHub 星标"},
		}},
		pull: func(_ context.Context, sourceKey, _, _ string) (plugin.FavoriteList, error) {
			return plugin.FavoriteList{Items: []plugin.FavoriteItem{{
				ID: "repo-1", Title: "krss", URL: "https://github.com/kue02/krss",
			}}, Done: true}, nil
		},
		content: func(_ context.Context, _, _, itemID, _ string) (plugin.FavoriteContent, error) {
			return plugin.FavoriteContent{Content: "<p>仓库 README</p>"}, nil
		},
	}
	service.SetPluginExtensionBridge(bridge)
	t.Cleanup(func() { service.SetPluginExtensionBridge(nil) })

	_, err := svc.Sync(ctx, "ghstars.stars")
	require.NoError(t, err)
	list, _, err := favRepo.List(ctx, repository.FavoriteListParams{Source: "ghstars.stars"})
	require.NoError(t, err)
	require.Len(t, list, 1)

	content, err := svc.ResolveContent(ctx, list[0].ID)
	require.NoError(t, err)
	require.Equal(t, "<p>仓库 README</p>", content.Content)
}
