package service_test

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/service"
	"krss/backend/pkg/network"

	"github.com/stretchr/testify/require"
)

// fakeQualityAI 是 qualityJudgeAI 的黑盒替身：可控睡眠、记录调用次数，返回固定分。
type fakeQualityAI struct {
	sleep time.Duration
	calls int32
	score *service.QualityScore
	ready bool
}

func (f *fakeQualityAI) QualitySceneReady(context.Context) bool { return f.ready }

func (f *fakeQualityAI) JudgeQuality(ctx context.Context, _, _ string) (*service.QualityScore, error) {
	atomic.AddInt32(&f.calls, 1)
	if f.sleep > 0 {
		select {
		case <-time.After(f.sleep):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return f.score, nil
}

type fakeQualitySettings struct{ auto bool }

func (f fakeQualitySettings) GetAISettings(context.Context) (*service.AISettings, error) {
	return &service.AISettings{QualityAutoScore: f.auto}, nil
}

// waitQuality 轮询真实仓储直到出现打分或超时。
func waitQuality(t *testing.T, repo repository.EntryAIQualityRepository, id int64) model.EntryAIQuality {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		m, err := repo.GetBatch(context.Background(), []int64{id})
		require.NoError(t, err)
		if q, ok := m[id]; ok {
			return q
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("等待 entry %d 的打分超时", id)
	return model.EntryAIQuality{}
}

// 入库（feedService.Add）后应自动打分并落库。
func TestQualityAutoScorer_ScoresAfterFeedAdd(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	qualityRepo := repository.NewEntryAIQualityRepository(fixture.db)

	ai := &fakeQualityAI{ready: true, sleep: 30 * time.Millisecond, score: &service.QualityScore{Quality: 85, Category: "教程", IsAd: true}}
	scorer := service.NewQualityAutoScorer(ai, qualityRepo, fixture.entries, fakeQualitySettings{auto: true})

	client := &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(sampleRSS)), Header: make(http.Header), Request: req}, nil
	})}
	feedSvc := service.NewFeedService(
		fixture.feeds, repository.NewFolderRepository(fixture.db), fixture.entries,
		nil, nil, network.NewClientFactoryForTest(client), nil, nil,
	).WithQualityAutoScorer(scorer)

	feed, err := feedSvc.Add(ctx, "https://example.com/rss", nil, "", "article", false)
	require.NoError(t, err)

	entries, err := fixture.entries.List(ctx, repository.EntryListFilter{FeedID: &feed.ID, Limit: 10, IncludeMuted: true})
	require.NoError(t, err)
	require.Len(t, entries, 1, "sampleRSS 只有一条可入库条目")

	q := waitQuality(t, qualityRepo, entries[0].ID)
	require.Equal(t, 85, q.Quality)
	require.Equal(t, "教程", q.Category)
	require.True(t, q.IsAd)
}

// 自动打分必须异步不阻塞，且已有记录的去重跳过。
func TestQualityAutoScorer_DoesNotBlockAndDedupes(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	feed := fixture.seedFeed(t, "Feed", "article")
	e1 := fixture.seedEntry(t, feed.ID, "h1", "第一篇", timePtr(time.Now()))
	e2 := fixture.seedEntry(t, feed.ID, "h2", "第二篇", timePtr(time.Now()))

	qualityRepo := repository.NewEntryAIQualityRepository(fixture.db)
	// e1 预先打好分，应被去重跳过。
	require.NoError(t, qualityRepo.Save(ctx, model.EntryAIQuality{EntryID: e1.ID, Quality: 60, Category: "新闻资讯"}))

	ai := &fakeQualityAI{ready: true, sleep: 300 * time.Millisecond, score: &service.QualityScore{Quality: 90, Category: "教程"}}
	scorer := service.NewQualityAutoScorer(ai, qualityRepo, fixture.entries, fakeQualitySettings{auto: true})

	start := time.Now()
	scorer.ScoreNewEntriesAsync(ctx, feed.ID, []model.Entry{e1, e2})
	require.Less(t, time.Since(start), 100*time.Millisecond, "入库自动打分不能阻塞调用方")

	q2 := waitQuality(t, qualityRepo, e2.ID)
	require.Equal(t, 90, q2.Quality)
	require.Equal(t, int32(1), atomic.LoadInt32(&ai.calls), "已打分的条目应被跳过，只对 e2 调用一次")

	q1, err := qualityRepo.GetBatch(ctx, []int64{e1.ID})
	require.NoError(t, err)
	require.Equal(t, 60, q1[e1.ID].Quality, "已有记录不被覆盖")
}

// 开关关闭 / 场景不可用时完全不打分。
func TestQualityAutoScorer_SkipsWhenDisabled(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	feed := fixture.seedFeed(t, "Feed", "article")
	entry := fixture.seedEntry(t, feed.ID, "h1", "标题", timePtr(time.Now()))

	qualityRepo := repository.NewEntryAIQualityRepository(fixture.db)
	ai := &fakeQualityAI{ready: true, score: &service.QualityScore{Quality: 90}}
	scorer := service.NewQualityAutoScorer(ai, qualityRepo, fixture.entries, fakeQualitySettings{auto: false})

	scorer.ScoreNewEntriesAsync(ctx, feed.ID, []model.Entry{entry})
	time.Sleep(150 * time.Millisecond)

	require.Zero(t, atomic.LoadInt32(&ai.calls))
	m, err := qualityRepo.GetBatch(ctx, []int64{entry.ID})
	require.NoError(t, err)
	require.Empty(t, m)
}

