package service_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// guardAI 可配置的 AI 替身：能切换 intent 是否走 Jev（TypeSafe），并记录调用次数。
type guardAI struct {
	mu            sync.Mutex
	calls         int
	jev           bool
	intentMatched bool
	completeReply string
	err           error
}

func (g *guardAI) Complete(context.Context, string, string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls++
	if g.err != nil {
		return "", g.err
	}
	if g.completeReply != "" {
		return g.completeReply, nil
	}
	return "YES", nil
}

func (g *guardAI) ModelName(context.Context) string { return "guard-model" }

func (g *guardAI) JudgeIntent(context.Context, string, string, string) (bool, float64, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls++
	if g.err != nil {
		return false, 0, g.err
	}
	return g.intentMatched, 0.9, nil
}

func (g *guardAI) IntentUsesJev(context.Context) bool { return g.jev }

func (g *guardAI) Calls() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.calls
}

type guardFixture struct {
	db      *sql.DB
	service service.FilterService
	entries repository.EntryRepository
	filters repository.FilterRepository
}

func newGuardFixture(t *testing.T, ai service.AICompleter) *guardFixture {
	t.Helper()
	db := testutil.NewTestDB(t)
	entryRepo := repository.NewEntryRepository(db)
	feedRepo := repository.NewFeedRepository(db)
	folderRepo := repository.NewFolderRepository(db)
	filterRepo := repository.NewFilterRepository(db)
	deps := service.FilterServiceDeps{
		Filters: filterRepo,
		Entries: entryRepo,
		Feeds:   feedRepo,
		Folders: folderRepo,
	}
	if ai != nil {
		deps.AI = ai
	}
	return &guardFixture{db: db, service: service.NewFilterService(deps), entries: entryRepo, filters: filterRepo}
}

func (f *guardFixture) seedFeed(t *testing.T, title string) model.Feed {
	t.Helper()
	feed := model.Feed{Title: title, URL: "https://example.com/" + title + ".xml", Type: "article"}
	feed.ID = testutil.SeedFeed(t, f.db, feed)
	return feed
}

func (f *guardFixture) seedEntry(t *testing.T, feedID int64, hash, title, content string) model.Entry {
	t.Helper()
	now := time.Now()
	entry := model.Entry{
		FeedID:      feedID,
		Hash:        hash,
		Title:       &title,
		URL:         strPtr("https://example.com/" + hash),
		Content:     &content,
		PublishedAt: &now,
	}
	entry.ID = testutil.SeedEntry(t, f.db, entry)
	return entry
}

func (f *guardFixture) create(t *testing.T, params service.FilterWriteParams) model.Filter {
	t.Helper()
	created, err := f.service.Create(context.Background(), params)
	require.NoError(t, err)
	return created
}

func (f *guardFixture) reloadFilter(t *testing.T, id int64) model.Filter {
	t.Helper()
	filter, err := f.filters.GetByID(context.Background(), id)
	require.NoError(t, err)
	return filter
}

func (f *guardFixture) reloadEntry(t *testing.T, id int64) model.Entry {
	t.Helper()
	entry, err := f.entries.GetByID(context.Background(), id)
	require.NoError(t, err)
	return entry
}

func intentRule(name, value string) service.FilterWriteParams {
	return service.FilterWriteParams{
		Name:      name,
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldIntent,
			Operator: model.FilterOpMatches,
			Value:    value,
		}},
		Actions: model.FilterActions{Mute: true},
	}
}

