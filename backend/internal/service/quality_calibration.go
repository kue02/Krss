package service

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"krss/backend/internal/repository"
)

// 低频离线校准：只读当前生效中的人工质量纠错，汇总重复错误模式并输出「候选」修正；
// 绝不自动修改全局 rubric / 提示词 / 设置，也不做模型重训。全局升级必须是带新版本号的
// 显式代码变更，并在纠错集 + 固定回归样本上跑 qualityeval 对比通过后再人工确认。
const (
	QualityCalibrationReportVersion   = "krss-quality-calibration-v1"
	QualityCalibrationDefaultMinCount = 2
	QualityCalibrationCandidateStatus = "candidate_only_not_applied"
	qualityCalibrationMaxCandidates   = 20
)

// QualityCalibrationDatasetInfo 可选校准输入数据集的只读元信息（路径、条数、sha256）。
type QualityCalibrationDatasetInfo struct {
	Path   string `json:"path,omitempty"`
	Count  int    `json:"count,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

// QualityCalibrationOptions 离线校准参数。
type QualityCalibrationOptions struct {
	MinCount               int
	FixedRegressionSamples *QualityCalibrationDatasetInfo
	BaselineResults        *QualityCalibrationDatasetInfo
	GeneratedAt            time.Time
}

// QualityCalibrationPattern 一类重复出现的错误模式（按来源 / 原判分类 / 原因聚合）。
type QualityCalibrationPattern struct {
	Scope               string         `json:"scope"`
	Key                 string         `json:"key"`
	Label               string         `json:"label"`
	Count               int            `json:"count"`
	Repeated            bool           `json:"repeated"`
	Directions          map[string]int `json:"directions"`
	AvgQualityDelta     float64        `json:"avgQualityDelta"`
	DominantReason      string         `json:"dominantReason,omitempty"`
	Reasons             map[string]int `json:"reasons,omitempty"`
	CategoryTransitions map[string]int `json:"categoryTransitions,omitempty"`
	EntryIDs            []int64        `json:"entryIds"`
	FeedbackIDs         []int64        `json:"feedbackIds,omitempty"`
	SampleNotes         []string       `json:"sampleNotes,omitempty"`
	CandidateHint       string         `json:"candidateHint,omitempty"`
}

// QualityCalibrationCandidate 候选的全局 rubric / 提示词修正建议（绝不自动应用）。
type QualityCalibrationCandidate struct {
	ID                  string   `json:"id"`
	Version             string   `json:"version"`
	BaseRubricVersion   string   `json:"baseRubricVersion"`
	Scope               string   `json:"scope"`
	PatternKey          string   `json:"patternKey"`
	PatternLabel        string   `json:"patternLabel"`
	Status              string   `json:"status"`
	ChangeType          string   `json:"changeType"`
	ProposedText        string   `json:"proposedText"`
	EvidenceCount       int      `json:"evidenceCount"`
	EvidenceEntryIDs    []int64  `json:"evidenceEntryIds"`
	EvidenceFeedbackIDs []int64  `json:"evidenceFeedbackIds,omitempty"`
	RequiresValidation  []string `json:"requiresValidation"`
	Applied             bool     `json:"applied"`
}

// QualityCalibrationValidationGate 全局升级门禁：报告固定声明未改全局规则，需先完成两类评测。
type QualityCalibrationValidationGate struct {
	GlobalRubricOrPromptChanged bool                           `json:"globalRubricOrPromptChanged"`
	CandidatesApplied           bool                           `json:"candidatesApplied"`
	BaseRubricVersion           string                         `json:"baseRubricVersion"`
	BaseScoreVersion            string                         `json:"baseScoreVersion"`
	Status                      string                         `json:"status"`
	RequiredChecks              []string                       `json:"requiredChecks"`
	ActiveCorrectionCount       int                            `json:"activeCorrectionCount"`
	FixedRegressionSamples      *QualityCalibrationDatasetInfo `json:"fixedRegressionSamples,omitempty"`
	BaselineResults             *QualityCalibrationDatasetInfo `json:"baselineResults,omitempty"`
	Passed                      bool                           `json:"passed"`
	Note                        string                         `json:"note"`
}

// QualityCalibrationReport 一次离线校准报告。
type QualityCalibrationReport struct {
	ReportVersion         string                           `json:"reportVersion"`
	GeneratedAt           string                           `json:"generatedAt"`
	GuidanceVersion       string                           `json:"guidanceVersion"`
	BaseRubricVersion     string                           `json:"baseRubricVersion"`
	BaseScoreVersion      string                           `json:"baseScoreVersion"`
	ActiveCorrectionCount int                              `json:"activeCorrectionCount"`
	SkipsInvalidSnapshot  int                              `json:"skippedInvalidSnapshot"`
	DirectionCounts       map[string]int                   `json:"directionCounts"`
	ReasonCounts          map[string]int                   `json:"reasonCounts"`
	ActionCounts          map[string]int                   `json:"actionCounts"`
	CategoryTransitions   map[string]int                   `json:"categoryTransitions"`
	ScoreChanged          int                              `json:"scoreChanged"`
	CategoryChanged       int                              `json:"categoryChanged"`
	AdChanged             int                              `json:"adChanged"`
	ClickbaitChanged      int                              `json:"clickbaitChanged"`
	FeedPatterns          []QualityCalibrationPattern      `json:"feedPatterns"`
	CategoryPatterns      []QualityCalibrationPattern      `json:"categoryPatterns"`
	ReasonPatterns        []QualityCalibrationPattern      `json:"reasonPatterns"`
	Candidates            []QualityCalibrationCandidate    `json:"candidates"`
	ValidationGate        QualityCalibrationValidationGate `json:"validationGate"`
	Notes                 []string                         `json:"notes"`
}

type qualityCalibrationBucket struct {
	scope       string
	key         string
	label       string
	entryIDs    []int64
	feedbackIDs []int64
	directions  map[string]int
	reasons     map[string]int
	transitions map[string]int
	deltas      []int
	notes       []string
	count       int
}

func newQualityCalibrationBucket(scope, key, label string) *qualityCalibrationBucket {
	return &qualityCalibrationBucket{
		scope:       scope,
		key:         key,
		label:       label,
		directions:  make(map[string]int),
		reasons:     make(map[string]int),
		transitions: make(map[string]int),
	}
}

// AnalyzeQualityCorrections 汇总生效中的纠错（调用方应只传 corrected=1 的记录），
// 找出达到阈值 minCount 的重复模式并生成候选修正 / 验证门禁；纯函数、无副作用。
func AnalyzeQualityCorrections(records []repository.ActiveQualityCorrection, opts QualityCalibrationOptions) QualityCalibrationReport {
	minCount := opts.MinCount
	if minCount <= 0 {
		minCount = QualityCalibrationDefaultMinCount
	}
	generatedAt := opts.GeneratedAt
	if generatedAt.IsZero() {
		generatedAt = time.Now()
	}
	report := QualityCalibrationReport{
		ReportVersion:       QualityCalibrationReportVersion,
		GeneratedAt:         generatedAt.Format(time.RFC3339),
		GuidanceVersion:     QualityCorrectionGuidanceVersion,
		BaseRubricVersion:   qualityRubricVersion,
		BaseScoreVersion:    qualityScoreVersion,
		DirectionCounts:     map[string]int{},
		ReasonCounts:        map[string]int{},
		ActionCounts:        map[string]int{},
		CategoryTransitions: map[string]int{},
		FeedPatterns:        make([]QualityCalibrationPattern, 0),
		CategoryPatterns:    make([]QualityCalibrationPattern, 0),
		ReasonPatterns:      make([]QualityCalibrationPattern, 0),
		Candidates:          make([]QualityCalibrationCandidate, 0),
		Notes: []string{
			"只统计当前生效中的纠错（entry_ai_quality.corrected=1）；已撤销、已恢复 AI 原判的条目不计入。",
			"离线校准只读数据库并输出候选修正/评测入口；不会写设置、不会静默改全局 rubric 或提示词，也不做模型重训。",
			"全局 rubric/提示词升级必须带新版本号，先在纠错集与固定回归样本上验证并人工确认后再改代码常量。",
		},
	}

	feedBuckets := make(map[string]*qualityCalibrationBucket)
	categoryBuckets := make(map[string]*qualityCalibrationBucket)
	reasonBuckets := make(map[string]*qualityCalibrationBucket)
	addToBucket := func(buckets map[string]*qualityCalibrationBucket, scope, key, label string, rec repository.ActiveQualityCorrection, direction, reason, transition, note string, delta int) {
		if buckets[key] == nil {
			buckets[key] = newQualityCalibrationBucket(scope, key, label)
		}
		b := buckets[key]
		b.count++
		b.entryIDs = append(b.entryIDs, rec.Quality.EntryID)
		if rec.FeedbackID > 0 {
			b.feedbackIDs = append(b.feedbackIDs, rec.FeedbackID)
		}
		b.directions[direction]++
		b.reasons[reason]++
		if transition != "" {
			b.transitions[transition]++
		}
		b.deltas = append(b.deltas, delta)
		if note != "" && len(b.notes) < 3 {
			b.notes = append(b.notes, note)
		}
	}

	for _, rec := range records {
		if !rec.Quality.Corrected {
			continue
		}
		snap := parseOriginalSnapshot(rec.Quality.AISnapshot)
		if strings.TrimSpace(rec.Quality.AISnapshot) == "" || (snap.Quality == 0 && snap.Category == "" && snap.Details == "") {
			report.SkipsInvalidSnapshot++
			continue
		}
		report.ActiveCorrectionCount++
		corr := parseCorrectionState(rec.Quality.Correction)
		delta := rec.Quality.Quality - snap.Quality
		direction := "unchanged"
		if delta < 0 {
			direction = "lower"
			report.ScoreChanged++
		} else if delta > 0 {
			direction = "raise"
			report.ScoreChanged++
		}
		report.DirectionCounts[direction]++
		reason := strings.TrimSpace(corr.Reason)
		if reason == "" {
			reason = "unspecified"
		}
		report.ReasonCounts[reason]++
		for _, action := range corr.Actions {
			if action != "" {
				report.ActionCounts[action]++
			}
		}
		transition := ""
		if snap.Category != "" && rec.Quality.Category != "" && snap.Category != rec.Quality.Category {
			transition = snap.Category + "→" + rec.Quality.Category
			report.CategoryTransitions[transition]++
			report.CategoryChanged++
		}
		if snap.IsAd != rec.Quality.IsAd {
			report.AdChanged++
		}
		if snap.IsClickbait != rec.Quality.IsClickbait {
			report.ClickbaitChanged++
		}
		note := truncateRunes(strings.TrimSpace(corr.Note), 60)

		feedKey := fmt.Sprintf("feed:%d", rec.FeedID)
		feedLabel := strings.TrimSpace(rec.FeedTitle)
		if feedLabel == "" {
			if rec.FeedID > 0 {
				feedLabel = fmt.Sprintf("订阅 %d", rec.FeedID)
			} else {
				feedLabel = "未知来源"
				feedKey = "feed:unknown"
			}
		}
		if rec.FeedID > 0 {
			feedKey = fmt.Sprintf("feed:%d", rec.FeedID)
		}
		addToBucket(feedBuckets, "feed", feedKey, feedLabel, rec, direction, reason, transition, note, delta)

		origCategory := strings.TrimSpace(snap.Category)
		if origCategory == "" {
			origCategory = "未分类"
		}
		addToBucket(categoryBuckets, "category", "category:"+origCategory, origCategory, rec, direction, reason, transition, note, delta)
		addToBucket(reasonBuckets, "reason", "reason:"+reason, qualityGuidanceReasonLabel(reason), rec, direction, reason, transition, note, delta)
	}

	buildPatterns := func(scope string, buckets map[string]*qualityCalibrationBucket, min int) []QualityCalibrationPattern {
		out := make([]QualityCalibrationPattern, 0, len(buckets))
		for _, bucket := range buckets {
			pattern := bucket.finalize(scope, min)
			out = append(out, pattern)
		}
		sort.SliceStable(out, func(i, j int) bool {
			if out[i].Repeated != out[j].Repeated {
				return out[i].Repeated
			}
			if out[i].Count != out[j].Count {
				return out[i].Count > out[j].Count
			}
			return out[i].Key < out[j].Key
		})
		return out
	}
	report.FeedPatterns = buildPatterns("feed", feedBuckets, minCount)
	report.CategoryPatterns = buildPatterns("category", categoryBuckets, minCount)
	report.ReasonPatterns = buildPatterns("reason", reasonBuckets, minCount)

	// 只为达到阈值的重复模式生成候选；同一版本用确定性 hash 标识，绝不应用到运行态。
	appendCandidates := func(patterns []QualityCalibrationPattern) {
		for _, p := range patterns {
			if !p.Repeated || len(report.Candidates) >= qualityCalibrationMaxCandidates {
				continue
			}
			text := qualityCalibrationCandidateText(p)
			if text == "" {
				continue
			}
			cand := qualityCalibrationCandidateFromPattern(p, text)
			report.Candidates = append(report.Candidates, cand)
		}
	}
	appendCandidates(report.FeedPatterns)
	appendCandidates(report.CategoryPatterns)
	appendCandidates(report.ReasonPatterns)

	report.ValidationGate = QualityCalibrationValidationGate{
		GlobalRubricOrPromptChanged: false,
		CandidatesApplied:           false,
		BaseRubricVersion:           qualityRubricVersion,
		BaseScoreVersion:            qualityScoreVersion,
		Status:                      QualityCalibrationCandidateStatus,
		RequiredChecks: []string{
			"递增全局 rubric / 提示词版本号与引导版本（禁止原地静默改常量）",
			"在纠错集上跑 qualityeval --correction-eval-out，对比 AI 原判/当前打分与人工纠正目标",
			"在固定回归样本（samples-240.jsonl）上跑 qualityeval 并使用 --compare-baseline 对比基线",
			"校验 TypeSafe 与普通模型两条路径与保守护栏无回归后人工确认",
		},
		ActiveCorrectionCount:  report.ActiveCorrectionCount,
		FixedRegressionSamples: opts.FixedRegressionSamples,
		BaselineResults:        opts.BaselineResults,
		Passed:                 false,
		Note:                   "候选修正仅为离线建议（applied=false）；本命令不修改数据库、设置或全局 rubric/提示词。",
	}
	return report
}

func (b *qualityCalibrationBucket) finalize(scope string, minCount int) QualityCalibrationPattern {
	p := QualityCalibrationPattern{
		Scope:               scope,
		Key:                 b.key,
		Label:               b.label,
		Count:               b.count,
		Repeated:            b.count >= minCount,
		Directions:          b.directions,
		Reasons:             b.reasons,
		CategoryTransitions: b.transitions,
		EntryIDs:            append([]int64(nil), b.entryIDs...),
		FeedbackIDs:         append([]int64(nil), b.feedbackIDs...),
		SampleNotes:         append([]string(nil), b.notes...),
	}
	if len(b.deltas) > 0 {
		sum := 0
		for _, d := range b.deltas {
			sum += d
		}
		avg := float64(sum) / float64(len(b.deltas))
		p.AvgQualityDelta = math.Round(avg*100) / 100
	}
	p.DominantReason = dominantCalibrationKey(b.reasons)
	if p.Repeated {
		p.CandidateHint = qualityCalibrationCandidateText(p)
	}
	return p
}

func dominantCalibrationKey(m map[string]int) string {
	bestKey := ""
	bestCount := 0
	for key, count := range m {
		if count > bestCount || (count == bestCount && key < bestKey) {
			bestKey, bestCount = key, count
		}
	}
	return bestKey
}

func qualityCalibrationCandidateText(p QualityCalibrationPattern) string {
	if !p.Repeated {
		return ""
	}
	dir := describeCalibrationDirections(p.Directions)
	reasonText := ""
	if p.DominantReason != "" && p.DominantReason != "unspecified" {
		reasonText = "；主因「" + qualityGuidanceReasonLabel(p.DominantReason) + "」"
	}
	transitionText := ""
	if len(p.CategoryTransitions) > 0 {
		parts := make([]string, 0, len(p.CategoryTransitions))
		for transition, count := range p.CategoryTransitions {
			parts = append(parts, fmt.Sprintf("%s×%d", transition, count))
		}
		sort.Strings(parts)
		transitionText = "；分类变化：" + strings.Join(parts, "、")
	}
	switch p.Scope {
	case "feed":
		return fmt.Sprintf("来源「%s」累计 %d 条生效纠错（%s%s%s，均分差 %+.1f）：建议在全局 rubric/提示词中补充该来源同类内容的校准说明或复核实例边界，先离线验证再升版本。",
			p.Label, p.Count, dir, reasonText, transitionText, p.AvgQualityDelta)
	case "category":
		return fmt.Sprintf("原判分类「%s」累计 %d 条生效纠错（%s%s%s，均分差 %+.1f）：建议复核该分类的判定锚点与相邻分类边界，先离线验证再升版本。",
			p.Label, p.Count, dir, reasonText, transitionText, p.AvgQualityDelta)
	default:
		return fmt.Sprintf("纠错原因「%s」累计 %d 条（%s%s%s，均分差 %+.1f）：建议复核对应维度/题面的锚点描述，先离线验证再升版本。",
			p.Label, p.Count, dir, transitionText, reasonText, p.AvgQualityDelta)
	}
}

func describeCalibrationDirections(dirs map[string]int) string {
	parts := make([]string, 0, 3)
	for _, key := range []string{"lower", "raise", "unchanged"} {
		if dirs[key] == 0 {
			continue
		}
		label := map[string]string{"lower": "判高下调", "raise": "判低上调", "unchanged": "仅分类/标记"}[key]
		parts = append(parts, fmt.Sprintf("%s×%d", label, dirs[key]))
	}
	if len(parts) == 0 {
		return "无方向统计"
	}
	return strings.Join(parts, "、")
}

func qualityCalibrationCandidateFromPattern(p QualityCalibrationPattern, text string) QualityCalibrationCandidate {
	sum := sha256.Sum256([]byte(p.Scope + "|" + p.Key + "|" + p.Label))
	hash := hex.EncodeToString(sum[:4])
	return QualityCalibrationCandidate{
		ID:                  fmt.Sprintf("%s:%s:%s", p.Scope, p.Key, hash),
		Version:             "krss-quality-calibration-candidate-" + hash,
		BaseRubricVersion:   qualityRubricVersion,
		Scope:               p.Scope,
		PatternKey:          p.Key,
		PatternLabel:        p.Label,
		Status:              QualityCalibrationCandidateStatus,
		ChangeType:          "rubric_prompt_candidate",
		ProposedText:        text,
		EvidenceCount:       p.Count,
		EvidenceEntryIDs:    append([]int64(nil), p.EntryIDs...),
		EvidenceFeedbackIDs: append([]int64(nil), p.FeedbackIDs...),
		RequiresValidation:  []string{"correction_set_evaluation", "fixed_regression_samples_evaluation", "manual_approval"},
		Applied:             false,
	}
}
