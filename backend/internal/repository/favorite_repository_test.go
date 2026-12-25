package repository_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func TestFavoriteRepository_DeleteMissingForAccountOnlyDeletesTargetOwned(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	repo := repository.NewFavoriteRepository(db)
	now := time.Now().UTC()

	require.NoError(t, repo.UpsertMany(ctx, []model.Favorite{
		{Source: "bilibili", SourceItemID: "only_acc1", Title: "A", URL: "https://example.com/a", SavedAt: now},
		{Source: "bilibili", SourceItemID: "shared", Title: "B", URL: "https://example.com/b", SavedAt: now},
		{Source: "bilibili", SourceItemID: "only_acc2", Title: "C", URL: "https://example.com/c", SavedAt: now},
		{Source: "bilibili", SourceItemID: "unlinked", Title: "D", URL: "https://example.com/d", SavedAt: now},
		{Source: "bilibili", SourceItemID: "kept_acc1", Title: "E", URL: "https://example.com/e", SavedAt: now},
	}))
	require.NoError(t, repo.SyncAccountLinks(ctx, "bilibili", []string{"acc1", "acc2"}, map[string][]string{
		"only_acc1": {"acc1"},
		"shared":    {"acc1", "acc2"},
		"only_acc2": {"acc2"},
		"kept_acc1": {"acc1"},
	}))

	removed, err := repo.DeleteMissingForAccount(ctx, "bilibili", "acc1", []string{"kept_acc1"})
	require.NoError(t, err)
	require.Equal(t, int64(1), removed, "只应删除仅属于 acc1 且本次未抓到的条目")

	_, total, err := repo.List(ctx, repository.FavoriteListParams{Source: "bilibili", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, int64(4), total)

	items, _, err := repo.List(ctx, repository.FavoriteListParams{Source: "bilibili", Limit: 20})
	require.NoError(t, err)
	got := map[string]bool{}
	for _, item := range items {
		got[item.SourceItemID] = true
	}
	require.False(t, got["only_acc1"])
	require.True(t, got["shared"], "其他账号也关联的条目不能删")
	require.True(t, got["only_acc2"], "只属于其他账号的条目不能删")
	require.True(t, got["unlinked"], "没有任何账号关联的历史/遗留条目不删")
	require.True(t, got["kept_acc1"])
}

func TestFavoriteRepository_PruneLegacyPublicOutOfScope(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	repo := repository.NewFavoriteRepository(db)
	now := time.Now().UTC()

	require.NoError(t, repo.UpsertMany(ctx, []model.Favorite{
		{Source: "bilibili", SourceItemID: "public:bilibili:like:BV1", Folder: "公开点赞", Title: "旧点赞", URL: "https://example.com/like1", SavedAt: now},
		{Source: "bilibili", SourceItemID: "public:bilibili:fav:BV2", Folder: "猫猫", Title: "正常收藏", URL: "https://example.com/fav", SavedAt: now},
		{Source: "bilibili", SourceItemID: "legacy-id-without-prefix", Folder: "公开点赞", Title: "旧文件夹", URL: "https://example.com/like2", SavedAt: now},
		{Source: "bilibili", SourceItemID: "public:bilibili:like:shared", Folder: "公开点赞", Title: "与登录账号共享", URL: "https://example.com/shared", SavedAt: now},
		{Source: "zhihu", SourceItemID: "public:zhihu:answer:1", Folder: "公开动态", Title: "旧知乎动态", URL: "https://example.com/zhihu", SavedAt: now},
	}))
	require.NoError(t, repo.SyncAccountLinks(ctx, "bilibili", []string{"pub1", "cookie1"}, map[string][]string{
		"public:bilibili:like:BV1":    {"pub1"},
		"public:bilibili:fav:BV2":     {"pub1"},
		"legacy-id-without-prefix":    {"pub1"},
		"public:bilibili:like:shared": {"pub1", "cookie1"},
	}))
	require.NoError(t, repo.SyncAccountLinks(ctx, "zhihu", []string{"pubz"}, map[string][]string{
		"public:zhihu:answer:1": {"pubz"},
	}))

	removed, err := repo.PruneLegacyPublicOutOfScope(ctx, "bilibili", "pub1", []string{"公开点赞"}, "public:bilibili:like:")
	require.NoError(t, err)
	require.Equal(t, int64(2), removed, "只删公开账号独有的旧公开点赞（含旧 ID 前缀兜底），共享与正常收藏不动")

	removed, err = repo.PruneLegacyPublicOutOfScope(ctx, "bilibili", "pub1", []string{"公开点赞"}, "public:bilibili:like:")
	require.NoError(t, err)
	require.Zero(t, removed, "重复清理应幂等")

	removed, err = repo.PruneLegacyPublicOutOfScope(ctx, "zhihu", "pubz", []string{"公开动态"}, "")
	require.NoError(t, err)
	require.Equal(t, int64(1), removed)

	items, total, err := repo.List(ctx, repository.FavoriteListParams{Source: "bilibili", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, int64(2), total)
	got := map[string]bool{}
	for _, item := range items {
		got[item.SourceItemID] = true
	}
	require.True(t, got["public:bilibili:fav:BV2"])
	require.True(t, got["public:bilibili:like:shared"], "与其他账号共享的条目不能删")
	require.False(t, got["public:bilibili:like:BV1"])
	require.False(t, got["legacy-id-without-prefix"])

	_, zhihuTotal, err := repo.List(ctx, repository.FavoriteListParams{Source: "zhihu", Limit: 20})
	require.NoError(t, err)
	require.Zero(t, zhihuTotal)
}

func TestFavoriteRepository_ListURLIndexPrefersCookieItem(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	repo := repository.NewFavoriteRepository(db)
	now := time.Now().UTC()
	sameURL := "https://www.bilibili.com/video/BV1aa411c7mA"

	require.NoError(t, repo.UpsertMany(ctx, []model.Favorite{
		{Source: "bilibili", SourceItemID: "public:bilibili:fav:999:2:1001", Title: "公开", URL: sameURL, SavedAt: now},
		{Source: "bilibili", SourceItemID: "123:2:1001", Title: "Cookie", URL: sameURL, SavedAt: now},
	}))

	index, err := repo.ListURLIndex(ctx, "bilibili")
	require.NoError(t, err)
	require.Equal(t, "123:2:1001", index[sameURL])
}

func TestFavoriteRepository_FolderFilterAndFacetsAreSiteBound(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	repo := repository.NewFavoriteRepository(db)
	now := time.Now().UTC()

	require.NoError(t, repo.UpsertMany(ctx, []model.Favorite{
		{Source: "bilibili", SourceItemID: "b1", Title: "B1", URL: "https://example.com/b1", Folder: "猫猫", SavedAt: now},
		{Source: "bilibili", SourceItemID: "b2", Title: "B2", URL: "https://example.com/b2", Folder: "猫猫", SavedAt: now},
		{Source: "bilibili", SourceItemID: "b3", Title: "B3", URL: "https://example.com/b3", Folder: "F1", SavedAt: now},
		{Source: "zhihu", SourceItemID: "z1", Title: "Z1", URL: "https://example.com/z1", Folder: "猫猫", SavedAt: now},
		{Source: "zhihu", SourceItemID: "z2", Title: "Z2", URL: "https://example.com/z2", Folder: "赞同的回答", SavedAt: now},
		{Source: "x", SourceItemID: "x1", Title: "X1", URL: "https://example.com/x1", Folder: "", SavedAt: now},
	}))
	require.NoError(t, repo.SyncAccountLinks(ctx, "bilibili", []string{"acc1"}, map[string][]string{
		"b1": {"acc1"},
		"b2": {"acc1"},
	}))

	// 收藏夹筛选必须和来源一起生效：B站「猫猫」不能把知乎同名收藏夹带出来。
	items, total, err := repo.List(ctx, repository.FavoriteListParams{Source: "bilibili", Folder: "猫猫", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, int64(2), total)
	for _, item := range items {
		require.Equal(t, "bilibili", item.Source)
		require.Equal(t, "猫猫", item.Folder)
	}

	// 收藏夹分组计数：同名收藏夹按来源分开；空收藏夹不出现。
	folders, err := repo.ListFolders(ctx, "", "")
	require.NoError(t, err)
	require.ElementsMatch(t, []repository.FavoriteFolderCount{
		{Source: "bilibili", Folder: "猫猫", Count: 2},
		{Source: "bilibili", Folder: "F1", Count: 1},
		{Source: "zhihu", Folder: "猫猫", Count: 1},
		{Source: "zhihu", Folder: "赞同的回答", Count: 1},
	}, folders)

	bySource, err := repo.ListFolders(ctx, "bilibili", "")
	require.NoError(t, err)
	require.ElementsMatch(t, []repository.FavoriteFolderCount{
		{Source: "bilibili", Folder: "猫猫", Count: 2},
		{Source: "bilibili", Folder: "F1", Count: 1},
	}, bySource)

	byAccount, err := repo.ListFolders(ctx, "bilibili", "acc1")
	require.NoError(t, err)
	require.Equal(t, []repository.FavoriteFolderCount{{Source: "bilibili", Folder: "猫猫", Count: 2}}, byAccount)
}

func TestFavoriteRepository_DeleteScopesCleansScopeItemLinks(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	repo := repository.NewFavoriteRepository(db)
	now := time.Now().UTC()

	require.NoError(t, repo.UpsertMany(ctx, []model.Favorite{{
		Source: "bilibili", SourceItemID: "scope-item-1", Title: "A",
		URL: "https://example.com/scope-item-1", SavedAt: now,
	}}))
	saved, err := repo.UpsertScope(ctx, model.FavoriteScope{
		ScopeKey: "ck|bilibili_folder|folder:101", Source: "bilibili", AccountKey: "ck",
		Kind: model.FavoriteScopeKindBilibiliFolder, ExternalKey: "folder:101",
		Folder: "学习", Title: "学习", Total: 1, Loaded: 1, UpdatedAt: now,
	})
	require.NoError(t, err)
	require.NoError(t, repo.AddScopeLinks(ctx, "bilibili", saved.ScopeKey, []string{"scope-item-1"}))
	require.NoError(t, repo.DeleteScopes(ctx, []int64{saved.ID}))

	var links int
	require.NoError(t, db.QueryRow(`SELECT COUNT(*) FROM favorite_scope_items WHERE scope_key = ?`, saved.ScopeKey).Scan(&links))
	require.Zero(t, links, "删除范围时同步清理归属表，避免悬挂归属保护条目")
}