// Jev 路径的 intent 不再套 400 字门槛：~150 字短正文也能判定、命中并静音。
func TestFilterGuard_JevIntentJudgesShortEntry(t *testing.T) {
	ai := &guardAI{jev: true, intentMatched: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "短讯源")
	shortBody := "寒潮今晚来袭，多地气温骤降 8℃，气象台发布大风蓝色预警，请市民注意防寒保暖，减少夜间外出。" +
		"预计明晨最低气温将降至零下，山区有道路结冰风险。"
	require.Less(t, len([]rune(shortBody)), 400)
	entry := fixture.seedEntry(t, feed.ID, "hash-short-intent", "寒潮预警", shortBody)

	rule := fixture.create(t, intentRule("短正文天气意图", "天气预警、寒潮降温相关内容"))

	applied, err := fixture.service.ApplyToEntries(ctx, feed, []model.Entry{entry})
	require.NoError(t, err)
	require.Equal(t, 1, applied, "Jev 路径短正文应能判定并命中")
	require.Equal(t, 1, ai.Calls())
	require.True(t, fixture.reloadEntry(t, entry.ID).Muted)
	require.Nil(t, fixture.reloadFilter(t, rule.ID).LastError)
}

// 普通聊天模型回退路径仍保留 400 字护栏（不花钱、原因可查）。
func TestFilterGuard_ChatIntentKeeps400CharThreshold(t *testing.T) {
	ai := &guardAI{jev: false, intentMatched: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "短讯源")
	short := fixture.seedEntry(t, feed.ID, "hash-chat-short", "寒潮预警", "寒潮今晚来袭，气温骤降 8℃，注意防寒。")
	long := fixture.seedEntry(t, feed.ID, "hash-chat-long", "寒潮深度分析", longText(400))

	rule := fixture.create(t, intentRule("聊天回退意图", "天气预警、寒潮降温相关内容"))

	applied, err := fixture.service.ApplyToEntries(ctx, feed, []model.Entry{short, long})
	require.NoError(t, err)
	require.Equal(t, 1, applied, "短正文不判，长正文正常判定命中")
	require.Equal(t, 1, ai.Calls())
	require.False(t, fixture.reloadEntry(t, short.ID).Muted)
	require.True(t, fixture.reloadEntry(t, long.ID).Muted)
	require.NotNil(t, fixture.reloadFilter(t, rule.ID).LastError)
	require.Contains(t, *fixture.reloadFilter(t, rule.ID).LastError, "1 条正文短于 400 字")
}

// Jev 路径只剩「标题与正文都为空」这一条跳过条件，原因单独写清楚，不能笼统说短于 400 字。
func TestFilterGuard_JevIntentSkipsEmptyTitleAndBodyWithOwnReason(t *testing.T) {
	ai := &guardAI{jev: true, intentMatched: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "空内容源")
	entry := fixture.seedEntry(t, feed.ID, "hash-empty-intent", "", "<p> </p>")

	rule := fixture.create(t, intentRule("空正文意图", "天气预警"))

	applied, err := fixture.service.ApplyToEntries(ctx, feed, []model.Entry{entry})
	require.NoError(t, err)
	require.Equal(t, 0, applied)
	require.Equal(t, 0, ai.Calls(), "标题与正文都为空不该发起调用")
	lastErr := fixture.reloadFilter(t, rule.ID).LastError
	require.NotNil(t, lastErr)
	require.Contains(t, *lastErr, "1 条标题与正文都为空")
	require.NotContains(t, *lastErr, "正文短于")
}

// Jev 路径额度放宽到单次 100 次：105 条短正文每次只问 100 次，剩下的写明达到上限（Jev 额度）。
func TestFilterGuard_JevIntentBudgetIs100PerRun(t *testing.T) {
	ai := &guardAI{jev: true, intentMatched: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "批量源")
	entries := make([]model.Entry, 0, 105)
	for i := 0; i < 105; i++ {
		entries = append(entries, fixture.seedEntry(t, feed.ID, "hash-batch-"+strconvItoa(i), "寒潮预警", "寒潮今晚来袭，气温骤降 8℃，注意防寒保暖。"))
	}

	rule := fixture.create(t, intentRule("Jev 额度", "天气预警"))

	applied, err := fixture.service.ApplyToEntries(ctx, feed, entries)
	require.NoError(t, err)
	require.Equal(t, 100, applied)
	require.Equal(t, 100, ai.Calls(), "Jev 单次额度应为 100")
	lastErr := fixture.reloadFilter(t, rule.ID).LastError
	require.NotNil(t, lastErr)
	require.Contains(t, *lastErr, "5 条达到本次 AI 判定上限")
	require.Contains(t, *lastErr, "单次 100 次 / 10 分钟 1000 次")
	require.NotContains(t, *lastErr, "正文短于")
}

