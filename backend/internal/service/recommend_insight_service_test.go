package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/repository"
)

type fakeInsightRepo struct {
	stats repository.DimensionFeedbackStats
}

func (f *fakeInsightRepo) FeedEngagedCounts(context.Context, time.Time, int64) (map[int64]int, error) {
	return map[int64]int{}, nil
}
func (f *fakeInsightRepo) ExplicitNegativeKeys(context.Context, time.Time) (repository.DislikeOverride, error) {
	return repository.DislikeOverride{}, nil
}
func (f *fakeInsightRepo) InterestAffinity(context.Context, time.Time) (repository.InterestAffinity, error) {
	return repository.InterestAffinity{}, nil
}
func (f *fakeInsightRepo) DimensionFeedbackStats(context.Context, time.Time) (repository.DimensionFeedbackStats, error) {
	return f.stats, nil
}

type fakePrefs struct {
	prefs *RecommendPreferences
}

func (f *fakePrefs) GetRecommendPreferences(context.Context) (*RecommendPreferences, error) {
	if f.prefs == nil {
		return defaultRecommendPreferences(), nil
	}
	return f.prefs, nil
}
func (f *fakePrefs) SetRecommendPreferences(_ context.Context, prefs *RecommendPreferences) error {
	f.prefs = prefs
	return nil
}

type fakeTagAdmin struct {
	tags    map[int64]repository.Tag
	updated []string
}

func (f *fakeTagAdmin) ListTags(context.Context, bool) ([]repository.Tag, error) {
	out := make([]repository.Tag, 0, len(f.tags))
	for _, tag := range f.tags {
		out = append(out, tag)
	}
	return out, nil
}
func (f *fakeTagAdmin) UpdateTag(_ context.Context, id int64, patch TagPatch) (repository.Tag, error) {
	tag := f.tags[id]
	if patch.Preference != nil {
		tag.Preference = *patch.Preference
		f.updated = append(f.updated, tag.Name+":"+*patch.Preference)
	}
	f.tags[id] = tag
	return tag, nil
}
func (f *fakeTagAdmin) GetEntryTags(context.Context, int64) ([]repository.EntryTag, error) {
	return nil, nil
}

type fakeShadowRepo struct {
	rules    map[int64]repository.ShadowRule
	stats    map[int64]repository.ShadowRuleStats
	nextID   int64
	statuses map[int64]string
}

func newFakeShadowRepo() *fakeShadowRepo {
	return &fakeShadowRepo{rules: map[int64]repository.ShadowRule{}, stats: map[int64]repository.ShadowRuleStats{}, statuses: map[int64]string{}, nextID: 1}
}
func (f *fakeShadowRepo) ListShadowRules(context.Context) ([]repository.ShadowRule, error) {
	out := make([]repository.ShadowRule, 0, len(f.rules))
	for _, r := range f.rules {
		out = append(out, r)
	}
	return out, nil
}
func (f *fakeShadowRepo) GetShadowRule(_ context.Context, id int64) (*repository.ShadowRule, error) {
	r, ok := f.rules[id]
	if !ok {
		return nil, nil
	}
	return &r, nil
}
func (f *fakeShadowRepo) CreateShadowRule(_ context.Context, rule repository.ShadowRule) (repository.ShadowRule, error) {
	rule.ID = f.nextID
	f.nextID++
	if rule.Status == "" {
		rule.Status = "shadow"
	}
	f.rules[rule.ID] = rule
	return rule, nil
}
func (f *fakeShadowRepo) UpdateShadowRuleStatus(_ context.Context, id int64, status string) error {
	r := f.rules[id]
	r.Status = status
	f.rules[id] = r
	f.statuses[id] = status
	return nil
}
func (f *fakeShadowRepo) DeleteShadowRule(_ context.Context, id int64) error {
	delete(f.rules, id)
	return nil
}
func (f *fakeShadowRepo) RecordShadowHits(context.Context, int64, []int64, time.Time) error {
	return nil
}
func (f *fakeShadowRepo) ShadowRuleStats(_ context.Context, id int64) (repository.ShadowRuleStats, error) {
	return f.stats[id], nil
}

