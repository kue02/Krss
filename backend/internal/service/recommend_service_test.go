package service

import (
	"context"
	"math"
	"testing"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"

	"github.com/stretchr/testify/require"
)

type fakeRecommendEntries struct {
	candidates  []repository.RecommendedCandidate
	readEntries []repository.RecommendedCandidate
	stats       map[int64]repository.FeedFeedbackStat
}

func (f *fakeRecommendEntries) ListRecommendedCandidates(_ context.Context, _ time.Time, _ int) ([]repository.RecommendedCandidate, error) {
	return f.candidates, nil
}

func (f *fakeRecommendEntries) ListRecommendedReadEntries(_ context.Context, _ time.Time, _ int) ([]repository.RecommendedCandidate, error) {
	return f.readEntries, nil
}

func (f *fakeRecommendEntries) FeedFeedbackStats(_ context.Context, _ time.Time) (map[int64]repository.FeedFeedbackStat, error) {
	return f.stats, nil
}

type fakeRecommendDecisions struct {
	byID map[int64]model.EntryAIDecision
}

func (f *fakeRecommendDecisions) GetByEntryIDs(_ context.Context, _ []int64) (map[int64]model.EntryAIDecision, error) {
	return f.byID, nil
}

type fakeProfileSource struct {
	profile *ReadingProfile
}

func (f *fakeProfileSource) GetReadingProfile(_ context.Context) (*ReadingProfile, error) {
	return f.profile, nil
}

func testRecommendEntry(id, feedID int64, published time.Time, starred bool) model.Entry {
	title := "标题"
	url := "https://example.com/" + string(rune('a'+id%26))
	e := model.Entry{ID: id, FeedID: feedID, Title: &title, URL: &url, PublishedAt: &published, Starred: starred}
	return e
}

func TestSourceScore(t *testing.T) {
	// 全正反馈 → 正分；全负反馈 → 负分。
	positive := repository.FeedFeedbackStat{Starred: 3, ReadCompleted: 2, Muted: 0, Folded: 0, NotInterested: 0}
	require.Greater(t, sourceScore(positive), 0.0)

	negative := repository.FeedFeedbackStat{Starred: 0, ReadCompleted: 0, Muted: 2, Folded: 1, NotInterested: 2}
	require.Less(t, sourceScore(negative), 0.0)

	// 无信号 → clearFactor=0，来源分为 0。
	require.Zero(t, sourceScore(repository.FeedFeedbackStat{}))

	// 精确数值锁定：tanh(raw/20)*0.18*clamp(clear/10,0,1)。
	require.InDelta(t, math.Tanh(26.0/20.0)*0.18*0.5, sourceScore(positive), 1e-12)
	require.InDelta(t, math.Tanh(-20.5/20.0)*0.18*0.5, sourceScore(negative), 1e-12)
	// clear_signals 封顶 10：10 个星标与 20 个星标同样按 1.0 系数。
	require.InDelta(t, math.Tanh(60.0/20.0)*0.18, sourceScore(repository.FeedFeedbackStat{Starred: 10}), 1e-12)
	require.InDelta(t, math.Tanh(120.0/20.0)*0.18, sourceScore(repository.FeedFeedbackStat{Starred: 20}), 1e-12)

	// 感兴趣：raw +4、clear +1（2 条感兴趣 → raw 8，clear 2）。
	require.InDelta(t, math.Tanh(8.0/20.0)*0.18*0.2, sourceScore(repository.FeedFeedbackStat{Interested: 2}), 1e-12)
}

func TestScoreEntry_Judged(t *testing.T) {
	now := time.Now()
	svc := &recommendService{now: func() time.Time { return now }}
	entry := testRecommendEntry(1, 1, now.Add(-2*time.Hour), false)

	// 高 want、低 skip → 高得分。
	high := svc.scoreEntry(entry, model.EntryAIDecision{Want: 0.9, SkipProb: 0.1}, true, 0.1, now, false)
	require.Greater(t, high, 0.5)

	// skip_prob 恰在门槛 0.62：neg 为 0；0.8 才产生负向折减。
	at := svc.scoreEntry(entry, model.EntryAIDecision{Want: 0.9, SkipProb: 0.62}, true, 0.1, now, false)
	above := svc.scoreEntry(entry, model.EntryAIDecision{Want: 0.9, SkipProb: 0.8}, true, 0.1, now, false)
	require.Greater(t, at, above)

	// 无判定：走无判定公式 0.55*exp(-age/36)+source+state。
	none := svc.scoreEntry(entry, model.EntryAIDecision{}, false, 0.1, now, false)
	age := now.Sub(publishedAt(entry)).Hours()
	expected := recommendNoJudgmentFreshness*math.Exp(-age/recommendFreshnessDecayHours) + 0.1
	require.InDelta(t, expected, none, 1e-9)

	// clamp：极端正值压到 1，极端负值压到 0。
	require.Equal(t, 1.0, svc.scoreEntry(entry, model.EntryAIDecision{Want: 1, SkipProb: 0}, true, 10, now, false))
	require.Equal(t, 0.0, svc.scoreEntry(entry, model.EntryAIDecision{Want: 0, SkipProb: 1}, true, -10, now, false))
}