func strconvItoa(n int) string {
	if n == 0 {
		return "0"
	}
	digits := ""
	for n > 0 {
		digits = string(rune('0'+n%10)) + digits
		n /= 10
	}
	return digits
}

// 聊天模型路径（ai_relevance）额度保持单次 5 次，且不混进 Jev 额度文案。
func TestFilterGuard_ChatRelevanceBudgetStays5PerRun(t *testing.T) {
	ai := &guardAI{jev: true, completeReply: "YES"}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "批量源")
	entries := make([]model.Entry, 0, 7)
	for i := 0; i < 7; i++ {
		entries = append(entries, fixture.seedEntry(t, feed.ID, "hash-rel-"+strconvItoa(i), "长文", longText(400)))
	}
	rule := fixture.create(t, service.FilterWriteParams{
		Name:      "相关性额度",
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldAIRelevance,
			Operator: model.FilterOpIsRelevant,
			Value:    "AI 编程",
		}},
		Actions: model.FilterActions{Star: true},
	})

	applied, err := fixture.service.ApplyToEntries(ctx, feed, entries)
	require.NoError(t, err)
	require.Equal(t, 5, applied)
	require.Equal(t, 5, ai.Calls())
	lastErr := fixture.reloadFilter(t, rule.ID).LastError
	require.NotNil(t, lastErr)
	require.Contains(t, *lastErr, "2 条达到本次 AI 判定上限")
	require.Contains(t, *lastErr, "单次 5 次 / 10 分钟 60 次")
	require.NotContains(t, *lastErr, "Jev")
}

// 调用失败不能算成「达到额度上限」：last_error 只写失败原因。
func TestFilterGuard_CallFailureNotCountedAsLimit(t *testing.T) {
	ai := &guardAI{err: errors.New("boom")}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "失败源")
	entry := fixture.seedEntry(t, feed.ID, "hash-fail", "长文", longText(400))
	rule := fixture.create(t, service.FilterWriteParams{
		Name:      "调用失败",
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldAIRelevance,
			Operator: model.FilterOpIsRelevant,
			Value:    "AI 编程",
		}},
		Actions: model.FilterActions{Star: true},
	})

	applied, err := fixture.service.ApplyToEntries(ctx, feed, []model.Entry{entry})
	require.NoError(t, err)
	require.Equal(t, 0, applied)
	lastErr := fixture.reloadFilter(t, rule.ID).LastError
	require.NotNil(t, lastErr)
	require.Contains(t, *lastErr, "AI 判定调用失败")
	require.NotContains(t, *lastErr, "达到本次 AI 判定上限")
}

