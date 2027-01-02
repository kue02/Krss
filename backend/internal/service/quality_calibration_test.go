package service_test

import (
	"strings"
	"testing"
	"time"

	"krss/backend/internal/repository"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
)

func TestAnalyzeQualityCorrections_PatternsCandidatesAndNoSilentGlobalChange(t *testing.T) {
	now := time.Date(2027, 1, 2, 14, 0, 0, 0, time.UTC)
	records := []repository.ActiveQualityCorrection{
		makeActiveCorrection(t, 1001, 101, 1, "数码评测站", "机械键盘实测 A", "机械键盘轴体实测内容", 70, 60, "评测", "评测", "low_info", "信息密度不够", now),
		makeActiveCorrection(t, 1002, 102, 1, "数码评测站", "机械键盘实测 B", "机械键盘轴体实测内容", 72, 62, "评测", "评测", "low_info", "", now.Add(time.Minute)),
		makeActiveCorrection(t, 1003, 103, 1, "数码评测站", "机械键盘实测 C", "机械键盘轴体实测内容", 68, 63, "评测", "评测", "clickbait", "", now.Add(2*time.Minute)),
		makeActiveCorrection(t, 1004, 104, 2, "新闻周刊", "行业观察 A", "行业观察正文", 65, 65, "教程", "新闻资讯", "category_mismatch", "", now),
		makeActiveCorrection(t, 1005, 105, 2, "新闻周刊", "行业观察 B", "行业观察正文", 65, 65, "教程", "新闻资讯", "category_mismatch", "", now.Add(time.Minute)),
		makeActiveCorrection(t, 1006, 106, 3, "偶发来源", "只纠错一次", "偶发内容", 80, 78, "评测", "评测", "low_info", "", now),
		func() repository.ActiveQualityCorrection {
			r := makeActiveCorrection(t, 1007, 107, 1, "数码评测站", "已恢复 AI", "机械键盘实测内容", 70, 60, "评测", "评测", "low_info", "", now)
			r.Quality.Corrected = false
			return r
		}(),
		func() repository.ActiveQualityCorrection {
			r := makeActiveCorrection(t, 1008, 108, 1, "数码评测站", "无快照", "无快照", 70, 60, "评测", "评测", "low_info", "", now)
			r.Quality.AISnapshot = ""
			return r
		}(),
	}
	report := service.AnalyzeQualityCorrections(records, service.QualityCalibrationOptions{
		MinCount:    2,
		GeneratedAt: now,
		FixedRegressionSamples: &service.QualityCalibrationDatasetInfo{
			Path: "docs/dev/evidence/quality-eval-20270102/samples-240.jsonl", Count: 240, SHA256: "fixed-sha",
		},
	})
	require.Equal(t, service.QualityCalibrationReportVersion, report.ReportVersion)
	require.Equal(t, service.QualityCorrectionGuidanceVersion, report.GuidanceVersion)
	require.Equal(t, "krss-quality-rubric-v2", report.BaseRubricVersion)
	require.Equal(t, "krss-quality-score-v2", report.BaseScoreVersion)
	require.Equal(t, 6, report.ActiveCorrectionCount, "已恢复 AI 的不计入")
	require.Equal(t, 1, report.SkipsInvalidSnapshot)
	require.Equal(t, 4, report.DirectionCounts["lower"])
	require.Equal(t, 2, report.DirectionCounts["unchanged"])
	require.Equal(t, 3, report.ReasonCounts["low_info"])
	require.Equal(t, 2, report.ReasonCounts["category_mismatch"])
	require.Equal(t, 2, report.CategoryTransitions["教程→新闻资讯"])
	require.Equal(t, 2, report.CategoryChanged)
	require.Equal(t, 0, report.AdChanged)
	require.Equal(t, 0, report.ClickbaitChanged)
	require.Equal(t, 4, report.ScoreChanged)

	// 来源模式：同来源 3 次纠错，判高下调、主因信息量低；只纠错一次的来源不重复但保留观测。
	feedByKey := map[string]service.QualityCalibrationPattern{}
	for _, p := range report.FeedPatterns {
		feedByKey[p.Key] = p
	}
	feed1, ok := feedByKey["feed:1"]
	require.True(t, ok)
	require.True(t, feed1.Repeated)
	require.Equal(t, 3, feed1.Count)
	require.Equal(t, "数码评测站", feed1.Label)
	require.Equal(t, "low_info", feed1.DominantReason)
	require.Equal(t, 3, feed1.Directions["lower"])
	require.InDelta(t, -8.33, feed1.AvgQualityDelta, 0.01)
	require.Contains(t, feed1.CandidateHint, "数码评测站")
	require.Contains(t, feed1.CandidateHint, "判高下调")
	feed3 := feedByKey["feed:3"]
	require.False(t, feed3.Repeated)
	require.Empty(t, feed3.CandidateHint)

	// 分类模式：原判「评测」反复被纠错；教程→新闻资讯的边界变化也被记录。
	catByKey := map[string]service.QualityCalibrationPattern{}
	for _, p := range report.CategoryPatterns {
		catByKey[p.Key] = p
	}
	require.True(t, catByKey["category:评测"].Repeated)
	require.Equal(t, 4, catByKey["category:评测"].Count)
	require.True(t, catByKey["category:教程"].Repeated)
	require.Equal(t, 2, catByKey["category:教程"].CategoryTransitions["教程→新闻资讯"])

	reasonByKey := map[string]service.QualityCalibrationPattern{}
	for _, p := range report.ReasonPatterns {
		reasonByKey[p.Key] = p
	}
	require.False(t, reasonByKey["reason:clickbait"].Repeated)
	require.True(t, reasonByKey["reason:low_info"].Repeated)
	require.True(t, reasonByKey["reason:category_mismatch"].Repeated)

	// 候选：每条都是带版本的只读建议，不应用、不修改全局规则。
	require.NotEmpty(t, report.Candidates)
	for _, cand := range report.Candidates {
		require.False(t, cand.Applied)
		require.Equal(t, service.QualityCalibrationCandidateStatus, cand.Status)
		require.Equal(t, "krss-quality-rubric-v2", cand.BaseRubricVersion)
		require.True(t, strings.HasPrefix(cand.Version, "krss-quality-calibration-candidate-"))
		require.NotEmpty(t, cand.ID)
		require.NotEmpty(t, cand.ProposedText)
		require.GreaterOrEqual(t, cand.EvidenceCount, 2)
		require.Contains(t, cand.RequiresValidation, "correction_set_evaluation")
		require.Contains(t, cand.RequiresValidation, "fixed_regression_samples_evaluation")
		require.Contains(t, cand.RequiresValidation, "manual_approval")
	}
	require.Len(t, report.Candidates, 6, "来源2 + 分类2 + 原因2 重复模式")

	// 门禁：固定声明全局未改、候选未应用、验证未通过，需要纠错集 + 固定回归样本。
	gate := report.ValidationGate
	require.False(t, gate.GlobalRubricOrPromptChanged)
	require.False(t, gate.CandidatesApplied)
	require.False(t, gate.Passed)
	require.Equal(t, service.QualityCalibrationCandidateStatus, gate.Status)
	require.NotNil(t, gate.FixedRegressionSamples)
	require.Equal(t, 240, gate.FixedRegressionSamples.Count)
	require.Equal(t, "fixed-sha", gate.FixedRegressionSamples.SHA256)
	require.GreaterOrEqual(t, len(gate.RequiredChecks), 4)
	joined := strings.Join(gate.RequiredChecks, " | ")
	require.Contains(t, joined, "版本号")
	require.Contains(t, joined, "--correction-eval-out")
	require.Contains(t, joined, "--compare-baseline")
}

