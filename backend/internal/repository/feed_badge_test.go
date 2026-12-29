package repository_test

import (
	"context"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func TestFeedRepository_IconBadgeFieldsRoundTrip(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewFeedRepository(db)
	ctx := context.Background()

	created, err := repo.Create(ctx, model.Feed{Title: "Badge Feed", URL: "https://example.com/badge.xml"})
	require.NoError(t, err)
	require.Nil(t, created.IconBadgeOverrides)
	require.Empty(t, created.PluginBadges)

	enabled := false
	scope := model.FeedBadgeScopeBoth
	require.NoError(t, repo.UpdateIconBadgeOverrides(ctx, created.ID, &model.FeedIconBadgeOverrides{
		Enabled:    &enabled,
		Scope:      &scope,
		Visibility: map[string]string{"view": model.FeedBadgeVisibilityHide},
	}))
	require.NoError(t, repo.UpdatePluginBadges(ctx, created.ID, []string{"gh:repo", "gh:repo", ""}))
	states := map[string]model.FeedBadgeState{
		"gh:repo":       {Label: "仓库有更新", Description: "刚刚推送了代码", Revision: "r1", ChangedAt: "2026-12-29T12:00:00Z"},
		"sync:miniflux": {ChangedAt: "2026-12-29T12:01:00Z"},
	}
	require.NoError(t, repo.UpdateBadgeStates(ctx, created.ID, states))

	got, err := repo.GetByID(ctx, created.ID)
	require.NoError(t, err)
	require.NotNil(t, got.IconBadgeOverrides)
	require.NotNil(t, got.IconBadgeOverrides.Enabled)
	require.False(t, *got.IconBadgeOverrides.Enabled)
	require.NotNil(t, got.IconBadgeOverrides.Scope)
	require.Equal(t, model.FeedBadgeScopeBoth, *got.IconBadgeOverrides.Scope)
	require.Equal(t, map[string]string{"view": model.FeedBadgeVisibilityHide}, got.IconBadgeOverrides.Visibility)
	require.Equal(t, []string{"gh:repo"}, got.PluginBadges)
	require.Equal(t, states, got.BadgeStates)

	// 列表查询同样带出列
	list, err := repo.List(ctx, nil)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Equal(t, []string{"gh:repo"}, list[0].PluginBadges)
	require.Equal(t, states, list[0].BadgeStates)

	// nil 覆盖 / 空徽标列表 = 清除
	require.NoError(t, repo.UpdateIconBadgeOverrides(ctx, created.ID, nil))
	require.NoError(t, repo.UpdatePluginBadges(ctx, created.ID, nil))
	require.NoError(t, repo.UpdateBadgeStates(ctx, created.ID, nil))
	got, err = repo.GetByID(ctx, created.ID)
	require.NoError(t, err)
	require.Nil(t, got.IconBadgeOverrides)
	require.Empty(t, got.PluginBadges)
	require.Empty(t, got.BadgeStates)
}
