package service_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
)

func newQualityRow() model.EntryAIQuality {
	details := `{"rubric":"krss-quality-rubric-v2","scoreVersion":"krss-quality-score-v2","final":81}`
	return model.EntryAIQuality{
		Quality:       81,
		Category:      "评测",
		IsAd:          true,
		AdProb:        0.95,
		IsClickbait:   true,
		ClickbaitProb: 0.78,
		Confidence:    0.9,
		Model:         "jev-latest",
		ProviderName:  "typesafe",
		Details:       details,
	}
}

func TestQualityFeedback_CorrectionsPreserveOriginalAndRestoreAI(t *testing.T) {
	ctx := context.Background()
	dbConn := testutil.NewTestDB(t)
	qualityRepo := repository.NewEntryAIQualityRepository(dbConn)
	feedbackRepo := repository.NewQualityFeedbackRepository(dbConn)
	svc := service.NewQualityFeedbackService(qualityRepo, feedbackRepo)

	row := newQualityRow()
	entryID := seedEntryForQuality(t, dbConn, qualityRepo, row)
	got, err := qualityRepo.GetBatch(ctx, []int64{entryID})
	require.NoError(t, err)
	require.True(t, got[entryID].Corrected == false, "初始未纠错")
	require.NotEmpty(t, got[entryID].AISnapshot, "新鲜打分应带 AI 原判快照")

	// 1) 偏高：81 → 71，纠错态立即生效。
	res, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooHigh})
	require.NoError(t, err)
	require.Equal(t, 71, res.Quality.Quality)
	require.True(t, res.Quality.Corrected)
	require.Equal(t, "评测", res.Quality.Category)
	corr := service.QualityCorrectionFor(res.Quality)
	require.NotNil(t, corr)
	require.Equal(t, 81, corr.Original.Quality)
	require.Equal(t, []string{service.QualityFeedbackTooHigh}, corr.Actions)

	// 2) 不是推广 / 不是标题党 / 改固定分类 / 补充原因备注。
	for _, action := range []string{service.QualityFeedbackNotAd, service.QualityFeedbackNotCB} {
		_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: action})
		require.NoError(t, err)
	}
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackSetCategory, Category: "教程", Reason: "category_mismatch"})
	require.NoError(t, err)
	require.Equal(t, "教程", res.Quality.Category)
	require.False(t, res.Quality.IsAd)
	require.Zero(t, res.Quality.AdProb)
	require.False(t, res.Quality.IsClickbait)
	require.Zero(t, res.Quality.ClickbaitProb)

	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackAnnotate, Reason: "low_info", Note: "只是活动通知"})
	require.NoError(t, err)
	corr = service.QualityCorrectionFor(res.Quality)
	require.Equal(t, "low_info", corr.Reason)
	require.Equal(t, "只是活动通知", corr.Note)

	// 持久层：有效结果已覆盖，AI 原判仍在 ai_snapshot。
	stored, err := qualityRepo.GetBatch(ctx, []int64{entryID})
	require.NoError(t, err)
	s := stored[entryID]
	require.Equal(t, 71, s.Quality)
	require.Equal(t, "教程", s.Category)
	require.False(t, s.IsAd)
	require.False(t, s.IsClickbait)
	require.True(t, s.Corrected)
	require.NotEmpty(t, s.AISnapshot)

	// 流水：每次动作都有记录，annotate 不改变状态但保留原因/备注；版本取自原判 Details。
	feedbacks, err := feedbackRepo.ListFeedback(ctx, entryID, 50)
	require.NoError(t, err)
	require.Len(t, feedbacks, 5)
	for _, fb := range feedbacks {
		require.Equal(t, "krss-quality-rubric-v2", fb.RubricVersion)
		require.Equal(t, "krss-quality-score-v2", fb.ScoreVersion)
		require.NotEmpty(t, fb.CreatedAt)
		require.NotEmpty(t, fb.AISnapshot)
		require.NotEmpty(t, fb.BeforeState)
		require.NotEmpty(t, fb.AfterState)
	}
	require.Equal(t, service.QualityFeedbackAnnotate, feedbacks[0].Action)
	require.False(t, feedbacks[0].StateChange, "annotate 不是状态变化，撤销仍指向上一次动作")
	require.Equal(t, "low_info", feedbacks[0].Reason)
	require.Equal(t, "只是活动通知", feedbacks[0].Note)

	// 3) annotate 后仍可撤销上一次状态变化（改用最后一次状态变化记录校验，而不是 annotate）。
	stateFeedbacks := make([]repository.QualityFeedbackRecord, 0)
	for _, fb := range feedbacks {
		if fb.StateChange {
			stateFeedbacks = append(stateFeedbacks, fb)
		}
	}
	require.Len(t, stateFeedbacks, 4)
	latest := stateFeedbacks[0]
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo, FeedbackID: latest.ID})
	require.NoError(t, err)
	require.Equal(t, "评测", res.Quality.Category, "撤销改分类应恢复为「评测」")
	require.False(t, res.Quality.IsAd)
	require.False(t, res.Quality.IsClickbait)
	// 撤销是一次性回退：重复撤销不会把纠错重新「切回来」，而是 noop。
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo, FeedbackID: latest.ID})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)

	// 4) 恢复 AI 原判：完整恢复分数/分类/概率/模型/详情。
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackRestoreAI})
	require.NoError(t, err)
	require.Equal(t, 81, res.Quality.Quality)
	require.Equal(t, "评测", res.Quality.Category)
	require.True(t, res.Quality.IsAd)
	require.InDelta(t, 0.95, res.Quality.AdProb, 1e-9)
	require.True(t, res.Quality.IsClickbait)
	require.InDelta(t, 0.78, res.Quality.ClickbaitProb, 1e-9)
	require.False(t, res.Quality.Corrected)
	require.Nil(t, service.QualityCorrectionFor(res.Quality))
	require.Equal(t, `{"rubric":"krss-quality-rubric-v2","scoreVersion":"krss-quality-score-v2","final":81}`, res.Quality.Details)

	// 已恢复 AI 再点恢复 → 409 noop；重复点击旧 feedbackId 撤销 → superseded。
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackRestoreAI})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)

	// 恢复 AI 也能撤销（撤销 restore_ai 回到纠正态）。
	latestAll, err := feedbackRepo.LatestStateFeedback(ctx, entryID)
	require.NoError(t, err)
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo, FeedbackID: latestAll.ID})
	require.NoError(t, err)
	require.Equal(t, 71, res.Quality.Quality)
	require.True(t, res.Quality.Corrected)
	require.Equal(t, "评测", res.Quality.Category)
	require.False(t, res.Quality.IsAd)
	require.False(t, res.Quality.IsClickbait)

	// 撤销「恢复 AI」后再撤销（陈旧客户端重复点击）应 noop，不重复写 undo 流水。
	logsBefore, err := feedbackRepo.ListFeedback(ctx, entryID, 100)
	require.NoError(t, err)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)
	logsAfter, err := feedbackRepo.ListFeedback(ctx, entryID, 100)
	require.NoError(t, err)
	require.Len(t, logsAfter, len(logsBefore))
}

