package repository_test

import (
	"context"
	"testing"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"

	"github.com/stretchr/testify/require"
)

// sort=decision 仓储排序：want 降序，未判定最后；want 并列再按 published_at DESC, id DESC。
func TestEntryRepository_ListSortDecision(t *testing.T) {
	db := testutil.NewTestDB(t)
	entryRepo := repository.NewEntryRepository(db)
	decisionRepo := repository.NewEntryAIDecisionRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	old := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mid := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	newest := time.Date(2026, 1, 3, 0, 0, 0, 0, time.UTC)

	eHigh := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("high"), PublishedAt: &old})
	eMid := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("mid"), PublishedAt: &mid})
	eLow := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("low"), PublishedAt: &newest})
	eUndecided := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("none"), PublishedAt: &mid})

	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eHigh, Want: 0.9, Model: "m"}))
	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eMid, Want: 0.6, Model: "m"}))
	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eLow, Want: 0.3, Model: "m"}))

	entries, err := entryRepo.List(ctx, repository.EntryListFilter{Sort: "decision", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, []int64{eHigh, eMid, eLow, eUndecided}, idsOf(entries),
		"want 降序；未判定排最后")

	// 空 sort 保持现状：published_at DESC, id DESC（不按 want）。
	entries, err = entryRepo.List(ctx, repository.EntryListFilter{Limit: 20})
	require.NoError(t, err)
	require.Equal(t, []int64{eLow, eUndecided, eMid, eHigh}, idsOf(entries),
		"空 sort 退回按最新排序")
}

// want 并列时按 published_at DESC, id DESC 回退。
func TestEntryRepository_ListSortDecision_Tiebreak(t *testing.T) {
	db := testutil.NewTestDB(t)
	entryRepo := repository.NewEntryRepository(db)
	decisionRepo := repository.NewEntryAIDecisionRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	older := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	newer := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)

	// 同 want=0.7：newer 发布更晚，应排在 older 前面。
	eOlder := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("older"), PublishedAt: &older})
	eNewer := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: strPtr("newer"), PublishedAt: &newer})
	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eOlder, Want: 0.7, Model: "m"}))
	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eNewer, Want: 0.7, Model: "m"}))

	entries, err := entryRepo.List(ctx, repository.EntryListFilter{Sort: "decision", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, []int64{eNewer, eOlder}, idsOf(entries), "want 并列按 published_at DESC")
}

func idsOf(entries []model.Entry) []int64 {
	ids := make([]int64, len(entries))
	for i, e := range entries {
		ids[i] = e.ID
	}
	return ids
}