func TestNormalizeShadowRule(t *testing.T) {
	if _, err := normalizeShadowRule(ShadowRuleInput{Dimension: "author", Value: "  GitHubDaily ", Effect: "more"}); err != nil {
		t.Fatalf("合法作者规则被拒: %v", err)
	}
	got, err := normalizeShadowRule(ShadowRuleInput{Name: " 观察 ", Dimension: "author", Value: "  GitHubDaily ", Effect: " more "})
	if err != nil {
		t.Fatal(err)
	}
	if got.Value != "githubdaily" || got.Name != "观察" || got.Effect != "more" {
		t.Fatalf("normalize = %+v", got)
	}
	bad := []ShadowRuleInput{
		{Dimension: "author", Value: "", Effect: "more"},
		{Dimension: "author", Value: "x", Effect: "focus"},
		{Dimension: "feed", Value: "abc", Effect: "more"},
		{Dimension: "feed", Value: "12", Effect: "ignore"},
		{Dimension: "tag", Value: "1", Effect: "more"},
		{Dimension: "tag", Value: "0", Effect: "focus"},
		{Dimension: "unknown", Value: "1", Effect: "more"},
	}
	for _, input := range bad {
		if _, err := normalizeShadowRule(input); !errors.Is(err, ErrInvalid) {
			t.Errorf("normalizeShadowRule(%+v) err = %v, want ErrInvalid", input, err)
		}
	}
}

func TestShadowRuleViewReadinessAndAgreement(t *testing.T) {
	repo := newFakeShadowRepo()
	tags := &fakeTagAdmin{tags: map[int64]repository.Tag{}}
	svc := NewRecommendInsightService(recommendInsightDeps{shadow: repo, tags: tags}).(*recommendInsightService)
	rule := repository.ShadowRule{ID: 1, Dimension: "author", Value: "githubdaily", Effect: "more", Status: "shadow"}

	repo.stats[1] = repository.ShadowRuleStats{Matches: 80, Positive: 49, Negative: 0}
	view := svc.shadowRuleView(context.Background(), rule, map[int64]repository.Tag{})
	if view.Ready {
		t.Fatal("标注不足 50 条不应 Ready")
	}
	repo.stats[1] = repository.ShadowRuleStats{Matches: 80, Positive: 49, Negative: 1}
	view = svc.shadowRuleView(context.Background(), rule, map[int64]repository.Tag{})
	if !view.Ready || view.Labeled != 50 || view.Agreement != 0.98 {
		t.Fatalf("49/50 应 Ready，view=%+v", view)
	}
	rule.Effect = "less"
	repo.stats[1] = repository.ShadowRuleStats{Matches: 80, Positive: 50, Negative: 0}
	view = svc.shadowRuleView(context.Background(), rule, map[int64]repository.Tag{})
	if view.Ready || view.Agreement != 0 {
		t.Fatalf("less 规则正反馈全一致不应 Ready，view=%+v", view)
	}
	repo.stats[1] = repository.ShadowRuleStats{Matches: 80, Positive: 0, Negative: 50}
	view = svc.shadowRuleView(context.Background(), rule, map[int64]repository.Tag{})
	if !view.Ready || view.Agreement != 1 {
		t.Fatalf("less 规则 50 条全一致应 Ready，view=%+v", view)
	}
}