// 预览会真发起 AI 判定（Jev 廉价路径），新判结果写进判定缓存；同条件再点一次直接吃缓存、不再调模型。
func TestFilterGuard_PreviewJudgesAndCaches(t *testing.T) {
	ai := &guardAI{jev: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "预览源")
	entry := fixture.seedEntry(t, feed.ID, "hash-preview", "寒潮预警", "寒潮今晚来袭，气温骤降 8℃，注意防寒保暖。")
	params := service.FilterWriteParams{
		Kind:      model.FilterKindRule,
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldIntent,
			Operator: model.FilterOpMatches,
			Value:    "天气预警",
		}},
		Actions: model.FilterActions{Mute: true},
	}

	first, err := fixture.service.Preview(ctx, params, 50)
	require.NoError(t, err)
	require.Equal(t, 1, ai.Calls(), "预览应真发起判定")
	require.Equal(t, 1, first.AISampleTotal)
	require.Equal(t, 1, first.AIJudged)
	require.Equal(t, 1, first.AINew)
	require.Equal(t, 0, first.AICached)
	require.Equal(t, 0, first.AIUnjudged)
	require.Empty(t, first.AISkipReasons)

	// 不写条目状态、不写命中记录：预览只落 AI 判定缓存
	reloaded := fixture.reloadEntry(t, entry.ID)
	require.False(t, reloaded.Muted)
	require.False(t, reloaded.Read)
	var matchCount int
	require.NoError(t, fixture.db.QueryRow(`SELECT COUNT(*) FROM filter_matches`).Scan(&matchCount))
	require.Equal(t, 0, matchCount)

	// 再点一次预览：命中缓存，不再调模型
	second, err := fixture.service.Preview(ctx, params, 50)
	require.NoError(t, err)
	require.Equal(t, 1, ai.Calls(), "已判结果应走缓存")
	require.Equal(t, 1, second.AISampleTotal)
	require.Equal(t, 1, second.AIJudged)
	require.Equal(t, 0, second.AINew)
	require.Equal(t, 1, second.AICached)
	require.Equal(t, 0, second.AIUnjudged)
}

// 预览固定取前 previewAIJudgeMaxCalls(40) 条样本：其余按「超出本次预览样本上限」分项报出来；
// 同条件再点预览全部命中缓存、不再调模型。
func TestFilterGuard_PreviewSampleCap(t *testing.T) {
	ai := &guardAI{jev: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()

	feed := fixture.seedFeed(t, "预览上限源")
	for i := 0; i < 45; i++ {
		fixture.seedEntry(t, feed.ID, "hash-cap-"+string(rune('a'+i%26))+string(rune('a'+i/26)), "寒潮预警", "寒潮今晚来袭，注意保暖。")
	}

	preview, err := fixture.service.Preview(ctx, service.FilterWriteParams{
		Kind:      model.FilterKindRule,
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldIntent,
			Operator: model.FilterOpMatches,
			Value:    "天气预警",
		}},
		Actions: model.FilterActions{Mute: true},
	}, 50)
	require.NoError(t, err)
	require.Equal(t, 40, ai.Calls(), "一次预览最多新判 40 条样本")
	require.Equal(t, 45, preview.AISampleTotal)
	require.Equal(t, 40, preview.AIJudged)
	require.Equal(t, 40, preview.AINew)
	require.Equal(t, 0, preview.AICached)
	require.Equal(t, 5, preview.AIUnjudged)
	require.NotEmpty(t, preview.AISkipReasons)
	require.Contains(t, strings.Join(preview.AISkipReasons, "；"), "超出本次预览样本上限")
	require.Contains(t, strings.Join(preview.AISkipReasons, "；"), "前 40 条")

	second, err := fixture.service.Preview(ctx, service.FilterWriteParams{
		Kind:      model.FilterKindRule,
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldIntent,
			Operator: model.FilterOpMatches,
			Value:    "天气预警",
		}},
		Actions: model.FilterActions{Mute: true},
	}, 50)
	require.NoError(t, err)
	require.Equal(t, 40, ai.Calls(), "同条件再点预览不应再调模型")
	require.Equal(t, 40, second.AIJudged)
	require.Equal(t, 0, second.AINew)
	require.Equal(t, 40, second.AICached)
	require.Equal(t, 5, second.AIUnjudged)
}

// —— 按视图范围 ——

func viewScopeParams(viewID int64, ruleConditions []model.FilterCondition, actions model.FilterActions) service.FilterWriteParams {
	return service.FilterWriteParams{
		Name:       "按视图规则",
		ScopeType:  model.FilterScopeView,
		ScopeID:    &viewID,
		Conditions: ruleConditions,
		Actions:    actions,
	}
}