// seedEntryForQuality 造 feed+entry 并保存一条初始质量记录（带 AI 快照），返回 entryID。
func seedEntryForQuality(t *testing.T, sqlDB *sql.DB, qualityRepo repository.EntryAIQualityRepository, q model.EntryAIQuality) int64 {
	t.Helper()
	feed := model.Feed{Title: "测试订阅", URL: "https://example.com/feed.xml", Type: "article"}
	feed.ID = testutil.SeedFeed(t, sqlDB, feed)
	title := "测试标题"
	content := "这是一段完整正文。"
	entry := model.Entry{FeedID: feed.ID, Hash: "q-hash-1", Title: &title, Content: &content, URL: strPtr("https://example.com/q-1")}
	entry.ID = testutil.SeedEntry(t, sqlDB, entry)
	q.EntryID = entry.ID
	q.AISnapshot = service.BuildQualityOriginalSnapshot(q)
	require.NoError(t, qualityRepo.Save(context.Background(), q))
	return entry.ID
}

func TestQualityFeedback_InvalidActionsAndBounds(t *testing.T) {
	ctx := context.Background()
	dbConn := testutil.NewTestDB(t)
	qualityRepo := repository.NewEntryAIQualityRepository(dbConn)
	feedbackRepo := repository.NewQualityFeedbackRepository(dbConn)
	svc := service.NewQualityFeedbackService(qualityRepo, feedbackRepo)

	row := newQualityRow()
	row.Quality = 95
	row.Category = "评测"
	row.IsAd = false
	row.IsClickbait = false
	entryID := seedEntryForQuality(t, dbConn, qualityRepo, row)

	_, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: 999999, Action: service.QualityFeedbackTooHigh})
	require.ErrorIs(t, err, service.ErrQualityScoreNotFound)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: "unknown"})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackSetCategory, Category: "推广软文"})
	require.ErrorIs(t, err, service.ErrInvalid, "旧分类/非固定 5 类不允许作为纠错目标")
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackNotAd})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackNotCB})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackSetCategory, Category: "评测"})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooHigh, Reason: "not_a_reason_code"})
	require.ErrorIs(t, err, service.ErrInvalid, "原因只接受 5 个固定 code，其他说明走 note")

	// 偏低：95 → 100（封顶）；再点偏低 noop。
	res, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooLow})
	require.NoError(t, err)
	require.Equal(t, 100, res.Quality.Quality)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooLow})
	require.ErrorIs(t, err, service.ErrQualityFeedbackNoop)

	// 旧 feedbackId 已被后续动作覆盖 → superseded。
	oldID := res.FeedbackID
	// 再点偏高（100 → 90）生成新状态变化。
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooHigh})
	require.NoError(t, err)
	require.Equal(t, 90, res.Quality.Quality)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo, FeedbackID: oldID})
	require.ErrorIs(t, err, service.ErrQualityFeedbackSuperseded)

	// annotate 在未纠错时拒绝；超长备注拒绝。
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackAnnotate, Reason: "other"})
	require.NoError(t, err, "已有纠错时允许补充原因")
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackAnnotate})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackAnnotate, Note: string(make([]byte, 300))})
	require.ErrorIs(t, err, service.ErrInvalid)
}