func TestCreateShadowRuleValidatesAndRejectsLiveConflict(t *testing.T) {
	repo := newFakeShadowRepo()
	prefs := &fakePrefs{prefs: &RecommendPreferences{AuthorLevels: map[string]string{"githubdaily": "more"}, FeedLevels: map[string]string{}, TopicLevels: map[string]string{}}}
	tags := &fakeTagAdmin{tags: map[int64]repository.Tag{
		1: {ID: 1, Name: "AI 编程", Status: tagStatusActive},
		2: {ID: 2, Name: "候选标签", Status: tagStatusCandidate},
	}}
	svc := NewRecommendInsightService(recommendInsightDeps{shadow: repo, tags: tags, prefs: prefs})

	if _, err := svc.CreateShadowRule(context.Background(), ShadowRuleInput{Dimension: "author", Value: "GitHubDaily", Effect: "less"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("已有生效作者档位应 409 冲突，got %v", err)
	}
	if _, err := svc.CreateShadowRule(context.Background(), ShadowRuleInput{Dimension: "tag", Value: "2", Effect: "focus"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("候选标签应拒绝，got %v", err)
	}
	if _, err := svc.CreateShadowRule(context.Background(), ShadowRuleInput{Dimension: "tag", Value: "99", Effect: "focus"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("不存在标签应 404，got %v", err)
	}
	view, err := svc.CreateShadowRule(context.Background(), ShadowRuleInput{Name: "观察作者", Dimension: "author", Value: "Someone", Effect: "more"})
	if err != nil {
		t.Fatalf("合法影子规则创建失败: %v", err)
	}
	if view == nil || view.Status != "shadow" || view.Value != "someone" {
		t.Fatalf("view = %+v", view)
	}
}

func TestEnableShadowRuleChecksReadyAndLiveConflict(t *testing.T) {
	ctx := context.Background()
	repo := newFakeShadowRepo()
	rule, _ := repo.CreateShadowRule(ctx, repository.ShadowRule{ID: 1, Dimension: "author", Value: "githubdaily", Effect: "more", Status: "shadow"})
	prefs := &fakePrefs{prefs: defaultRecommendPreferences()}
	svc := NewRecommendInsightService(recommendInsightDeps{shadow: repo, prefs: prefs})

	if _, err := svc.EnableShadowRule(ctx, rule.ID); !errors.Is(err, ErrInvalid) {
		t.Fatalf("未达门槛启用应拒绝，got %v", err)
	}
	repo.stats[rule.ID] = repository.ShadowRuleStats{Matches: 60, Positive: 50, Negative: 0}
	prefs.prefs.AuthorLevels["githubdaily"] = "less" // 影子期间用户已在设置里手动配了反向档位
	if _, err := svc.EnableShadowRule(ctx, rule.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("已有 live 档位时启用应冲突，got %v", err)
	}
	delete(prefs.prefs.AuthorLevels, "githubdaily")
	view, err := svc.EnableShadowRule(ctx, rule.ID)
	if err != nil {
		t.Fatalf("达到门槛且无冲突应可启用: %v", err)
	}
	if view.Status != "active" || prefs.prefs.AuthorLevels["githubdaily"] != "more" {
		t.Fatalf("启用后 view=%+v prefs=%+v", view, prefs.prefs.AuthorLevels)
	}
	// 已启用幂等返回。
	if again, err := svc.EnableShadowRule(ctx, rule.ID); err != nil || again.Status != "active" {
		t.Fatalf("重复启用应幂等，view=%+v err=%v", again, err)
	}
}

func TestRuleSuggestionsAndApplyWritesSingleLiveConfig(t *testing.T) {
	ctx := context.Background()
	stats := repository.DimensionFeedbackStats{
		Feeds:   map[int64]repository.DimensionFeedback{10: {Positive: 3}},
		Authors: map[string]repository.DimensionFeedback{"githubdaily": {Positive: 2}},
		Tags:    map[int64]repository.DimensionFeedback{1: {Negative: 3}},
	}
	prefs := &fakePrefs{prefs: defaultRecommendPreferences()}
	tags := &fakeTagAdmin{tags: map[int64]repository.Tag{1: {ID: 1, Name: "AI 编程", Status: tagStatusActive}}}
	svc := NewRecommendInsightService(recommendInsightDeps{
		insights: &fakeInsightRepo{stats: stats}, prefs: prefs, tags: tags,
	})
	items, err := svc.ListRuleSuggestions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 {
		t.Fatalf("应生成 3 条建议，got %d: %+v", len(items), items)
	}
	if err := svc.ApplyRuleSuggestion(ctx, "author", "githubdaily", "more"); err != nil {
		t.Fatalf("采纳作者建议失败: %v", err)
	}
	if prefs.prefs.AuthorLevels["githubdaily"] != "more" {
		t.Fatalf("作者档位未写入 live 设置: %+v", prefs.prefs.AuthorLevels)
	}
	if err := svc.ApplyRuleSuggestion(ctx, "tag", "1", "less"); err != nil {
		t.Fatalf("采纳标签建议失败: %v", err)
	}
	if len(tags.updated) != 1 || tags.updated[0] != "AI 编程:less" {
		t.Fatalf("标签偏好未更新: %+v", tags.updated)
	}
	// 已生效后建议消失，重复采纳应被拒绝（防伪造 / 防过期）。
	if err := svc.ApplyRuleSuggestion(ctx, "author", "githubdaily", "more"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("重复采纳应拒绝，got %v", err)
	}
}

type fakeBriefingRepo struct {
	latest *repository.RecommendBriefing
}

func (f *fakeBriefingRepo) SaveRecommendBriefing(_ context.Context, briefing repository.RecommendBriefing) error {
	copy := briefing
	f.latest = &copy
	return nil
}
func (f *fakeBriefingRepo) GetLatestRecommendBriefing(context.Context) (*repository.RecommendBriefing, error) {
	return f.latest, nil
}

type fakeRecommendForBriefing struct {
	RecommendService
	result *RecommendResult
	calls  int
}

func (f *fakeRecommendForBriefing) ListRecommended(context.Context, int, int, RecommendQuery) (*RecommendResult, error) {
	f.calls++
	return f.result, nil
}

type fakeBriefingProfiles struct {
	profile *ReadingProfile
}

func (f *fakeBriefingProfiles) GetReadingProfile(context.Context) (*ReadingProfile, error) {
	return f.profile, nil
}

type fakeCompleter struct {
	calls  int
	answer string
}

func (f *fakeCompleter) CompleteRecommendProfile(context.Context, string, string) (string, error) {
	f.calls++
	return f.answer, nil
}

func TestGenerateBriefingCachesByProfileAndForce(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	title := "示例文章"
	rec := &fakeRecommendForBriefing{result: &RecommendResult{
		Entries: []model.Entry{{ID: 101, Title: &title}},
		Reasons: map[int64][]RecommendReason{101: {{Type: "topic", Label: "命中主题 · 科技"}}},
	}}
	briefings := &fakeBriefingRepo{}
	completer := &fakeCompleter{answer: "今天的简报内容"}
	svc := NewRecommendInsightService(recommendInsightDeps{
		rec: rec, briefings: briefings, completer: completer,
		profiles: &fakeBriefingProfiles{profile: &ReadingProfile{Learned: "想看：科技"}},
		now:      func() time.Time { return now },
	})

	first, err := svc.GenerateBriefing(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if !first.Available || first.Content != "今天的简报内容" || len(first.EntryIDs) != 1 || first.EntryIDs[0] != "101" {
		t.Fatalf("first = %+v", first)
	}
	if _, err := svc.GenerateBriefing(ctx, false); err != nil {
		t.Fatal(err)
	}
	if completer.calls != 1 || rec.calls != 1 {
		t.Fatalf("6 小时内同画像应复用缓存，completer=%d rec=%d", completer.calls, rec.calls)
	}
	if _, err := svc.GenerateBriefing(ctx, true); err != nil {
		t.Fatal(err)
	}
	if completer.calls != 2 {
		t.Fatalf("force 应绕过缓存，completer=%d", completer.calls)
	}
}
