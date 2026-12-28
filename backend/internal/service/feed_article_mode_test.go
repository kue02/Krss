package service_test

import (
	"context"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// TestFeedService_UpdateAIOverrides_ArticleMode 覆盖迁移 88：三态正文打开方式
// （reader / rss / site）持久化、清空覆盖，以及旧 readerMode 兼容列同步。
func TestFeedService_UpdateAIOverrides_ArticleMode(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewFeedRepository(db)
	svc := service.NewFeedService(repo, nil, nil, nil, nil, nil, nil, nil)
	ctx := context.Background()
	id := testutil.SeedFeed(t, db, model.Feed{Title: "Mode Feed", URL: "https://example.com/mode"})

	for _, mode := range []string{model.ArticleModeReader, model.ArticleModeRSS, model.ArticleModeSite} {
		updated, err := svc.UpdateAIOverrides(ctx, id, service.KeepTriState(), service.KeepTriState(), service.SetTriStateString(mode), service.KeepTriState(), service.KeepTriState())
		require.NoError(t, err)
		require.NotNil(t, updated.ArticleMode)
		require.Equal(t, mode, *updated.ArticleMode)
		require.NotNil(t, updated.ReaderMode)
		require.Equal(t, mode == model.ArticleModeReader, *updated.ReaderMode)

		persisted, err := repo.GetByID(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, persisted.ArticleMode)
		require.Equal(t, mode, *persisted.ArticleMode)
		require.NotNil(t, persisted.ReaderMode)
		require.Equal(t, mode == model.ArticleModeReader, *persisted.ReaderMode)
	}

	// 清空覆盖（跟随全局）：两列一起清空，不残留 site/rss
	cleared, err := svc.UpdateAIOverrides(ctx, id, service.KeepTriState(), service.KeepTriState(), service.ClearTriStateString(), service.KeepTriState(), service.KeepTriState())
	require.NoError(t, err)
	require.Nil(t, cleared.ArticleMode)
	require.Nil(t, cleared.ReaderMode)
	persisted, err := repo.GetByID(ctx, id)
	require.NoError(t, err)
	require.Nil(t, persisted.ArticleMode)
	require.Nil(t, persisted.ReaderMode)

	// Keep 不清空已有值；非法值拒绝
	_, err = svc.UpdateAIOverrides(ctx, id, service.KeepTriState(), service.KeepTriState(), service.SetTriStateString(model.ArticleModeSite), service.KeepTriState(), service.KeepTriState())
	require.NoError(t, err)
	kept, err := svc.UpdateAIOverrides(ctx, id, service.KeepTriState(), service.KeepTriState(), service.KeepTriStateString(), service.KeepTriState(), service.KeepTriState())
	require.NoError(t, err)
	require.NotNil(t, kept.ArticleMode)
	require.Equal(t, model.ArticleModeSite, *kept.ArticleMode)

	_, err = svc.UpdateAIOverrides(ctx, id, service.KeepTriState(), service.KeepTriState(), service.SetTriStateString("bogus"), service.KeepTriState(), service.KeepTriState())
	require.ErrorIs(t, err, service.ErrInvalid)
}
