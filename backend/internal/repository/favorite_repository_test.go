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