func TestQualityFeedback_FreshScorePreservesCorrection(t *testing.T) {
	ctx := context.Background()
	dbConn := testutil.NewTestDB(t)
	qualityRepo := repository.NewEntryAIQualityRepository(dbConn)
	feedbackRepo := repository.NewQualityFeedbackRepository(dbConn)
	svc := service.NewQualityFeedbackService(qualityRepo, feedbackRepo)
	row := newQualityRow()
	entryID := seedEntryForQuality(t, dbConn, qualityRepo, row)

	// 用户先把 81 分判高（-10 到 71），并改分类为「教程」。
	_, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackTooHigh})
	require.NoError(t, err)
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackSetCategory, Category: "教程"})
	require.NoError(t, err)

	// 重新评分：AI 新原判 88/评测；人工纠错必须保留并套到新原判上：88-10=78，分类仍是「教程」。
	title, content := "新评分标题", "一段用于测试重评分保留纠错的正文。"
	entry := model.Entry{ID: entryID, Title: &title, Content: &content}
	ai := &fakeQualityAI{ready: true, score: &service.QualityScore{Quality: 88, Category: "评测", Details: map[string]any{"rubric": "krss-quality-rubric-v2"}}}
	score, err := service.ScoreEntryToRepo(ctx, ai, qualityRepo, entry)
	require.NoError(t, err)
	require.Equal(t, 78, score.Quality, "重评响应必须是纠错后的有效分")
	require.Equal(t, "教程", score.Category, "重评响应分类也必须是纠错后的有效分类")

	got, err := qualityRepo.GetBatch(ctx, []int64{entryID})
	require.NoError(t, err)
	q := got[entryID]
	require.Equal(t, 78, q.Quality)
	require.Equal(t, "教程", q.Category)
	require.True(t, q.Corrected, "重新评分不应清掉人工纠错")
	require.NotEmpty(t, q.Correction)
	snap := map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(q.AISnapshot), &snap))
	require.Equal(t, float64(88), snap["quality"], "AI 原判快照更新为本次新原判")
	require.Equal(t, "评测", snap["category"])
	// 旧纠错流水仍保留供离线回溯。
	logs, err := feedbackRepo.ListFeedback(ctx, entryID, 50)
	require.NoError(t, err)
	require.Len(t, logs, 2)
}

func TestQualityFeedback_UndoNoopWithoutHistory(t *testing.T) {
	ctx := context.Background()
	dbConn := testutil.NewTestDB(t)
	qualityRepo := repository.NewEntryAIQualityRepository(dbConn)
	feedbackRepo := repository.NewQualityFeedbackRepository(dbConn)
	svc := service.NewQualityFeedbackService(qualityRepo, feedbackRepo)
	row := newQualityRow()
	entryID := seedEntryForQuality(t, dbConn, qualityRepo, row)
	_, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entryID, Action: service.QualityFeedbackUndo})
	require.True(t, errors.Is(err, service.ErrQualityFeedbackNoop))
}