// 按视图范围校验：必须指向已存在的视图、视图不能按视图、不能指向自己/普通规则。
func TestFilterScopeView_Validation(t *testing.T) {
	fixture := newGuardFixture(t, nil)
	ctx := context.Background()
	feed := fixture.seedFeed(t, "源")

	view := fixture.create(t, service.FilterWriteParams{
		Name:       "天气视图",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeFeed,
		ScopeID:    &feed.ID,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "天气"}},
	})

	// 指向视图：合法
	rule := fixture.create(t, viewScopeParams(view.ID, []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "寒潮"}}, model.FilterActions{Mute: true}))
	require.Equal(t, model.FilterScopeView, rule.ScopeType)
	require.NotNil(t, rule.ScopeID)
	require.Equal(t, view.ID, *rule.ScopeID)

	// 指向不存在的视图
	missing := int64(999999)
	_, err := fixture.service.Create(ctx, viewScopeParams(missing, []model.FilterCondition{{Field: model.FilterFieldAuthor, Operator: model.FilterOpContains, Value: "气象"}}, model.FilterActions{Mute: true}))
	require.ErrorIs(t, err, service.ErrInvalidFilter)

	// 指向普通规则（非视图）
	plainRule := fixture.create(t, service.FilterWriteParams{
		Name:       "普通规则",
		ScopeType:  model.FilterScopeAll,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}},
		Actions:    model.FilterActions{Star: true},
	})
	_, err = fixture.service.Create(ctx, viewScopeParams(plainRule.ID, []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}}, model.FilterActions{Mute: true}))
	require.ErrorIs(t, err, service.ErrInvalidFilter)

	// 视图自身按视图：拒绝
	_, err = fixture.service.Create(ctx, service.FilterWriteParams{
		Name:       "嵌套视图",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeView,
		ScopeID:    &view.ID,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}},
	})
	require.ErrorIs(t, err, service.ErrInvalidFilter)

	// 更新时不能指向自己
	_, err = fixture.service.Update(ctx, rule.ID, viewScopeParams(rule.ID, []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "寒潮"}}, model.FilterActions{Mute: true}))
	require.ErrorIs(t, err, service.ErrInvalidFilter)

	// 校验函数本身：缺 scopeID / 视图按视图
	require.ErrorIs(t, service.ValidateFilterParamsBody(service.FilterWriteParams{
		Kind:       model.FilterKindRule,
		ScopeType:  model.FilterScopeView,
		ScopeID:    nil,
		Actions:    model.FilterActions{Mute: true},
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}},
	}), service.ErrInvalidFilter)
	require.ErrorIs(t, service.ValidateFilterParamsBody(service.FilterWriteParams{
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeView,
		ScopeID:    &view.ID,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}},
	}), service.ErrInvalidFilter)
}

