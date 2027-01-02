package service_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"
	"krss/backend/internal/repository"
	"krss/backend/internal/service"
)

func makeActiveCorrection(t *testing.T, entryID, feedbackID, feedID int64, feedTitle, title, content string, origQuality, corrQuality int, origCat, corrCat, reason, note string, correctedAt time.Time) repository.ActiveQualityCorrection {
	t.Helper()
	details, err := json.Marshal(map[string]any{"rubric": "krss-quality-rubric-v2", "scoreVersion": "krss-quality-score-v2"})
	require.NoError(t, err)
	snapshot, err := json.Marshal(map[string]any{
		"quality": origQuality, "category": origCat, "isAd": false, "isClickbait": false,
		"details": string(details), "rubricVersion": "krss-quality-rubric-v2", "scoreVersion": "krss-quality-score-v2",
		"scoredAt": correctedAt.Add(-time.Hour).Format(time.RFC3339),
	})
	require.NoError(t, err)
	correction, err := json.Marshal(map[string]any{
		"corrected": true, "actions": []string{"too_high"}, "reason": reason, "note": note,
		"updatedAt": correctedAt.Format(time.RFC3339),
	})
	require.NoError(t, err)
	return repository.ActiveQualityCorrection{
		Quality: model.EntryAIQuality{
			EntryID: entryID, Quality: corrQuality, Category: corrCat,
			AISnapshot: string(snapshot), Corrected: true, Correction: string(correction),
			CorrectedAt: correctedAt,
		},
		FeedbackID: feedbackID, FeedID: feedID, FeedTitle: feedTitle,
		Title: title, ContentExcerpt: content,
	}
}

func TestBuildQualityCorrectionGuidance_SimilarityLimitExclusionsAndTrace(t *testing.T) {
	now := time.Date(2027, 1, 2, 9, 0, 0, 0, time.UTC)
	records := []repository.ActiveQualityCorrection{
		// 自身条目永远排除，即使同来源同标题。
		makeActiveCorrection(t, 100, 1, 1, "数码评测站", "机械键盘实测：十款横评", "机械键盘轴体手感延迟实测", 70, 40, "评测", "评测", "low_info", "自身", now),
		// corrected=false 防御性排除。
		func() repository.ActiveQualityCorrection {
			r := makeActiveCorrection(t, 101, 2, 1, "数码评测站", "机械键盘实测 A", "机械键盘轴体手感延迟实测", 70, 40, "评测", "评测", "low_info", "已恢复 AI", now)
			r.Quality.Corrected = false
			return r
		}(),
		makeActiveCorrection(t, 201, 11, 1, "数码评测站", "机械键盘轴体手感实测", "这次实测了机械键盘的轴体、延迟与做工，给出购买建议。", 71, 61, "评测", "评测", "low_info", "只是演示片段", now.Add(time.Minute)),
		makeActiveCorrection(t, 202, 12, 1, "数码评测站", "机械键盘延迟专项测试", "键盘实测延迟数据和轴体体验。", 72, 62, "评测", "评测", "clickbait", "标题略夸大", now.Add(2*time.Minute)),
		makeActiveCorrection(t, 203, 13, 2, "外设频道", "十款机械键盘实测对比", "机械键盘轴体手感、延迟、做工横评。", 68, 58, "评测", "教程", "category_mismatch", "应该是教程", now.Add(3*time.Minute)),
		makeActiveCorrection(t, 204, 14, 3, "其他来源", "机械键盘选购经验", "关于机械键盘轴体与延迟的实测分享。", 65, 55, "评测", "评测", "low_info", "", now.Add(4*time.Minute)),
		makeActiveCorrection(t, 205, 15, 4, "无关来源", "周末露营装备清单", "帐篷睡袋和户外炉具推荐，完全无关的内容。", 80, 70, "新闻资讯", "新闻资讯", "low_info", "", now.Add(5*time.Minute)),
	}
	guidance := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: records}, service.QualityGuidanceQuery{
		EntryID: 100, FeedID: 1, FeedTitle: "数码评测站", Category: "评测",
		Title: "深度评测：机械键盘实测", Content: "我们实测了十款机械键盘的轴体手感、延迟与做工，附购买建议。",
	})
	require.NotNil(t, guidance)
	require.Equal(t, service.QualityCorrectionGuidanceVersion, guidance.Version)
	require.LessOrEqual(t, guidance.Count, 4, "最多注入 4 条样例")
	require.Equal(t, len(guidance.Examples), guidance.Count)
	require.Equal(t, len(guidance.IDs), guidance.Count)
	require.LessOrEqual(t, utf8.RuneCountInString(guidance.PromptBlock), 1200)
	require.Contains(t, guidance.PromptBlock, service.QualityCorrectionGuidanceVersion)
	require.Contains(t, guidance.PromptBlock, "数码评测站")
	require.Contains(t, guidance.PromptBlock, "信息量低(low_info)")
	require.Contains(t, guidance.PromptBlock, "只是演示片段")

	for _, ref := range guidance.Examples {
		require.NotEqual(t, int64(100), ref.EntryID, "不能检索自身")
		require.NotEqual(t, int64(101), ref.EntryID, "不能检索已恢复 AI 的记录")
		require.NotEqual(t, int64(205), ref.EntryID, "完全无关的样例不能注入")
		require.Greater(t, ref.FeedbackID, int64(0))
		require.Equal(t, "krss-quality-rubric-v2", ref.RubricVersion)
		require.Equal(t, "krss-quality-score-v2", ref.ScoreVersion)
		require.False(t, ref.CorrectedAt == "", "纠错时间应带出")
		require.NotEmpty(t, ref.MatchReason)
	}
	// 同来源两条排在最前（两条改变模式/原因不同，未误判为重复）。
	firstTwo := map[int64]bool{guidance.Examples[0].EntryID: true, guidance.Examples[1].EntryID: true}
	require.True(t, firstTwo[201] && firstTwo[202], "同来源样例应排在前面，实际 %v", firstTwo)

	record := guidance.GuidanceDetailsRecord(true, "typesafe", "")
	require.Equal(t, service.QualityCorrectionGuidanceVersion, record["version"])
	require.Equal(t, true, record["applied"])
	require.Equal(t, "typesafe", record["mode"])
	require.Equal(t, guidance.Count, record["count"])
	require.Equal(t, guidance.IDs, record["ids"])
	require.Equal(t, guidance.EntryIDs, record["entryIds"])
	require.Equal(t, utf8.RuneCountInString(guidance.PromptBlock), record["promptChars"])
}