func TestScoreEntry_BasicWhenProfileEmpty(t *testing.T) {
	now := time.Now()
	svc := &recommendService{now: func() time.Time { return now }}
	entry := testRecommendEntry(1, 1, now.Add(-2*time.Hour), false)
	// 画像为空强制基础公式：即使有判定也不取 interest/neg。
	basic := svc.scoreEntry(entry, model.EntryAIDecision{Want: 0.9, SkipProb: 0.9}, true, 0.1, now, true)
	age := now.Sub(publishedAt(entry)).Hours()
	expected := recommendNoJudgmentFreshness*math.Exp(-age/recommendFreshnessDecayHours) + 0.1
	require.InDelta(t, expected, basic, 1e-9)
}

func TestDiversifyRecommend_PerFeedLimit(t *testing.T) {
	now := time.Now()
	items := make([]scoredEntry, 0, 6)
	for i := 1; i <= 6; i++ {
		entry := testRecommendEntry(int64(i), 100, now.Add(-time.Hour), false)
		items = append(items, scoredEntry{cand: repository.RecommendedCandidate{Entry: entry, FeedTitle: "同订阅"}, score: float64(10 - i)})
	}
	out := diversifyRecommend(items)
	require.Len(t, out, 6)
	// 前 20 名窗口内同订阅最多 5 条：前 5 名在前，第 6 条顺延到末尾。
	require.Equal(t, int64(1), out[0].cand.Entry.ID)
	require.Equal(t, int64(5), out[4].cand.Entry.ID)
	require.Equal(t, int64(6), out[5].cand.Entry.ID)
}

func TestBuildRecommendReasons(t *testing.T) {
	now := time.Now()
	stat := repository.FeedFeedbackStat{Starred: 3}

	// 有判定 + 有主题 + 正向来源 + 新鲜 + 星标过：interest 优先，最终 ≤3。
	se := scoredEntry{
		cand:        repository.RecommendedCandidate{Entry: testRecommendEntry(1, 1, now.Add(-1*time.Hour), false), FeedTitle: "科技周刊"},
		hasDecision: true,
		decision:    model.EntryAIDecision{Want: 0.8, SkipProb: 0.1, Topic: "机器学习"},
		source:      0.1,
	}
	reasons := buildRecommendReasons(se, stat, now)
	require.LessOrEqual(t, len(reasons), 3)
	require.Equal(t, "interest", reasons[0].Type)
	require.Equal(t, "符合画像「机器学习」", reasons[0].Label)
	require.Equal(t, "positive", reasons[0].Impact)

	// 负向 skip → 独立 type 的负向理由，不会与正向 interest 互相去重吞掉。
	se.decision = model.EntryAIDecision{Want: 0.2, SkipProb: 0.8}
	reasons = buildRecommendReasons(se, repository.FeedFeedbackStat{}, now)
	require.Equal(t, "interest_negative", reasons[0].Type)
	require.Equal(t, "命中画像「不想看」· 已降权", reasons[0].Label)
	require.Equal(t, "negative", reasons[0].Impact)

	// 同时 want≥0.5 且 skip≥0.62：正负两条都在；有 source 理由时 feedback 不补位。
	seBoth := scoredEntry{
		cand:        repository.RecommendedCandidate{Entry: testRecommendEntry(5, 5, now.Add(-1*time.Hour), false), FeedTitle: "双面"},
		hasDecision: true,
		decision:    model.EntryAIDecision{Want: 0.8, SkipProb: 0.8},
		source:      0.1,
	}
	reasons = buildRecommendReasons(seBoth, repository.FeedFeedbackStat{Starred: 9}, now)
	require.Contains(t, reasonTypes(reasons), "interest")
	require.Contains(t, reasonTypes(reasons), "interest_negative")
	require.NotContains(t, reasonTypes(reasons), "feedback", "已有 source 理由时 feedback 不占名额")

	// 无 source 理由时 feedback 补位。
	seNoSource := scoredEntry{
		cand:        repository.RecommendedCandidate{Entry: testRecommendEntry(6, 6, now.Add(-1*time.Hour), false), FeedTitle: "补位"},
		hasDecision: true,
		decision:    model.EntryAIDecision{Want: 0.8, SkipProb: 0.1},
		source:      0.01,
	}
	reasons = buildRecommendReasons(seNoSource, repository.FeedFeedbackStat{Starred: 4}, now)
	require.Contains(t, reasonTypes(reasons), "feedback")

	// 无判定 + 20h 前：freshness 走「N 小时前」，并带 fallback。
	seNone := scoredEntry{cand: repository.RecommendedCandidate{Entry: testRecommendEntry(2, 2, now.Add(-20*time.Hour), false), FeedTitle: "B"}, source: 0}
	reasons = buildRecommendReasons(seNone, repository.FeedFeedbackStat{}, now)
	require.Contains(t, reasonTypes(reasons), "freshness")
	require.Contains(t, reasonTypes(reasons), "fallback")
	require.Equal(t, "还没判定 · 按新鲜度排序", reasons[len(reasons)-1].Label)

	// 无判定 + 1h 前：freshness 走「刚发布」，来源分 ≥0.05 给正向 source 理由。
	seFresh := scoredEntry{cand: repository.RecommendedCandidate{Entry: testRecommendEntry(3, 3, now.Add(-1*time.Hour), false), FeedTitle: "周刊C"}, source: 0.06}
	reasons = buildRecommendReasons(seFresh, repository.FeedFeedbackStat{}, now)
	require.Contains(t, reasonTypes(reasons), "source")
	require.Contains(t, reasonTypes(reasons), "freshness")
	require.Contains(t, reasons[0].Label, "周刊C")
	for _, r := range reasons {
		if r.Type == "freshness" {
			require.Contains(t, r.Label, "刚发布")
		}
	}

	// 来源分 ≤ -0.05：negative source 理由。
	seNeg := scoredEntry{cand: repository.RecommendedCandidate{Entry: testRecommendEntry(4, 4, now.Add(-5*time.Hour), false), FeedTitle: "号D"}, source: -0.06}
	reasons = buildRecommendReasons(seNeg, repository.FeedFeedbackStat{}, now)
	require.Contains(t, reasonTypes(reasons), "source")
	require.Equal(t, "negative", reasons[0].Impact)
}

