package repository_test

import (
	"context"
	"testing"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"

	"github.com/stretchr/testify/require"
)

// TestEntryAIQualityRepository 黑盒覆盖 issue #12 质量打分仓储：
// Save 首次写入、Save 冲突覆盖、GetBatch 命中/去重/未落库条目缺省。
func TestEntryAIQualityRepository(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryAIQualityRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	entryID := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("hello"), Content: strPtr("world")})

	// 首次 Save
	err := repo.Save(ctx, model.EntryAIQuality{
		EntryID:       entryID,
		Quality:       75,
		Category:      "评测",
		IsAd:          false,
		AdProb:        0.12,
		IsClickbait:   true,
		ClickbaitProb: 0.83,
		Confidence:    0.9,
		Model:         "jev-latest",
		ProviderName:  "typesafe",
		Details:       `{"reason":"ok"}`,
	})
	require.NoError(t, err)

	got, err := repo.GetBatch(ctx, []int64{entryID})
	require.NoError(t, err)
	require.Len(t, got, 1)
	q := got[entryID]
	require.Equal(t, 75, q.Quality)
	require.Equal(t, "评测", q.Category)
	require.False(t, q.IsAd)
	require.InDelta(t, 0.12, q.AdProb, 1e-9)
	require.True(t, q.IsClickbait)
	require.InDelta(t, 0.83, q.ClickbaitProb, 1e-9)
	require.InDelta(t, 0.9, q.Confidence, 1e-9)
	require.Equal(t, "jev-latest", q.Model)
	require.Equal(t, "typesafe", q.ProviderName)
	require.Equal(t, `{"reason":"ok"}`, q.Details)
	require.False(t, q.UpdatedAt.IsZero())

	// 冲突覆盖：同一 entry_id 再写，应该是更新而不是第二条
	err = repo.Save(ctx, model.EntryAIQuality{
		EntryID:      entryID,
		Quality:      40,
		Category:     "推广软文",
		IsAd:         true,
		AdProb:       0.97,
		Model:        "gpt-4o-mini",
		ProviderName: "openai",
	})
	require.NoError(t, err)
	got, err = repo.GetBatch(ctx, []int64{entryID})
	require.NoError(t, err)
	require.Len(t, got, 1)
	q = got[entryID]
	require.Equal(t, 40, q.Quality)
	require.Equal(t, "推广软文", q.Category)
	require.True(t, q.IsAd)
	require.InDelta(t, 0.97, q.AdProb, 1e-9)

	// 去重 + 未落库条目：结果里只有已落库的 entryID
	otherID := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID})
	got, err = repo.GetBatch(ctx, []int64{entryID, entryID, otherID})
	require.NoError(t, err)
	require.Len(t, got, 1)
	_, ok := got[entryID]
	require.True(t, ok)

	// 空入参直接返回空 map，不报错
	empty, err := repo.GetBatch(ctx, nil)
	require.NoError(t, err)
	require.Empty(t, empty)
}

func strPtr(s string) *string { return &s }