type activeCorrectionsReaderStub struct {
	records []repository.ActiveQualityCorrection
	err     error
}

func (s activeCorrectionsReaderStub) ListActiveCorrections(context.Context, int) ([]repository.ActiveQualityCorrection, error) {
	if s.err != nil {
		return nil, s.err
	}
	return s.records, nil
}

func TestBuildQualityCorrectionGuidance_DedupAndConflict(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	query := service.QualityGuidanceQuery{
		EntryID: 999, FeedID: 1, Category: "评测", Title: "机械键盘实测", Content: "机械键盘轴体手感延迟实测内容。",
	}
	// 同一上下文 + 同一改变模式：只留最新一条。
	duplicateA := makeActiveCorrection(t, 301, 21, 1, "数码评测站", "机械键盘A", "机械键盘轴体延迟", 70, 60, "评测", "评测", "low_info", "旧", now)
	duplicateB := makeActiveCorrection(t, 302, 22, 1, "数码评测站", "机械键盘B", "机械键盘轴体延迟", 70, 60, "评测", "评测", "low_info", "新", now.Add(time.Hour))
	guidance := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: []repository.ActiveQualityCorrection{duplicateA, duplicateB}}, query)
	require.NotNil(t, guidance)
	require.Equal(t, 1, guidance.Count, "重复模式只保留一条样例")
	require.Equal(t, []int64{22}, guidance.IDs, "保留更新的那条")
	require.Equal(t, 1, guidance.SkippedDuplicates)
	require.NotContains(t, guidance.PromptBlock, "机械键盘A")

	// 同一上下文出现方向相反的纠错：整组跳过，不把模型往两边拉。
	conflict := makeActiveCorrection(t, 303, 23, 1, "数码评测站", "机械键盘C", "机械键盘轴体延迟", 60, 70, "评测", "评测", "low_info", "偏低", now.Add(2*time.Hour))
	conflicting := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: []repository.ActiveQualityCorrection{duplicateA, conflict}}, query)
	require.Nil(t, conflicting, "冲突样例整组丢弃后无可用引导")
}

