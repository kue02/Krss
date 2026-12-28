package repository_test

import (
	"context"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func newShareRepo(t *testing.T) repository.ShareLinkRepository {
	t.Helper()
	db := testutil.NewTestDB(t)
	return repository.NewShareLinkRepository(db)
}

func TestShareLinkRepository_CreateGetByTokenRoundTrip(t *testing.T) {
	ctx := context.Background()
	repo := newShareRepo(t)
	expires := time.Now().Add(24 * time.Hour).UTC()

	link, err := repo.Create(ctx, model.ShareLink{
		Token:      "token-round-trip",
		TargetType: model.ShareTargetFolder,
		TargetID:   42,
		WebEnabled: true,
		ExpiresAt:  &expires,
	})
	require.NoError(t, err)
	require.NotZero(t, link.ID)

	got, err := repo.GetByToken(ctx, "token-round-trip")
	require.NoError(t, err)
	require.Equal(t, link.ID, got.ID)
	require.Equal(t, model.ShareTargetFolder, got.TargetType)
	require.Equal(t, int64(42), got.TargetID)
	require.True(t, got.WebEnabled)
	require.NotNil(t, got.ExpiresAt)
	require.True(t, expires.Equal(*got.ExpiresAt))

	byID, err := repo.GetByID(ctx, link.ID)
	require.NoError(t, err)
	require.Equal(t, got.Token, byID.Token)
}

func TestShareLinkRepository_GetByTokenMissing(t *testing.T) {
	ctx := context.Background()
	repo := newShareRepo(t)

	_, err := repo.GetByToken(ctx, "no-such-token")
	require.ErrorIs(t, err, repository.ErrNotFound)

	_, err = repo.GetByID(ctx, 99999)
	require.ErrorIs(t, err, repository.ErrNotFound)
}

func TestShareLinkRepository_ListOrderAndDelete(t *testing.T) {
	ctx := context.Background()
	repo := newShareRepo(t)

	first, err := repo.Create(ctx, model.ShareLink{
		Token: "token-first", TargetType: model.ShareTargetFolder, TargetID: 1,
	})
	require.NoError(t, err)
	second, err := repo.Create(ctx, model.ShareLink{
		Token: "token-second", TargetType: model.ShareTargetView, TargetID: 2,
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
	repo := newShareRepo(t)

	_, err := repo.Create(ctx, model.ShareLink{
		Token:      "token-no-expiry",
		TargetType: model.ShareTargetView,
		TargetID:   7,
		WebEnabled: false,
	})
	require.NoError(t, err)

	got, err := repo.GetByToken(ctx, "token-no-expiry")
	require.NoError(t, err)
	require.Nil(t, got.ExpiresAt)
	require.False(t, got.WebEnabled)
}
