package repository_test

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func newShareRepo(t *testing.T) (repository.ShareLinkRepository, *sql.DB) {
	t.Helper()
	db := testutil.NewTestDB(t)
	return repository.NewShareLinkRepository(db), db
}

func TestShareLinkRepository_CreateGetByTokenRoundTrip(t *testing.T) {
	ctx := context.Background()
	repo, _ := newShareRepo(t)
	expires := time.Now().Add(24 * time.Hour).UTC()

	link, err := repo.Create(ctx, model.ShareLink{
		Token:      "token-round-trip",
		TargetType: model.ShareTargetFeeds,
		TargetKey:  "",
		FeedIDs:    []int64{11, 22, 33},
		WebEnabled: true,
		ExpiresAt:  &expires,
	})
	require.NoError(t, err)
	require.NotZero(t, link.ID)

	got, err := repo.GetByToken(ctx, "token-round-trip")
	require.NoError(t, err)
	require.Equal(t, link.ID, got.ID)
	require.Equal(t, model.ShareTargetFeeds, got.TargetType)
	require.Equal(t, int64(0), got.TargetID)
	require.Equal(t, "", got.TargetKey)
	require.Equal(t, []int64{11, 22, 33}, got.FeedIDs)
	require.True(t, got.WebEnabled)
	require.NotNil(t, got.ExpiresAt)
	require.True(t, expires.Equal(*got.ExpiresAt))

	byID, err := repo.GetByID(ctx, link.ID)
	require.NoError(t, err)
	require.Equal(t, got.Token, byID.Token)
}

func TestShareLinkRepository_GetByTokenMissing(t *testing.T) {
	ctx := context.Background()
	repo, _ := newShareRepo(t)

	_, err := repo.GetByToken(ctx, "no-such-token")
	require.ErrorIs(t, err, repository.ErrNotFound)

	_, err = repo.GetByID(ctx, 99999)
	require.ErrorIs(t, err, repository.ErrNotFound)
}

func TestShareLinkRepository_ListOrderAndDelete(t *testing.T) {
	ctx := context.Background()
	repo, _ := newShareRepo(t)

	first, err := repo.Create(ctx, model.ShareLink{
		Token: "token-first", TargetType: model.ShareTargetFolder, TargetID: 1,
	})
	require.NoError(t, err)
	second, err := repo.Create(ctx, model.ShareLink{
		Token: "token-second", TargetType: model.ShareTargetSmartFolder, TargetID: 2,
	})
	require.NoError(t, err)

	list, err := repo.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 2)
	// 创建时间倒序：second 在前。
	require.Equal(t, second.ID, list[0].ID)
	require.Equal(t, first.ID, list[1].ID)

	require.NoError(t, repo.Delete(ctx, second.ID))
	list, err = repo.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Equal(t, first.ID, list[0].ID)

	// 重复删除返回 ErrNotFound。
	require.ErrorIs(t, repo.Delete(ctx, second.ID), repository.ErrNotFound)
}

func TestShareLinkRepository_NilExpiryAndWebDisabled(t *testing.T) {
	ctx := context.Background()
	repo, _ := newShareRepo(t)

	_, err := repo.Create(ctx, model.ShareLink{
		Token:      "token-no-expiry",
		TargetType: model.ShareTargetView,
		TargetKey:  model.ShareViewKeyArticle,
		TargetID:   7,
		WebEnabled: false,
	})
	require.NoError(t, err)

	got, err := repo.GetByToken(ctx, "token-no-expiry")
	require.NoError(t, err)
	require.Nil(t, got.ExpiresAt)
	require.False(t, got.WebEnabled)
	require.Equal(t, model.ShareViewKeyArticle, got.TargetKey)
	require.Nil(t, got.FeedIDs)
}

// TestShareLinkRepository_LegacyRowDefaults 旧行（迁移 82 前写入、无 target_key/feed_ids）
// 能按列默认值读出，不报错；新列取空串 / nil。
func TestShareLinkRepository_LegacyRowDefaults(t *testing.T) {
	ctx := context.Background()
	repo, db := newShareRepo(t)

	_, err := db.ExecContext(ctx, `
		INSERT INTO share_links (id, token, target_type, target_id, web_enabled, expires_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, 9001, "token-legacy", "folder", 5, 1, nil, "2026-12-28T00:00:00Z", "2026-12-28T00:00:00Z")
	require.NoError(t, err)

	got, err := repo.GetByToken(ctx, "token-legacy")
	require.NoError(t, err)
	require.Equal(t, "", got.TargetKey)
	require.Nil(t, got.FeedIDs)
	require.Equal(t, model.ShareTargetFolder, got.TargetType)
	require.Equal(t, int64(5), got.TargetID)
}

// TestShareLinkRepository_InvalidFeedIDsJSON 库里残留非法 feed_ids JSON 时，scan 报错而不是静默吞掉。
func TestShareLinkRepository_InvalidFeedIDsJSON(t *testing.T) {
	ctx := context.Background()
	repo, db := newShareRepo(t)

	_, err := db.ExecContext(ctx, `
		INSERT INTO share_links (id, token, target_type, target_id, target_key, feed_ids, web_enabled, expires_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, 9002, "token-bad-json", "feeds", 0, "", "not-a-json-array", 1, nil, "2026-12-28T00:00:00Z", "2026-12-28T00:00:00Z")
	require.NoError(t, err)

	_, err = repo.GetByToken(ctx, "token-bad-json")
	require.Error(t, err)
}