func TestBuildQualityCorrectionGuidance_CategoryKeywordAndFallback(t *testing.T) {
	now := time.Date(2027, 1, 2, 11, 0, 0, 0, time.UTC)
	records := []repository.ActiveQualityCorrection{
		makeActiveCorrection(t, 401, 31, 10, "露营频道", "周末露营装备清单", "帐篷睡袋与炉具推荐。", 75, 65, "教程", "教程", "low_info", "同分类但无关标题", now),
		makeActiveCorrection(t, 402, 32, 11, "数据库周刊", "SQLite 索引优化与 EXPLAIN 教程", "讲解 SQLite 索引与查询计划。", 70, 60, "评测", "教程", "category_mismatch", "", now.Add(time.Minute)),
		makeActiveCorrection(t, 403, 33, 12, "无关频道", "今天买菜做啥", "西红柿炒蛋菜谱。", 80, 70, "观点评论", "观点评论", "low_info", "", now.Add(2*time.Minute)),
		// 跨来源/跨分类弱重叠（零散通用词 + URL/HTML 残片）不能靠碰巧 2~3 个 bigram 混入。
		makeActiveCorrection(t, 404, 34, 13, "随手分享", "今天的随手记录", `直接发给朋友看 https://example.com/a.png <img src="https://cdn.example.com/x.jpg"> 服务还行，有点意思，欢迎关注。`, 75, 65, "观点评论", "观点评论", "low_info", "", now.Add(3*time.Minute)),
	}
	guidance := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: records}, service.QualityGuidanceQuery{
		EntryID: 500, Category: "教程", Title: "数据库索引优化教程", Content: "讲解 SQLite 索引的创建、EXPLAIN 查询计划与常见误区，直接发给同事参考，服务稳定，https://example.com/guide。",
	})
	require.NotNil(t, guidance)
	require.Equal(t, 2, guidance.Count)
	ids := map[int64]bool{}
	for _, ref := range guidance.Examples {
		ids[ref.EntryID] = true
	}
	require.True(t, ids[401], "同分类样例应命中")
	require.True(t, ids[402], "关键词/标题重叠样例应命中")
	require.False(t, ids[403], "无重叠样例不能混入")
	require.False(t, ids[404], "跨来源/跨分类的弱关键词重叠与 URL/HTML 残片不能混入")
	require.Contains(t, guidance.Examples[0].MatchReason+guidance.Examples[1].MatchReason, "same_category")
	require.Contains(t, guidance.Examples[0].MatchReason+guidance.Examples[1].MatchReason, "keyword_overlap")

	// 没有任何相似样例时不注入，避免越学越偏。
	none := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: records[:0]}, service.QualityGuidanceQuery{EntryID: 500, Title: "数据库", Content: "内容"})
	require.Nil(t, none)

	// 空引导的 details 记录仍带引导版本和 0 条数，便于回溯「查过但没用上」。
	emptyRecord := (*service.QualityCorrectionGuidance)(nil).GuidanceDetailsRecord(false, "model", "no-similar-active-corrections")
	require.Equal(t, service.QualityCorrectionGuidanceVersion, emptyRecord["version"])
	require.Equal(t, 0, emptyRecord["count"])
	require.Equal(t, false, emptyRecord["applied"])
	require.Equal(t, "no-similar-active-corrections", emptyRecord["reason"])
}

type guidanceFakeRepo struct {
	active   []repository.ActiveQualityCorrection
	existing map[int64]model.EntryAIQuality
	saved    []model.EntryAIQuality
}

func (r *guidanceFakeRepo) Save(_ context.Context, q model.EntryAIQuality) error {
	r.saved = append(r.saved, q)
	if r.existing == nil {
		r.existing = map[int64]model.EntryAIQuality{}
	}
	r.existing[q.EntryID] = q
	return nil
}
func (r *guidanceFakeRepo) GetBatch(_ context.Context, ids []int64) (map[int64]model.EntryAIQuality, error) {
	out := map[int64]model.EntryAIQuality{}
	for _, id := range ids {
		if q, ok := r.existing[id]; ok {
			out[id] = q
		}
	}
	return out, nil
}
func (r *guidanceFakeRepo) ListRecent(context.Context, int) ([]repository.RecentQualityRecord, error) {
	return nil, nil
}
func (r *guidanceFakeRepo) ListActiveCorrections(context.Context, int) ([]repository.ActiveQualityCorrection, error) {
	return r.active, nil
}

type guidanceFakeAI struct {
	gotGuidance *service.QualityCorrectionGuidance
	called      bool
}