func scoreCond(op, val string) []model.FilterCondition {
	return []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: op, Value: val}}
}

// 质量类过滤字段的求值：匹配 / 不匹配、未打分视为不命中。
func TestFilterFields_AIQuality_Match(t *testing.T) {
	now := time.Now()
	scored := service.EntryContext{QualityScored: true, QualityScore: 85, AICategory: "教程", AIIsAd: true, AIIsClickbait: false}
	unscored := service.EntryContext{}

	require.True(t, service.MatchConditions(scored, scoreCond(model.FilterOpGreaterThan, "75"), now, nil))
	require.True(t, service.MatchConditions(scored, scoreCond(model.FilterOpGreaterThanOrEqual, "85"), now, nil))
	require.False(t, service.MatchConditions(scored, scoreCond(model.FilterOpGreaterThan, "90"), now, nil))
	require.True(t, service.MatchConditions(scored, scoreCond(model.FilterOpLessThan, "90"), now, nil))
	require.True(t, service.MatchConditions(scored, scoreCond(model.FilterOpLessThanOrEqual, "85"), now, nil))
	require.True(t, service.MatchConditions(scored, scoreCond(model.FilterOpEqual, "85"), now, nil))
	require.False(t, service.MatchConditions(scored, scoreCond(model.FilterOpEqual, "84"), now, nil))
	require.False(t, service.MatchConditions(unscored, scoreCond(model.FilterOpGreaterThan, "0"), now, nil))

	cat := []model.FilterCondition{{Field: model.FilterFieldAICategory, Operator: model.FilterOpEqual, Value: "教程"}}
	require.True(t, service.MatchConditions(scored, cat, now, nil))
	require.False(t, service.MatchConditions(unscored, cat, now, nil))

	ad := []model.FilterCondition{{Field: model.FilterFieldAIIsAd, Operator: model.FilterOpEqual, Value: "true"}}
	require.True(t, service.MatchConditions(scored, ad, now, nil))
	cb := []model.FilterCondition{{Field: model.FilterFieldAIIsClickbait, Operator: model.FilterOpEqual, Value: "true"}}
	require.False(t, service.MatchConditions(scored, cb, now, nil))
	require.False(t, service.MatchConditions(unscored, ad, now, nil))
}

// 过滤条件校验：数值字段只接受数值比较符 + 数字值；数值符不能用于文本字段。
func TestValidateFilterParams_AIQuality(t *testing.T) {
	base := service.FilterWriteParams{
		Name:       "高质量",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeAll,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: model.FilterOpGreaterThanOrEqual, Value: "75"}},
	}
	require.NoError(t, service.ValidateFilterParams(base))

	bad := base
	bad.Conditions = []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: model.FilterOpContains, Value: "75"}}
	require.ErrorIs(t, service.ValidateFilterParams(bad), service.ErrInvalidFilter)

	bad2 := base
	bad2.Conditions = []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpGreaterThan, Value: "75"}}
	require.ErrorIs(t, service.ValidateFilterParams(bad2), service.ErrInvalidFilter)

	bad3 := base
	bad3.Conditions = []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: model.FilterOpGreaterThanOrEqual, Value: "高"}}
	require.ErrorIs(t, service.ValidateFilterParams(bad3), service.ErrInvalidFilter)
}

// 视图（筛选项）落地求值：entryService 按 ai_quality_score 过滤，未打分不命中。
func TestEntryService_ViewWithAIQualityField(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	feed := fixture.seedFeed(t, "Feed", "article")
	e1 := fixture.seedEntry(t, feed.ID, "h1", "好文", timePtr(time.Now()))
	e2 := fixture.seedEntry(t, feed.ID, "h2", "水文", timePtr(time.Now()))

	qualityRepo := repository.NewEntryAIQualityRepository(fixture.db)
	require.NoError(t, qualityRepo.Save(ctx, model.EntryAIQuality{EntryID: e1.ID, Quality: 90, Category: "教程"}))
	require.NoError(t, qualityRepo.Save(ctx, model.EntryAIQuality{EntryID: e2.ID, Quality: 30, Category: "推广软文"}))
	// e3 没打分：质量条件下不应命中。
	fixture.seedEntry(t, feed.ID, "h3", "没打分", timePtr(time.Now()))

	view := fixture.create(t, service.FilterWriteParams{
		Name:       "高质量",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeAll,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: model.FilterOpGreaterThanOrEqual, Value: "75"}},
	})

	svc := newEntryServiceForViews(fixture).WithAIQuality(qualityRepo)
	got, err := svc.List(ctx, service.EntryListParams{ViewID: &view.ID, Limit: 10})
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Equal(t, e1.ID, got[0].ID)
}