// 按视图范围在预览 / 回溯 / 入库三处口径一致：视图自身范围 + 视图条件 + 规则条件 都满足才命中。
func TestFilterScopeView_MatchesInPreviewHistoryAndIntake(t *testing.T) {
	fixture := newGuardFixture(t, nil)
	ctx := context.Background()
	feedA := fixture.seedFeed(t, "源A")
	feedB := fixture.seedFeed(t, "源B")

	// 历史条目：A 命中视图、A 不命中视图、B 同条件但不在视图范围
	hitHistory := fixture.seedEntry(t, feedA.ID, "h-hit-view", "寒潮天气预警", "寒潮来袭，注意保暖。")
	_, err := fixture.db.Exec("UPDATE entries SET author = ? WHERE id = ?", "气象台", hitHistory.ID)
	require.NoError(t, err)
	missHistory := fixture.seedEntry(t, feedA.ID, "h-miss-view", "读书笔记", "今天读完一本书。")
	otherFeedHistory := fixture.seedEntry(t, feedB.ID, "h-other-feed", "寒潮天气预警", "寒潮来袭，注意保暖。")

	view := fixture.create(t, service.FilterWriteParams{
		Name:       "A 源天气视图",
		Kind:       model.FilterKindView,
		ScopeType:  model.FilterScopeFeed,
		ScopeID:    &feedA.ID,
		Conditions: []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "天气"}},
	})
	rule := fixture.create(t, viewScopeParams(view.ID, []model.FilterCondition{{Field: model.FilterFieldAuthor, Operator: model.FilterOpContains, Value: "气象"}}, model.FilterActions{Mute: true}))

	// 预览：只命中「A 源 + 标题含天气 + 作者含气象」那条
	preview, err2 := fixture.service.Preview(ctx, viewScopeParams(view.ID, rule.Conditions, rule.Actions), 50)
	require.NoError(t, err2)
	require.Equal(t, 1, preview.MatchedCount)

	// 预览：目标视图被删/不存在应报 ErrInvalidFilter
	badID := int64(424242)
	_, err = fixture.service.Preview(ctx, viewScopeParams(badID, rule.Conditions, rule.Actions), 50)
	require.ErrorIs(t, err, service.ErrInvalidFilter)

	// 回溯：只静音历史里那条命中的
	scanned, applied, err := fixture.service.ApplyToHistory(ctx, rule.ID, 50)
	require.NoError(t, err)
	require.Equal(t, 2, scanned, "扫描范围跟视图自身范围走（只剩 A 源两条）")
	require.Equal(t, 1, applied)
	require.True(t, fixture.reloadEntry(t, hitHistory.ID).Muted)
	require.False(t, fixture.reloadEntry(t, missHistory.ID).Muted)
	require.False(t, fixture.reloadEntry(t, otherFeedHistory.ID).Muted)

	// 入库：新条目走同一口径
	intakeHit := fixture.seedEntry(t, feedA.ID, "h-intake-hit", "暴雨天气提醒", "暴雨天气提醒。")
	// 作者补成气象，满足规则条件
	_, err = fixture.db.Exec("UPDATE entries SET author = ? WHERE id = ?", "气象台", intakeHit.ID)
	require.NoError(t, err)
	intakeEntry, err := fixture.entries.GetByID(ctx, intakeHit.ID)
	require.NoError(t, err)
	appliedIntake, err := fixture.service.ApplyToEntries(ctx, feedA, []model.Entry{intakeEntry})
	require.NoError(t, err)
	require.Equal(t, 1, appliedIntake)
	require.True(t, fixture.reloadEntry(t, intakeHit.ID).Muted)
}

// 按视图范围里带 AI（intent）条件：Jev 短正文可在视图条件里判定，规则照样静音；AI 缓存命中后不再重复调用。
func TestFilterScopeView_AIInsideViewUsesJudgeRun(t *testing.T) {
	ai := &guardAI{jev: true, intentMatched: true}
	fixture := newGuardFixture(t, ai)
	ctx := context.Background()
	feed := fixture.seedFeed(t, "短讯源")

	shortBody := "寒潮今晚来袭，多地气温骤降 8℃，气象台发布大风蓝色预警，请市民注意防寒保暖。"
	entry := fixture.seedEntry(t, feed.ID, "h-view-ai", "寒潮预警", shortBody)
	require.Less(t, len([]rune(shortBody)), 400)

	view := fixture.create(t, service.FilterWriteParams{
		Name:      "天气意图视图",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Conditions: []model.FilterCondition{{
			Field:    model.FilterFieldIntent,
			Operator: model.FilterOpMatches,
			Value:    "天气预警、寒潮降温",
		}},
	})
	rule := fixture.create(t, viewScopeParams(view.ID, []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "寒潮"}}, model.FilterActions{Mute: true}))

	scanned, applied, err := fixture.service.ApplyToHistory(ctx, rule.ID, 50)
	require.NoError(t, err)
	require.Equal(t, 1, scanned)
	require.Equal(t, 1, applied)
	require.Equal(t, 1, ai.Calls(), "视图里的 intent 条件走同一个 judge run")
	require.True(t, fixture.reloadEntry(t, entry.ID).Muted)
	lastErr := fixture.reloadFilter(t, rule.ID).LastError
	if lastErr != nil {
		require.NotContains(t, *lastErr, "正文短于")
	}
}