func reasonTypes(reasons []RecommendReason) []string {
	out := make([]string, len(reasons))
	for i, r := range reasons {
		out[i] = r.Type
	}
	return out
}

func TestListRecommended_Integration(t *testing.T) {
	now := time.Now()
	entries := []repository.RecommendedCandidate{
		{Entry: testRecommendEntry(1, 1, now.Add(-1*time.Hour), false), FeedTitle: "A"},
		{Entry: testRecommendEntry(2, 2, now.Add(-5*time.Hour), true), FeedTitle: "B"},
		{Entry: testRecommendEntry(3, 3, now.Add(-20*time.Hour), false), FeedTitle: "C"},
	}
	entries[0].Entry.Starred = false
	entries[1].Entry.Starred = true

	profile := &ReadingProfile{Learned: "想看：\n- 编程\n不想看：\n- 广告"}
	svc := NewRecommendService(
		&fakeRecommendEntries{candidates: entries, stats: map[int64]repository.FeedFeedbackStat{}},
		&fakeRecommendDecisions{byID: map[int64]model.EntryAIDecision{
			1: {Want: 0.8, SkipProb: 0.1, Topic: "编程", ProfileHash: HashReadingProfile(profile)},
		}},
		&fakeProfileSource{profile: profile},
	)
	result, err := svc.ListRecommended(context.Background(), 10, 0, RecommendReadFilterUnread)
	require.NoError(t, err)
	require.Len(t, result.Entries, 3)
	require.Equal(t, 3, result.Total)
	require.Equal(t, 1, result.Decided)
	require.False(t, result.ProfileEmpty)
	require.False(t, result.Basic)
	require.NotEmpty(t, result.Reasons[1])

	// 画像自动重学后 hash 变了：旧判定视为过期，不计入 Decided、也不再用于理由。
	staleSvc := NewRecommendService(
		&fakeRecommendEntries{candidates: entries, stats: map[int64]repository.FeedFeedbackStat{}},
		&fakeRecommendDecisions{byID: map[int64]model.EntryAIDecision{
			1: {Want: 0.8, SkipProb: 0.1, Topic: "编程", ProfileHash: "old-hash"},
		}},
		&fakeProfileSource{profile: profile},
	)
	staleResult, err := staleSvc.ListRecommended(context.Background(), 10, 0, RecommendReadFilterUnread)
	require.NoError(t, err)
	require.Equal(t, 0, staleResult.Decided, "过期 hash 的判定不算当前已判")
	for _, reasons := range staleResult.Reasons {
		for _, r := range reasons {
			require.NotEqual(t, "画像", r.Label)
		}
	}

	// 分页：offset 截断。
	result, err = svc.ListRecommended(context.Background(), 1, 1, RecommendReadFilterUnread)
	require.NoError(t, err)
	require.Len(t, result.Entries, 1)
	require.Equal(t, 3, result.Total)

	// 画像为空 → profileEmpty/basic=true。
	emptySvc := NewRecommendService(
		&fakeRecommendEntries{candidates: entries, stats: map[int64]repository.FeedFeedbackStat{}},
		&fakeRecommendDecisions{byID: map[int64]model.EntryAIDecision{}},
		&fakeProfileSource{profile: &ReadingProfile{}},
	)
	result, err = emptySvc.ListRecommended(context.Background(), 10, 0, RecommendReadFilterUnread)
	require.NoError(t, err)
	require.True(t, result.ProfileEmpty)
	require.True(t, result.Basic)

	count, err := emptySvc.CountRecommended(context.Background(), RecommendReadFilterUnread)
	require.NoError(t, err)
	require.Equal(t, 3, count)
}

