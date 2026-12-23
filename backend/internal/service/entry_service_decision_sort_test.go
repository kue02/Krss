package service_test

import (
	"context"
	"testing"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
)

// TestEntryService_ListByView_SortDecision 视图路径：sort=decision 时内存按判定口径排序
// （未判定最后，want 降序，再 published_at DESC / id DESC），Count 不受影响。
func TestEntryService_ListByView_SortDecision(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	decisionRepo := repository.NewEntryAIDecisionRepository(fixture.db)

	feed := fixture.seedFeed(t, "判定源", "article")
	old := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mid := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	newest := time.Date(2026, 1, 3, 0, 0, 0, 0, time.UTC)

	eHigh := fixture.seedEntry(t, feed.ID, "dh", "判定-高", &old)
	eMid := fixture.seedEntry(t, feed.ID, "dm", "判定-中", &mid)
	eNone := fixture.seedEntry(t, feed.ID, "dn", "判定-无", &newest)

	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eHigh.ID, Want: 0.9, Model: "m"}))
	require.NoError(t, decisionRepo.Save(ctx, model.EntryAIDecision{EntryID: eMid.ID, Want: 0.6, Model: "m"}))

	view := fixture.create(t, service.FilterWriteParams{
		Name:       "判定视图",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeAll,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "判定"}},
	})

	svc := newEntryServiceForViews(fixture).WithReadingDecision(decisionRepo)

	// sort=decision：未判定排最后，want 高的在前。
	got, err := svc.List(ctx, service.EntryListParams{ViewID: &view.ID, Sort: "decision", Limit: 10})
	require.NoError(t, err)
	require.Len(t, got, 3)
	require.Equal(t, []int64{eHigh.ID, eMid.ID, eNone.ID}, []int64{got[0].ID, got[1].ID, got[2].ID})

	// 空 sort：保持现状按 published_at DESC（eNone 最新在前）。
	got, err = svc.List(ctx, service.EntryListParams{ViewID: &view.ID, Limit: 10})
	require.NoError(t, err)
	require.Len(t, got, 3)
	require.Equal(t, []int64{eNone.ID, eMid.ID, eHigh.ID}, []int64{got[0].ID, got[1].ID, got[2].ID})
}