func TestAnalyzeQualityCorrections_BelowThresholdNoCandidate(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 0, 0, 0, time.UTC)
	records := []repository.ActiveQualityCorrection{
		makeActiveCorrection(t, 1101, 111, 1, "来源A", "机械键盘 A", "机械键盘实测内容", 70, 60, "评测", "评测", "low_info", "", now),
		makeActiveCorrection(t, 1102, 112, 1, "来源A", "机械键盘 B", "机械键盘实测内容", 70, 60, "评测", "评测", "low_info", "", now.Add(time.Minute)),
	}
	report := service.AnalyzeQualityCorrections(records, service.QualityCalibrationOptions{MinCount: 5, GeneratedAt: now})
	require.Equal(t, 2, report.ActiveCorrectionCount)
	require.Empty(t, report.Candidates, "未达重复阈值不输出候选修正")
	for _, p := range append(append(append([]service.QualityCalibrationPattern{}, report.FeedPatterns...), report.CategoryPatterns...), report.ReasonPatterns...) {
		require.False(t, p.Repeated)
		require.Empty(t, p.CandidateHint)
	}
	require.False(t, report.ValidationGate.Passed)
	require.False(t, report.ValidationGate.GlobalRubricOrPromptChanged)
}

func TestAnalyzeQualityCorrections_EmptyRecords(t *testing.T) {
	report := service.AnalyzeQualityCorrections(nil, service.QualityCalibrationOptions{MinCount: 2, GeneratedAt: time.Date(2027, 1, 2, 16, 0, 0, 0, time.UTC)})
	require.Equal(t, 0, report.ActiveCorrectionCount)
	require.Empty(t, report.FeedPatterns)
	require.Empty(t, report.CategoryPatterns)
	require.Empty(t, report.ReasonPatterns)
	require.Empty(t, report.Candidates)
	require.False(t, report.ValidationGate.Passed)
	require.NotEmpty(t, report.Notes)
}