type countingRecommendInvalidator struct {
	calls int
}

func (c *countingRecommendInvalidator) InvalidateOrderCache() { c.calls++ }

func TestQualityFeedback_ReconcilesQualityRulesAndInvalidatesRecommend(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()
	feedbackRepo := repository.NewQualityFeedbackRepository(fixture.db)
	invalidator := &countingRecommendInvalidator{}
	reconciler, ok := fixture.service.(service.QualityRuleReconciler)
	require.True(t, ok, "filterService 应实现 QualityRuleReconciler")

	svc := service.NewQualityFeedbackService(fixture.quality, feedbackRepo).
		WithRuleReconciler(reconciler).
		WithRecommendCacheInvalidator(invalidator)

	feed := fixture.seedFeed(t, "质量闭环", "article")
	entry := fixture.seedEntry(t, feed.ID, "quality-loop-1", "一条普通文章", timePtr(time.Now()))
	q := newQualityRow()
	q.Quality = 45
	q.Category = "新闻资讯"
	q.IsAd = false
	q.IsClickbait = false
	q.EntryID = entry.ID
	q.AISnapshot = service.BuildQualityOriginalSnapshot(q)
	require.NoError(t, fixture.quality.Save(ctx, q))

	rule := fixture.create(t, service.FilterWriteParams{
		Name:       "低质量静音并已读",
		ScopeType:  model.FilterScopeFeed,
		ScopeID:    &feed.ID,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldAIQualityScore, Operator: model.FilterOpLessThan, Value: "40"}},
		Actions:    model.FilterActions{Mute: true, MarkRead: true},
	})

	// 45 → 35：纠错后立即命中低质量规则，静音 + 已读 + 记录规则匹配。
	res, err := svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entry.ID, Action: service.QualityFeedbackTooHigh})
	require.NoError(t, err)
	require.Equal(t, 35, res.Quality.Quality)
	require.Equal(t, 1, invalidator.calls, "状态变化后应让推荐排序缓存立即失效")

	updated := fixture.reload(t, entry.ID)
	require.True(t, updated.Muted, "纠错后低于 40 应被规则静音")
	require.True(t, updated.Read, "纠错后应被规则标已读")
	require.NotNil(t, updated.FilterID)
	require.Equal(t, rule.ID, *updated.FilterID)
	matches, err := fixture.service.ListMatches(ctx, rule.ID, 10)
	require.NoError(t, err)
	require.Len(t, matches, 1)
	require.Equal(t, entry.ID, matches[0].EntryID)
	require.Equal(t, 1, invalidator.calls)

	// 补充原因不改变状态，也不触发规则重算/推荐缓存失效。
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entry.ID, Action: service.QualityFeedbackAnnotate, Reason: "low_info"})
	require.NoError(t, err)
	require.Equal(t, 1, invalidator.calls)

	// 撤销 35 → 45：撤掉旧质量规则状态，静音/自动已读恢复。
	res, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entry.ID, Action: service.QualityFeedbackUndo, FeedbackID: res.FeedbackID})
	require.NoError(t, err)
	require.Equal(t, 45, res.Quality.Quality)
	require.Equal(t, 2, invalidator.calls)
	reverted := fixture.reload(t, entry.ID)
	require.False(t, reverted.Muted, "撤销后分数回到 45 应解除静音")
	require.False(t, reverted.Read, "撤销后应恢复未读")
	require.Nil(t, reverted.FilterID)

	// 再次纠错回到 35：规则重新生效（静音/已读恢复），但不重复写匹配历史。
	_, err = svc.Apply(ctx, service.QualityFeedbackRequest{EntryID: entry.ID, Action: service.QualityFeedbackTooHigh})
	require.NoError(t, err)
	reapplied := fixture.reload(t, entry.ID)
	require.True(t, reapplied.Muted)
	require.True(t, reapplied.Read)
	matches, err = fixture.service.ListMatches(ctx, rule.ID, 10)
	require.NoError(t, err)
	require.Len(t, matches, 1, "同一 entry+rule 不应重复记录匹配历史/重复触发通知")
}