func TestListRecommended_ReadFilters(t *testing.T) {
	now := time.Now()
	unread := []repository.RecommendedCandidate{
		{Entry: testRecommendEntry(1, 1, now.Add(-1*time.Hour), false), FeedTitle: "A"},
		{Entry: testRecommendEntry(2, 2, now.Add(-2*time.Hour), false), FeedTitle: "B"},
	}
	read1 := func(id int64) model.Entry {
		e := testRecommendEntry(id, id, now.Add(-3*time.Hour), false)
		e.Read = true
		return e
	}
	readEntries := []repository.RecommendedCandidate{
		{Entry: read1(10), FeedTitle: "R1"},
		// 与未读候选重复的 id 只保留一条（防御性去重）
		{Entry: unread[1].Entry, FeedTitle: "dup"},
	}
	profile := &ReadingProfile{Learned: "想看：\n- 编程"}
	decision := model.EntryAIDecision{Want: 0.9, SkipProb: 0.1, ProfileHash: HashReadingProfile(profile)}
	svc := NewRecommendService(
		&fakeRecommendEntries{candidates: unread, readEntries: readEntries, stats: map[int64]repository.FeedFeedbackStat{}},
		&fakeRecommendDecisions{byID: map[int64]model.EntryAIDecision{1: decision, 10: decision, 2: {Want: 0.1, ProfileHash: "old"}}},
		&fakeProfileSource{profile: profile},
	)

	// 已读：只返回已读条目，CandidateTotal 仍是未读候选数，Decided 只统计当前列表。
	readResult, err := svc.ListRecommended(context.Background(), 10, 0, RecommendReadFilterRead)
	require.NoError(t, err)
	require.Len(t, readResult.Entries, 2)
	require.Equal(t, 2, readResult.Total)
	require.Equal(t, 2, readResult.CandidateTotal)
	require.Equal(t, 1, readResult.Decided)

	// 全部：未读 + 已读合并去重，按同一推荐分排；total 为合并后条目数。
	allResult, err := svc.ListRecommended(context.Background(), 10, 0, RecommendReadFilterAll)
	require.NoError(t, err)
	require.Len(t, allResult.Entries, 3)
	require.Equal(t, 3, allResult.Total)
	require.Equal(t, 2, allResult.CandidateTotal)
	require.Equal(t, 2, allResult.Decided)
	seen := map[int64]bool{}
	for _, e := range allResult.Entries {
		require.False(t, seen[e.ID], "条目不应重复: %d", e.ID)
		seen[e.ID] = true
	}

	// count 按过滤口径统计。
	cnt, err := svc.CountRecommended(context.Background(), RecommendReadFilterUnread)
	require.NoError(t, err)
	require.Equal(t, 2, cnt)
	cnt, err = svc.CountRecommended(context.Background(), RecommendReadFilterRead)
	require.NoError(t, err)
	require.Equal(t, 2, cnt)
	cnt, err = svc.CountRecommended(context.Background(), RecommendReadFilterAll)
	require.NoError(t, err)
	require.Equal(t, 3, cnt)
}

func TestParseRecommendReadFilter(t *testing.T) {
	f, ok := ParseRecommendReadFilter("")
	require.True(t, ok)
	require.Equal(t, RecommendReadFilterUnread, f)
	f, ok = ParseRecommendReadFilter("read")
	require.True(t, ok)
	require.Equal(t, RecommendReadFilterRead, f)
	f, ok = ParseRecommendReadFilter(" all ")
	require.True(t, ok)
	require.Equal(t, RecommendReadFilterAll, f)
	_, ok = ParseRecommendReadFilter("wat")
	require.False(t, ok)
}