func (f *guidanceFakeAI) JudgeQuality(context.Context, string, string) (*service.QualityScore, error) {
	f.called = true
	return &service.QualityScore{Quality: 42, Category: "评测", Details: map[string]any{}}, nil
}
func (f *guidanceFakeAI) JudgeQualityWithGuidance(_ context.Context, _ string, _ string, guidance *service.QualityCorrectionGuidance) (*service.QualityScore, error) {
	f.called = true
	f.gotGuidance = guidance
	details := map[string]any{}
	if guidance != nil {
		details["correctionGuidance"] = guidance.GuidanceDetailsRecord(true, "typesafe", "")
	}
	return &service.QualityScore{Quality: 42, Category: "评测", Details: details}, nil
}
func (f *guidanceFakeAI) QualitySceneReady(context.Context) bool { return true }

func TestScoreEntryToRepo_PassesLocalCorrectionGuidanceAndPersistsTrace(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	active := []repository.ActiveQualityCorrection{
		makeActiveCorrection(t, 601, 61, 7, "数码评测站", "Type-C 扩展坞实测", "实测扩展坞的接口、发热和稳定性，给购买建议。", 66, 56, "评测", "评测", "low_info", "只是演示片段", now),
	}
	repo := &guidanceFakeRepo{
		active: active,
		existing: map[int64]model.EntryAIQuality{
			602: {EntryID: 602, Quality: 70, Category: "评测"},
		},
	}
	ai := &guidanceFakeAI{}
	title := "Type-C 扩展坞实测：接口与发热"
	content := "我们实测了六款 Type-C 扩展坞的接口带宽、发热和稳定性，并给出购买建议和避坑说明。"
	entry := model.Entry{ID: 602, FeedID: 7, Title: &title, Content: &content}
	score, err := service.ScoreEntryToRepo(context.Background(), ai, repo, entry)
	require.NoError(t, err)
	require.Equal(t, 42, score.Quality)
	require.True(t, ai.called)
	require.NotNil(t, ai.gotGuidance, "新文章打分前应检索到同来源/同分类的生效纠错样例")
	require.Equal(t, 1, ai.gotGuidance.Count)
	require.Equal(t, []int64{61}, ai.gotGuidance.IDs)
	require.Len(t, repo.saved, 1)
	require.Contains(t, repo.saved[0].Details, `"correctionGuidance"`)
	require.Contains(t, repo.saved[0].Details, service.QualityCorrectionGuidanceVersion)
	require.NotEmpty(t, repo.saved[0].AISnapshot)
}

func TestScoreEntryToRepo_NoSimilarCorrectionsDoesNotInject(t *testing.T) {
	title := "独立文章标题"
	content := "这是一篇和已有纠错来源、分类、关键词都无关的完整文章正文，用来确认不会凭空注入本地纠错引导。"
	repo := &guidanceFakeRepo{}
	ai := &guidanceFakeAI{}
	entry := model.Entry{ID: 700, FeedID: 99, Title: &title, Content: &content}
	_, err := service.ScoreEntryToRepo(context.Background(), ai, repo, entry)
	require.NoError(t, err)
	require.True(t, ai.called)
	require.Nil(t, ai.gotGuidance)
}

func TestBuildQualityCorrectionGuidance_PromptTruncatesLongNote(t *testing.T) {
	now := time.Date(2027, 1, 2, 13, 0, 0, 0, time.UTC)
	active := makeActiveCorrection(t, 801, 71, 8, "数码评测站", strings.Repeat("长标题", 20), "机械键盘轴体实测", 70, 60, "评测", "评测", "low_info", strings.Repeat("备注很长", 50), now)
	guidance := service.BuildQualityCorrectionGuidance(context.Background(), activeCorrectionsReaderStub{records: []repository.ActiveQualityCorrection{active}}, service.QualityGuidanceQuery{
		EntryID: 802, FeedID: 8, Title: "机械键盘实测", Content: "机械键盘轴体手感与延迟。",
	})
	require.NotNil(t, guidance)
	require.LessOrEqual(t, utf8.RuneCountInString(guidance.Examples[0].Title), 36)
	require.LessOrEqual(t, utf8.RuneCountInString(guidance.Examples[0].Note), 48)
	require.LessOrEqual(t, utf8.RuneCountInString(guidance.PromptBlock), 1200)
}

var _ = fmt.Sprintf
