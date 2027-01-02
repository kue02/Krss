// qualityeval 是质量打分 v2 的离线评测 CLI：读取真实样本 JSONL（可带历史 v1 结果与人工标注模板），
// 通过当前设置里的质量打分 provider（TypeSafe / 普通模型 / 插件）离线重跑，并输出逐条结果与汇总指标。
//
// 用法示例：
//
//	cd backend
//	HTTPS_PROXY=http://127.0.0.1:10808 go run ./cmd/qualityeval \
//	  --db /path/to/krss.db \
//	  --samples ../docs/dev/evidence/quality-eval-20270102/samples-240.jsonl \
//	  --out ../docs/dev/evidence/quality-eval-20270102/results.jsonl \
//	  --summary ../docs/dev/evidence/quality-eval-20270102/summary.json \
//	  --labels ../docs/dev/evidence/quality-eval-20270102/labels-template.csv \
//	  --concurrency 4 --repeat 1
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"

	"krss/backend/internal/repository"
	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"
)

type sampleRecord struct {
	EntryID          string         `json:"entryId"`
	FeedID           string         `json:"feedId"`
	Feed             string         `json:"feed"`
	Title            string         `json:"title"`
	Content          string         `json:"content"`
	Source           string         `json:"source"`
	OriginalChars    int            `json:"originalChars"`
	Language         string         `json:"language"`
	LengthBucket     string         `json:"lengthBucket"`
	ContentKind      string         `json:"contentKind"`
	ContentTruncated bool           `json:"contentTruncated"`
	ExistingQuality  *existingScore `json:"existingQuality,omitempty"`
}

type existingScore struct {
	Quality       int            `json:"quality"`
	Category      string         `json:"category"`
	IsAd          bool           `json:"isAd"`
	IsClickbait   bool           `json:"isClickbait"`
	ProviderName  string         `json:"providerName"`
	Model         string         `json:"model"`
	Details       map[string]any `json:"details,omitempty"`
	DetailsString string         `json:"-"`
}

type resultRecord struct {
	EntryID       string         `json:"entryId"`
	Feed          string         `json:"feed"`
	Language      string         `json:"language"`
	LengthBucket  string         `json:"lengthBucket"`
	Title         string         `json:"title"`
	Quality       int            `json:"quality,omitempty"`
	Category      string         `json:"category,omitempty"`
	IsAd          bool           `json:"isAd"`
	AdProb        float64        `json:"adProb"`
	IsClickbait   bool           `json:"isClickbait"`
	ClickbaitProb float64        `json:"clickbaitProb"`
	Confidence    float64        `json:"confidence"`
	Model         string         `json:"model,omitempty"`
	ProviderName  string         `json:"providerName,omitempty"`
	Details       map[string]any `json:"details,omitempty"`
	Error         string         `json:"error,omitempty"`
	ElapsedMs     int64          `json:"elapsedMs"`
	RepeatScores  []int          `json:"repeatScores,omitempty"`
	RepeatMaxDiff int            `json:"repeatMaxDiff,omitempty"`
	InputSource   string         `json:"inputSource,omitempty"`
}

type summaryOutput struct {
	GeneratedAt       string                 `json:"generatedAt"`
	SamplesFile       string                 `json:"samplesFile"`
	Total             int                    `json:"total"`
	OK                int                    `json:"ok"`
	Failed            int                    `json:"failed"`
	ErrorCounts       map[string]int         `json:"errorCounts"`
	Score             scoreSummary           `json:"score"`
	Categories        map[string]int         `json:"categories"`
	Flags             map[string]int         `json:"flags"`
	Input             inputSummary           `json:"input"`
	Latency           latencySummary         `json:"latency"`
	V1Comparison      *v1Comparison          `json:"v1Comparison,omitempty"`
	RepeatStability   *repeatSummary         `json:"repeatStability,omitempty"`
	HumanLabels       *humanMetrics          `json:"humanLabels,omitempty"`
	LabelsNote        string                 `json:"labelsNote,omitempty"`
	ProviderBreakdown map[string]providerUse `json:"providerBreakdown"`
	Comparison        *comparisonOutput      `json:"comparison,omitempty"`
}

type scoreSummary struct {
	Min     int            `json:"min"`
	Max     int            `json:"max"`
	Mean    float64        `json:"mean"`
	Median  float64        `json:"median"`
	Buckets map[string]int `json:"buckets"`
}

type inputSummary struct {
	AvgRawChars     float64        `json:"avgRawChars"`
	AvgCleanedChars float64        `json:"avgCleanedChars"`
	AvgInputChars   float64        `json:"avgInputChars"`
	TruncatedCount  int            `json:"truncatedCount"`
	StrategyCounts  map[string]int `json:"strategyCounts"`
	InputSources    map[string]int `json:"inputSources"`
}

type latencySummary struct {
	AvgMs float64 `json:"avgMs"`
	P50Ms float64 `json:"p50Ms"`
	P95Ms float64 `json:"p95Ms"`
	MaxMs int64   `json:"maxMs"`
}

type v1Comparison struct {
	Count              int            `json:"count"`
	V1Mean             float64        `json:"v1Mean"`
	V2Mean             float64        `json:"v2Mean"`
	MeanAbsDiff        float64        `json:"meanAbsDiff"`
	MedianAbsDiff      float64        `json:"medianAbsDiff"`
	MeanSignedDiff     float64        `json:"meanSignedDiff"`
	SameBucket         int            `json:"sameBucket"`
	BucketCounts       map[string]int `json:"bucketCounts"`
	CategorySame       int            `json:"categorySame"`
	CategoryChanged    map[string]int `json:"categoryChanged"`
	AdAgreement        int            `json:"adAgreement"`
	ClickbaitAgreement int            `json:"clickbaitAgreement"`
}

type repeatSummary struct {
	SampleCount   int     `json:"sampleCount"`
	Repeat        int     `json:"repeat"`
	ExactMatchPct float64 `json:"exactMatchPct"`
	Within5Pct    float64 `json:"within5Pct"`
	MeanMaxDiff   float64 `json:"meanMaxDiff"`
	MaxDiff       int     `json:"maxDiff"`
}

type humanMetrics struct {
	LabeledQuality     int      `json:"labeledQuality"`
	Spearman           *float64 `json:"spearman,omitempty"`
	BandExactPct       *float64 `json:"bandExactPct,omitempty"`
	BandAdjacentPct    *float64 `json:"bandAdjacentPct,omitempty"`
	LabeledCategory    int      `json:"labeledCategory"`
	CategoryAccuracy   *float64 `json:"categoryAccuracy,omitempty"`
	LabeledAd          int      `json:"labeledAd"`
	AdPrecision        *float64 `json:"adPrecision,omitempty"`
	AdRecall           *float64 `json:"adRecall,omitempty"`
	LabeledClickbait   int      `json:"labeledClickbait"`
	ClickbaitPrecision *float64 `json:"clickbaitPrecision,omitempty"`
	ClickbaitRecall    *float64 `json:"clickbaitRecall,omitempty"`
}

type providerUse struct {
	Count int    `json:"count"`
	Model string `json:"model"`
}

type comparisonOutput struct {
	BaselineFile            string   `json:"baselineFile"`
	BaselineCount           int      `json:"baselineCount"`
	CurrentCount            int      `json:"currentCount"`
	Matched                 int      `json:"matched"`
	OnlyCurrent             int      `json:"onlyCurrent"`
	OnlyBaseline            int      `json:"onlyBaseline"`
	BaselineOK              int      `json:"baselineOk"`
	CurrentOK               int      `json:"currentOk"`
	BaselineMean            float64  `json:"baselineMean"`
	CurrentMean             float64  `json:"currentMean"`
	MeanSignedDelta         float64  `json:"meanSignedDelta"`
	MeanAbsDelta            float64  `json:"meanAbsDelta"`
	MaxAbsDelta             int      `json:"maxAbsDelta"`
	CategoryChanged         int      `json:"categoryChanged"`
	AdChanged               int      `json:"adChanged"`
	ClickbaitChanged        int      `json:"clickbaitChanged"`
	CategoryChangedEntryIDs []string `json:"categoryChangedEntryIds,omitempty"`
}

type correctionEvalSnapshot struct {
	Quality     int    `json:"quality"`
	Category    string `json:"category"`
	IsAd        bool   `json:"isAd"`
	IsClickbait bool   `json:"isClickbait"`
}

type correctionEvalMetrics struct {
	Count                 int     `json:"count"`
	MeanAbsScoreError     float64 `json:"meanAbsScoreError"`
	ExactCategoryPct      float64 `json:"exactCategoryPct"`
	AdAgreementPct        float64 `json:"adAgreementPct"`
	ClickbaitAgreementPct float64 `json:"clickbaitAgreementPct"`
}

type correctionEvalItem struct {
	EntryID              int64   `json:"entryId"`
	FeedbackID           int64   `json:"feedbackId,omitempty"`
	Feed                 string  `json:"feed,omitempty"`
	Title                string  `json:"title,omitempty"`
	Reason               string  `json:"reason,omitempty"`
	Note                 string  `json:"note,omitempty"`
	OriginalQuality      int     `json:"originalQuality"`
	OriginalCategory     string  `json:"originalCategory,omitempty"`
	OriginalIsAd         bool    `json:"originalIsAd"`
	OriginalIsClickbait  bool    `json:"originalIsClickbait"`
	CorrectedQuality     int     `json:"correctedQuality"`
	CorrectedCategory    string  `json:"correctedCategory,omitempty"`
	CorrectedIsAd        bool    `json:"correctedIsAd"`
	CorrectedIsClickbait bool    `json:"correctedIsClickbait"`
	FreshQuality         int     `json:"freshQuality,omitempty"`
	FreshCategory        string  `json:"freshCategory,omitempty"`
	FreshIsAd            bool    `json:"freshIsAd"`
	FreshIsClickbait     bool    `json:"freshIsClickbait"`
	FreshProvider        string  `json:"freshProvider,omitempty"`
	FreshModel           string  `json:"freshModel,omitempty"`
	FreshError           string  `json:"freshError,omitempty"`
	BaselineScoreError   int     `json:"baselineScoreError"`
	FreshScoreError      int     `json:"freshScoreError,omitempty"`
	GuidanceApplied      bool    `json:"guidanceApplied"`
	GuidanceCount        int     `json:"guidanceCount"`
	GuidanceIDs          []int64 `json:"guidanceIds,omitempty"`
}

type correctionEvalDelta struct {
	MeanAbsScoreErrorDelta  float64 `json:"meanAbsScoreErrorDelta"`
	ExactCategoryDelta      float64 `json:"exactCategoryDelta"`
	AdAgreementDelta        float64 `json:"adAgreementDelta"`
	ClickbaitAgreementDelta float64 `json:"clickbaitAgreementDelta"`
}

type correctionEvalOutput struct {
	ReportVersion         string                `json:"reportVersion"`
	GeneratedAt           string                `json:"generatedAt"`
	GuidanceMode          string                `json:"guidanceMode"`
	ActiveCorrectionCount int                   `json:"activeCorrectionCount"`
	Scored                int                   `json:"scored"`
	SkippedNoContent      int                   `json:"skippedNoContent"`
	Failed                int                   `json:"failed"`
	BaselineMetrics       correctionEvalMetrics `json:"baselineMetrics"`
	CurrentMetrics        correctionEvalMetrics `json:"currentMetrics"`
	Delta                 correctionEvalDelta   `json:"delta"`
	Note                  string                `json:"note"`
	Items                 []correctionEvalItem  `json:"items"`
}

type labelRow struct {
	EntryID     string
	QualityBand string
	Category    string
	IsAd        string
	IsClickbait string
}

func main() {
	var (
		dbPath                       = flag.String("db", "", "Krss sqlite DB (read-only) containing AI quality settings")
		samplesPath                  = flag.String("samples", "", "samples JSONL path")
		outPath                      = flag.String("out", "", "results JSONL output path")
		summaryPath                  = flag.String("summary", "", "summary JSON output path (stdout if empty)")
		labelsPath                   = flag.String("labels", "", "optional human labels CSV template")
		feedbackOut                  = flag.String("feedback-out", "", "export local quality correction feedback JSONL (can run alone without --samples)")
		calibrationOut               = flag.String("calibration-out", "", "write offline quality correction calibration report JSON (read-only; can run alone)")
		calibrationMin               = flag.Int("calibration-min-count", service.QualityCalibrationDefaultMinCount, "min active corrections for a repeated calibration pattern")
		calibrationRegressionSamples = flag.String("calibration-regression-samples", "", "fixed regression samples JSONL path metadata for calibration report (does not run scoring)")
		correctionEvalOut            = flag.String("correction-eval-out", "", "evaluate active corrections as correction set; write comparison JSON (can run alone)")
		guidanceMode                 = flag.String("guidance", "off", "score samples with local active-correction guidance: off|on")
		compareBaseline              = flag.String("compare-baseline", "", "optional baseline results JSONL to compare current sample run against")
		limit                        = flag.Int("limit", 0, "limit number of samples (0 = all)")
		concurrency                  = flag.Int("concurrency", 4, "parallel scoring workers")
		repeat                       = flag.Int("repeat", 1, "score each sample N times for stability")
		timeout                      = flag.Duration("timeout", 45*time.Second, "per-call timeout")
	)
	flag.Parse()
	useGuidance := strings.EqualFold(strings.TrimSpace(*guidanceMode), "on")
	if !useGuidance && !strings.EqualFold(strings.TrimSpace(*guidanceMode), "off") {
		fatal(fmt.Errorf("--guidance must be off or on"))
	}
	if strings.TrimSpace(*dbPath) == "" || (strings.TrimSpace(*samplesPath) == "" && strings.TrimSpace(*feedbackOut) == "" && strings.TrimSpace(*calibrationOut) == "" && strings.TrimSpace(*correctionEvalOut) == "") {
		fmt.Fprintln(os.Stderr, "usage: qualityeval --db <krss.db> --samples <samples.jsonl> [--out results.jsonl] [--summary summary.json] [--labels labels.csv] [--guidance off|on] [--compare-baseline baseline.jsonl] [--feedback-out feedback.jsonl] [--calibration-out calibration.json] [--calibration-regression-samples fixed-samples.jsonl] [--correction-eval-out correction-eval.json] [--limit N] [--concurrency N] [--repeat N]\n       qualityeval --db <krss.db> --feedback-out feedback.jsonl   # 仅导出本地质量纠错流水\n       qualityeval --db <krss.db> --calibration-out calibration.json [--calibration-min-count 2] [--samples fixed-samples.jsonl]   # 仅离线校准\n       qualityeval --db <krss.db> --correction-eval-out correction-eval.json [--guidance off|on]   # 仅纠错集评测")
		os.Exit(2)
	}
	if *concurrency < 1 {
		*concurrency = 1
	}
	if *repeat < 1 {
		*repeat = 1
	}

	sqlDB, err := sql.Open("sqlite", "file:"+*dbPath+"?mode=ro")
	if err != nil {
		fatal(fmt.Errorf("open db: %w", err))
	}
	defer sqlDB.Close()
	if err := sqlDB.Ping(); err != nil {
		fatal(fmt.Errorf("ping db: %w", err))
	}
	if strings.TrimSpace(*feedbackOut) != "" {
		count, exportErr := exportQualityFeedback(sqlDB, *feedbackOut)
		if exportErr != nil {
			fatal(exportErr)
		}
		fmt.Fprintf(os.Stderr, "feedback exported: %d records -> %s\n", count, *feedbackOut)
	}
	if strings.TrimSpace(*calibrationOut) != "" {
		regressionSamplesPath := strings.TrimSpace(*calibrationRegressionSamples)
		if regressionSamplesPath == "" {
			regressionSamplesPath = strings.TrimSpace(*samplesPath)
		}
		if err := writeQualityCalibration(sqlDB, *calibrationOut, *calibrationMin, regressionSamplesPath, *compareBaseline); err != nil {
			fatal(err)
		}
	}
	if strings.TrimSpace(*correctionEvalOut) != "" {
		if err := writeCorrectionEval(sqlDB, *correctionEvalOut, useGuidance, *timeout); err != nil {
			fatal(err)
		}
	}
	if strings.TrimSpace(*samplesPath) == "" {
		return
	}

	samples, err := loadSamples(*samplesPath)
	if err != nil {
		fatal(err)
	}
	if *limit > 0 && len(samples) > *limit {
		samples = samples[:*limit]
	}
	settingsRepo := repository.NewSettingsRepository(sqlDB)
	svc := service.NewAIService(nil, nil, nil, settingsRepo, ai.NewRateLimiter(60))
	qualityRepo := repository.NewEntryAIQualityRepository(sqlDB)
	var qualityReader service.QualityCorrectionReader
	if useGuidance {
		reader, ok := qualityRepo.(service.QualityCorrectionReader)
		if !ok {
			fatal(fmt.Errorf("quality repository does not support active correction guidance"))
		}
		qualityReader = reader
	}

	results := make([]resultRecord, len(samples))
	jobs := make(chan int)
	var wg sync.WaitGroup
	var done atomic.Int64
	startAll := time.Now()
	for w := 0; w < *concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				s := samples[idx]
				res := scoreOne(svc, qualityReader, s, *repeat, *timeout, useGuidance)
				results[idx] = res
				n := done.Add(1)
				if n%20 == 0 || int(n) == len(samples) {
					fmt.Fprintf(os.Stderr, "progress %d/%d\n", n, len(samples))
				}
			}
		}()
	}
	for i := range samples {
		jobs <- i
	}
	close(jobs)
	wg.Wait()

	if strings.TrimSpace(*outPath) != "" {
		if err := writeJSONL(*outPath, results); err != nil {
			fatal(err)
		}
	}

	labels := map[string]labelRow{}
	if strings.TrimSpace(*labelsPath) != "" {
		labels, err = loadLabels(*labelsPath)
		if err != nil {
			fatal(err)
		}
	}
	summary := buildSummary(samples, results, labels, time.Since(startAll), *repeat)
	summary.SamplesFile = *samplesPath
	summary.GeneratedAt = time.Now().Format(time.RFC3339)
	summary.LabelsNote = "仅统计 human_* 已填写的人工标注；空模板不产生准确率/相关性数字，模型输出不冒充人标。"
	if strings.TrimSpace(*compareBaseline) != "" {
		baselineResults, baselineErr := loadResultRecords(*compareBaseline)
		if baselineErr != nil {
			fatal(baselineErr)
		}
		summary.Comparison = compareResultRecords(results, baselineResults)
		summary.Comparison.BaselineFile = *compareBaseline
	}
	buf, _ := json.MarshalIndent(summary, "", "  ")
	if strings.TrimSpace(*summaryPath) != "" {
		if err := os.WriteFile(*summaryPath, append(buf, '\n'), 0o644); err != nil {
			fatal(err)
		}
		fmt.Fprintf(os.Stderr, "summary written to %s\n", *summaryPath)
	} else {
		fmt.Println(string(buf))
	}
}

// feedbackExportRecord 是离线评测/校准用的导出结构：AI 原判、动作前/后有效状态直接作为 JSON 对象输出。
type feedbackExportRecord struct {
	ID            int64           `json:"id"`
	EntryID       int64           `json:"entryId"`
	Action        string          `json:"action"`
	Reason        string          `json:"reason,omitempty"`
	Note          string          `json:"note,omitempty"`
	AIOriginal    json.RawMessage `json:"aiOriginal"`
	BeforeState   json.RawMessage `json:"beforeState"`
	AfterState    json.RawMessage `json:"afterState"`
	RubricVersion string          `json:"rubricVersion,omitempty"`
	ScoreVersion  string          `json:"scoreVersion,omitempty"`
	StateChange   bool            `json:"stateChange"`
	CreatedAt     string          `json:"createdAt"`
}

func rawJSONObject(raw string) json.RawMessage {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !json.Valid([]byte(trimmed)) {
		return json.RawMessage("null")
	}
	return json.RawMessage(trimmed)
}

// exportQualityFeedback 只读导出 entry_ai_quality_feedback 全量流水为 JSONL（旧→新），
// 供离线评测与后续校准/回归使用；不修改数据库。
func exportQualityFeedback(sqlDB *sql.DB, outPath string) (int, error) {
	repo := repository.NewQualityFeedbackRepository(sqlDB)
	records, err := repo.ListAllFeedback(context.Background(), 100000)
	if err != nil {
		return 0, fmt.Errorf("list quality feedback: %w", err)
	}
	if dir := filepathDir(outPath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return 0, fmt.Errorf("create feedback output dir: %w", err)
		}
	}
	f, err := os.Create(outPath)
	if err != nil {
		return 0, fmt.Errorf("create feedback output: %w", err)
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	for _, r := range records {
		row := feedbackExportRecord{
			ID:            r.ID,
			EntryID:       r.EntryID,
			Action:        r.Action,
			Reason:        r.Reason,
			Note:          r.Note,
			AIOriginal:    rawJSONObject(r.AISnapshot),
			BeforeState:   rawJSONObject(r.BeforeState),
			AfterState:    rawJSONObject(r.AfterState),
			RubricVersion: r.RubricVersion,
			ScoreVersion:  r.ScoreVersion,
			StateChange:   r.StateChange,
			CreatedAt:     r.CreatedAt,
		}
		if err := enc.Encode(row); err != nil {
			return 0, fmt.Errorf("write feedback output: %w", err)
		}
	}
	if err := w.Flush(); err != nil {
		return 0, fmt.Errorf("flush feedback output: %w", err)
	}
	return len(records), nil
}

func filepathDir(path string) string {
	idx := strings.LastIndex(path, "/")
	if idx <= 0 {
		return ""
	}
	return path[:idx]
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "qualityeval:", err)
	os.Exit(1)
}

func loadSamples(path string) ([]sampleRecord, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 64*1024*1024)
	var samples []sampleRecord
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var s sampleRecord
		if err := json.Unmarshal([]byte(line), &s); err != nil {
			return nil, fmt.Errorf("parse %s line %d: %w", path, lineNo, err)
		}
		if s.EntryID == "" {
			s.EntryID = fmt.Sprintf("line-%d", lineNo)
		}
		samples = append(samples, s)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return samples, nil
}

func scoreOne(svc service.AIService, qualityReader service.QualityCorrectionReader, s sampleRecord, repeat int, timeout time.Duration, useGuidance bool) resultRecord {
	out := resultRecord{
		EntryID:      s.EntryID,
		Feed:         s.Feed,
		Language:     s.Language,
		LengthBucket: s.LengthBucket,
		Title:        s.Title,
		InputSource:  s.Source,
	}
	var guidance *service.QualityCorrectionGuidance
	if useGuidance && qualityReader != nil {
		entryID, _ := strconv.ParseInt(strings.TrimSpace(s.EntryID), 10, 64)
		feedID, _ := strconv.ParseInt(strings.TrimSpace(s.FeedID), 10, 64)
		category := ""
		if s.ExistingQuality != nil {
			category = s.ExistingQuality.Category
		}
		guidanceCtx, guidanceCancel := context.WithTimeout(context.Background(), timeout)
		guidance = service.BuildQualityCorrectionGuidance(guidanceCtx, qualityReader, service.QualityGuidanceQuery{
			EntryID:   entryID,
			FeedID:    feedID,
			FeedTitle: s.Feed,
			Category:  category,
			Title:     s.Title,
			Content:   s.Content,
		})
		guidanceCancel()
	}
	var lastErr error
	var first *service.QualityScore
	scores := make([]int, 0, repeat)
	start := time.Now()
	for i := 0; i < repeat; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		var score *service.QualityScore
		var err error
		if useGuidance {
			score, err = service.JudgeQualityWithGuidance(ctx, svc, s.Title, s.Content, guidance)
		} else {
			score, err = svc.JudgeQuality(ctx, s.Title, s.Content)
		}
		cancel()
		if err != nil {
			lastErr = err
			break
		}
		if first == nil {
			first = score
		}
		scores = append(scores, score.Quality)
	}
	out.ElapsedMs = time.Since(start).Milliseconds()
	if lastErr != nil && first == nil {
		out.Error = lastErr.Error()
		out.ElapsedMs = time.Since(start).Milliseconds()
		return out
	}
	if lastErr != nil {
		// 后续 repeat 失败：保留首轮结果并记录错误。
		out.Error = "repeat failed: " + lastErr.Error()
	}
	out.Quality = first.Quality
	out.Category = first.Category
	out.IsAd = first.IsAd
	out.AdProb = first.AdProb
	out.IsClickbait = first.IsClickbait
	out.ClickbaitProb = first.ClickbaitProb
	out.Confidence = first.Confidence
	out.Model = first.Model
	out.ProviderName = first.ProviderName
	out.Details = compactDetails(first.Details)
	if len(scores) > 1 {
		out.RepeatScores = scores
		maxDiff := 0
		for _, v := range scores {
			d := absInt(v - scores[0])
			if d > maxDiff {
				maxDiff = d
			}
		}
		out.RepeatMaxDiff = maxDiff
	} else if repeat > 1 && len(scores) == 1 {
		out.RepeatScores = scores
	}
	return out
}

func compactDetails(all map[string]any) map[string]any {
	if len(all) == 0 {
		return nil
	}
	keep := []string{
		"dimensions", "weights", "dimensionsMax", "weighted", "final", "overall",
		"source", "confidence", "evidence", "evidenceRejected", "evidenceStats",
		"evidenceGrounded", "evidenceCapApplied", "reason", "rubric", "scoreVersion",
		"provider", "fallback", "input", "categoryRaw", "guardrails",
		"overallInvalid", "modelWeightedIgnored", "scoreScale", "scoreRaw",
		"probSource", "adEvidence", "clickbaitEvidence", "correctionGuidance",
	}
	out := make(map[string]any, len(keep))
	for _, k := range keep {
		if v, ok := all[k]; ok {
			out[k] = v
		}
	}
	return out
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func loadLabels(path string) (map[string]labelRow, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	r := csv.NewReader(f)
	r.FieldsPerRecord = -1
	rows, err := r.ReadAll()
	if err != nil {
		return nil, err
	}
	out := map[string]labelRow{}
	if len(rows) == 0 {
		return out, nil
	}
	header := map[string]int{}
	for i, h := range rows[0] {
		header[strings.TrimSpace(h)] = i
	}
	get := func(row []string, key string) string {
		idx, ok := header[key]
		if !ok || idx >= len(row) {
			return ""
		}
		return strings.TrimSpace(row[idx])
	}
	for _, row := range rows[1:] {
		id := get(row, "entryId")
		if id == "" {
			continue
		}
		out[id] = labelRow{
			EntryID:     id,
			QualityBand: get(row, "human_quality_band"),
			Category:    get(row, "human_category"),
			IsAd:        get(row, "human_is_ad"),
			IsClickbait: get(row, "human_is_clickbait"),
		}
	}
	return out, nil
}

func writeJSONL(path string, results []resultRecord) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	for _, r := range results {
		if err := enc.Encode(r); err != nil {
			return err
		}
	}
	return w.Flush()
}

func buildSummary(samples []sampleRecord, results []resultRecord, labels map[string]labelRow, elapsed time.Duration, repeat int) summaryOutput {
	out := summaryOutput{
		Total:             len(results),
		ErrorCounts:       map[string]int{},
		Categories:        map[string]int{},
		Flags:             map[string]int{},
		ProviderBreakdown: map[string]providerUse{},
	}
	var okScores []int
	var latencies []int64
	var rawChars, cleanedChars, inputChars []float64
	out.Input.StrategyCounts = map[string]int{}
	out.Input.InputSources = map[string]int{}
	if len(samples) == len(results) {
		for _, s := range samples {
			if s.Source != "" {
				out.Input.InputSources[s.Source]++
			}
		}
	}
	for _, r := range results {
		latencies = append(latencies, r.ElapsedMs)
		if r.Error != "" {
			out.Failed++
			out.ErrorCounts[classifyError(r.Error)]++
			continue
		}
		out.OK++
		okScores = append(okScores, r.Quality)
		out.Categories[r.Category]++
		if r.IsAd {
			out.Flags["is_ad"]++
		}
		if r.IsClickbait {
			out.Flags["is_clickbait"]++
		}
		key := r.ProviderName
		if key == "" {
			key = "unknown"
		}
		pu := out.ProviderBreakdown[key]
		pu.Count++
		if pu.Model == "" {
			pu.Model = r.Model
		}
		out.ProviderBreakdown[key] = pu
		if input, ok := r.Details["input"].(map[string]any); ok {
			rawChars = append(rawChars, toFloat(input["rawChars"]))
			cleanedChars = append(cleanedChars, toFloat(input["cleanedChars"]))
			inputChars = append(inputChars, toFloat(input["inputChars"]))
			if b, _ := input["truncated"].(bool); b {
				out.Input.TruncatedCount++
			}
			if s, _ := input["truncation"].(string); s != "" {
				out.Input.StrategyCounts[s]++
			}
		}
	}
	out.Score = summarizeScores(okScores)
	out.Input.AvgRawChars = avg(rawChars)
	out.Input.AvgCleanedChars = avg(cleanedChars)
	out.Input.AvgInputChars = avg(inputChars)
	out.Latency = summarizeLatency(latencies)
	out.V1Comparison = compareV1(samples, results)
	out.RepeatStability = summarizeRepeat(results, repeat)
	out.HumanLabels = computeHumanMetrics(results, labels)
	_ = elapsed
	return out
}

func classifyError(msg string) string {
	switch {
	case strings.Contains(msg, "context deadline exceeded"):
		return "timeout"
	case strings.Contains(msg, "entry content unavailable or error page"), strings.Contains(msg, "未抓取到可用正文"):
		return "content-unavailable"
	case strings.Contains(msg, "no valid dimension or overall signal"), strings.Contains(msg, "no valid signal"):
		return "no-valid-signal"
	case strings.Contains(msg, "解析质量打分 JSON 失败"):
		return "json-parse"
	default:
		return "other"
	}
}

func summarizeScores(scores []int) scoreSummary {
	s := scoreSummary{Buckets: map[string]int{"<40": 0, "40-59": 0, "60-69": 0, "70-85": 0, ">85": 0}}
	if len(scores) == 0 {
		return s
	}
	sorted := append([]int(nil), scores...)
	sort.Ints(sorted)
	s.Min = sorted[0]
	s.Max = sorted[len(sorted)-1]
	sum := 0
	for _, v := range sorted {
		sum += v
		switch {
		case v < 40:
			s.Buckets["<40"]++
		case v <= 59:
			s.Buckets["40-59"]++
		case v <= 69:
			s.Buckets["60-69"]++
		case v <= 85:
			s.Buckets["70-85"]++
		default:
			s.Buckets[">85"]++
		}
	}
	s.Mean = round2(float64(sum) / float64(len(sorted)))
	mid := len(sorted) / 2
	if len(sorted)%2 == 1 {
		s.Median = float64(sorted[mid])
	} else {
		s.Median = (float64(sorted[mid-1]) + float64(sorted[mid])) / 2
	}
	return s
}

func summarizeLatency(ms []int64) latencySummary {
	s := latencySummary{}
	if len(ms) == 0 {
		return s
	}
	sorted := append([]int64(nil), ms...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	var sum int64
	for _, v := range sorted {
		sum += v
	}
	s.AvgMs = round2(float64(sum) / float64(len(sorted)))
	s.P50Ms = float64(percentileInt64(sorted, 50))
	s.P95Ms = float64(percentileInt64(sorted, 95))
	s.MaxMs = sorted[len(sorted)-1]
	return s
}

func percentileInt64(sorted []int64, p int) int64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(float64(p)/100*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func avg(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	var sum float64
	for _, x := range v {
		sum += x
	}
	return round2(sum / float64(len(v)))
}

func toFloat(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case json.Number:
		f, _ := x.Float64()
		return f
	}
	return 0
}

func scoreBucket(v int) string {
	switch {
	case v < 40:
		return "<40"
	case v <= 59:
		return "40-59"
	case v <= 69:
		return "60-69"
	case v <= 85:
		return "70-85"
	default:
		return ">85"
	}
}

func compareV1(samples []sampleRecord, results []resultRecord) *v1Comparison {
	c := &v1Comparison{CategoryChanged: map[string]int{}, BucketCounts: map[string]int{}}
	var v1s, v2s []float64
	var absDiffs []float64
	var signedSum float64
	for i := range results {
		if i >= len(samples) || samples[i].ExistingQuality == nil || results[i].Error != "" {
			continue
		}
		old := samples[i].ExistingQuality
		r := results[i]
		c.Count++
		v1 := float64(old.Quality)
		v2 := float64(r.Quality)
		v1s = append(v1s, v1)
		v2s = append(v2s, v2)
		d := v2 - v1
		signedSum += d
		ad := math.Abs(d)
		absDiffs = append(absDiffs, ad)
		bucket := scoreBucket(r.Quality)
		c.BucketCounts["v2:"+bucket]++
		if scoreBucket(old.Quality) == bucket {
			c.SameBucket++
		}
		if old.Category == r.Category {
			c.CategorySame++
		} else {
			c.CategoryChanged[old.Category+" -> "+r.Category]++
		}
		if old.IsAd == r.IsAd {
			c.AdAgreement++
		}
		if old.IsClickbait == r.IsClickbait {
			c.ClickbaitAgreement++
		}
	}
	if c.Count == 0 {
		return nil
	}
	c.V1Mean = round2(sumFloat(v1s) / float64(c.Count))
	c.V2Mean = round2(sumFloat(v2s) / float64(c.Count))
	c.MeanSignedDiff = round2(signedSum / float64(c.Count))
	sort.Float64s(absDiffs)
	c.MedianAbsDiff = round2(absDiffs[len(absDiffs)/2])
	c.MeanAbsDiff = round2(sumFloat(absDiffs) / float64(len(absDiffs)))
	return c
}

func sumFloat(v []float64) float64 {
	var sum float64
	for _, x := range v {
		sum += x
	}
	return sum
}

func summarizeRepeat(results []resultRecord, repeat int) *repeatSummary {
	if repeat <= 1 {
		return nil
	}
	s := &repeatSummary{Repeat: repeat}
	var exact, within5 int
	var diffSum float64
	for _, r := range results {
		if len(r.RepeatScores) < 2 {
			continue
		}
		s.SampleCount++
		if r.RepeatMaxDiff == 0 {
			exact++
		}
		if r.RepeatMaxDiff <= 5 {
			within5++
		}
		diffSum += float64(r.RepeatMaxDiff)
		if r.RepeatMaxDiff > s.MaxDiff {
			s.MaxDiff = r.RepeatMaxDiff
		}
	}
	if s.SampleCount > 0 {
		s.ExactMatchPct = round2(float64(exact) / float64(s.SampleCount) * 100)
		s.Within5Pct = round2(float64(within5) / float64(s.SampleCount) * 100)
		s.MeanMaxDiff = round2(diffSum / float64(s.SampleCount))
	}
	return s
}

func parseHumanBool(s string) (bool, bool) {
	t := strings.ToLower(strings.TrimSpace(s))
	switch t {
	case "true", "1", "yes", "y", "是", "广告", "标题党":
		return true, true
	case "false", "0", "no", "n", "否", "不是":
		return false, true
	}
	return false, false
}

func computeHumanMetrics(results []resultRecord, labels map[string]labelRow) *humanMetrics {
	m := &humanMetrics{}
	var scores []float64
	var bands []float64
	var exact, adjacent int
	var catTotal, catCorrect int
	var adTP, adFP, adFN, adLabeled int
	var cbTP, cbFP, cbFN, cbLabeled int
	for _, r := range results {
		if r.Error != "" {
			continue
		}
		lb, ok := labels[r.EntryID]
		if !ok {
			continue
		}
		if band, err := strconv.Atoi(strings.TrimSpace(lb.QualityBand)); err == nil {
			scores = append(scores, float64(r.Quality))
			bands = append(bands, float64(band))
			predBand := predBandOf(r.Quality)
			if predBand == band {
				exact++
			}
			if absInt(predBand-band) <= 1 {
				adjacent++
			}
			m.LabeledQuality++
		}
		if lb.Category != "" {
			catTotal++
			if lb.Category == r.Category {
				catCorrect++
			}
			m.LabeledCategory++
		}
		if v, ok := parseHumanBool(lb.IsAd); ok {
			adLabeled++
			m.LabeledAd++
			switch {
			case v && r.IsAd:
				adTP++
			case !v && r.IsAd:
				adFP++
			case v && !r.IsAd:
				adFN++
			}
		}
		if v, ok := parseHumanBool(lb.IsClickbait); ok {
			cbLabeled++
			m.LabeledClickbait++
			switch {
			case v && r.IsClickbait:
				cbTP++
			case !v && r.IsClickbait:
				cbFP++
			case v && !r.IsClickbait:
				cbFN++
			}
		}
	}
	if m.LabeledQuality > 0 {
		if rho, ok := spearman(scores, bands); ok {
			m.Spearman = &rho
		}
		e := round2(float64(exact) / float64(m.LabeledQuality) * 100)
		a := round2(float64(adjacent) / float64(m.LabeledQuality) * 100)
		m.BandExactPct = &e
		m.BandAdjacentPct = &a
	}
	if catTotal > 0 {
		v := round2(float64(catCorrect) / float64(catTotal) * 100)
		m.CategoryAccuracy = &v
	}
	if adLabeled > 0 && adTP+adFP > 0 {
		p := round2(float64(adTP) / float64(adTP+adFP) * 100)
		m.AdPrecision = &p
	}
	if adLabeled > 0 && adTP+adFN > 0 {
		r := round2(float64(adTP) / float64(adTP+adFN) * 100)
		m.AdRecall = &r
	}
	if cbLabeled > 0 && cbTP+cbFP > 0 {
		p := round2(float64(cbTP) / float64(cbTP+cbFP) * 100)
		m.ClickbaitPrecision = &p
	}
	if cbLabeled > 0 && cbTP+cbFN > 0 {
		r := round2(float64(cbTP) / float64(cbTP+cbFN) * 100)
		m.ClickbaitRecall = &r
	}
	return m
}

func predBandOf(score int) int {
	switch {
	case score < 40:
		return 0
	case score < 60:
		return 1
	case score < 75:
		return 2
	default:
		return 3
	}
}

func spearman(x, y []float64) (float64, bool) {
	n := len(x)
	if n < 3 || n != len(y) {
		return 0, false
	}
	rx := ranks(x)
	ry := ranks(y)
	var d2 float64
	for i := range rx {
		d := rx[i] - ry[i]
		d2 += d * d
	}
	denom := float64(n) * (float64(n*n) - 1)
	if denom == 0 {
		return 0, false
	}
	return round2(1 - 6*d2/denom), true
}

func ranks(v []float64) []float64 {
	n := len(v)
	idx := make([]int, n)
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool { return v[idx[a]] < v[idx[b]] })
	out := make([]float64, n)
	for i := 0; i < n; {
		j := i
		for j+1 < n && v[idx[j+1]] == v[idx[i]] {
			j++
		}
		avgRank := float64(i+j)/2 + 1
		for k := i; k <= j; k++ {
			out[idx[k]] = avgRank
		}
		i = j + 1
	}
	return out
}

// datasetInfoForFile 只为校准报告提供只读元信息（条数 + sha256），不修改输入文件。
func datasetInfoForFile(path string) (*service.QualityCalibrationDatasetInfo, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return nil, nil
	}
	f, err := os.Open(trimmed)
	if err != nil {
		return nil, fmt.Errorf("open dataset %s: %w", trimmed, err)
	}
	defer f.Close()
	h := sha256.New()
	count := 0
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 64*1024*1024)
	for sc.Scan() {
		if strings.TrimSpace(sc.Text()) != "" {
			count++
		}
		h.Write(sc.Bytes())
		h.Write([]byte("\n"))
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("scan dataset %s: %w", trimmed, err)
	}
	return &service.QualityCalibrationDatasetInfo{
		Path:   trimmed,
		Count:  count,
		SHA256: hex.EncodeToString(h.Sum(nil)),
	}, nil
}

// writeQualityCalibration 只读读取生效纠错并输出离线校准报告；不写数据库/设置/全局 rubric。
func writeQualityCalibration(sqlDB *sql.DB, outPath string, minCount int, samplesPath, baselinePath string) error {
	qualityRepo := repository.NewEntryAIQualityRepository(sqlDB)
	reader, ok := qualityRepo.(service.QualityCorrectionReader)
	if !ok {
		return fmt.Errorf("quality repository does not support active corrections")
	}
	records, err := reader.ListActiveCorrections(context.Background(), 500)
	if err != nil {
		return fmt.Errorf("list active corrections: %w", err)
	}
	opts := service.QualityCalibrationOptions{
		MinCount:    minCount,
		GeneratedAt: time.Now(),
	}
	if opts.FixedRegressionSamples, err = datasetInfoForFile(samplesPath); err != nil {
		return err
	}
	if opts.BaselineResults, err = datasetInfoForFile(baselinePath); err != nil {
		return err
	}
	report := service.AnalyzeQualityCorrections(records, opts)
	if dir := filepathDir(outPath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create calibration output dir: %w", err)
		}
	}
	buf, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(outPath, append(buf, '\n'), 0o644); err != nil {
		return fmt.Errorf("write calibration report: %w", err)
	}
	fmt.Fprintf(os.Stderr, "calibration report: active=%d candidates=%d (read-only, not applied) -> %s\n", report.ActiveCorrectionCount, len(report.Candidates), outPath)
	return nil
}

func textOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return strings.TrimSpace(*p)
}

func entryScoringContent(entry modelEntryLike) (string, string) {
	if c := strings.TrimSpace(entry.ReadableContent); c != "" {
		return c, "readable"
	}
	if c := strings.TrimSpace(entry.Content); c != "" {
		return c, "content"
	}
	return "", ""
}

// modelEntryLike 让 CLI 不依赖内部指针字段也能复用打分正文口径（readable 优先，其次 content）。
type modelEntryLike struct {
	Title           string
	Content         string
	ReadableContent string
}

// writeCorrectionEval 以生效纠错作为「纠错集」重新打分，对比 AI 原判与当前打分对人工纠正目标的误差；
// 全局升级或本地引导改动前后可用它检查纠错集是否改善，同时不写数据库。
func writeCorrectionEval(sqlDB *sql.DB, outPath string, useGuidance bool, timeout time.Duration) error {
	qualityRepo := repository.NewEntryAIQualityRepository(sqlDB)
	reader, ok := qualityRepo.(service.QualityCorrectionReader)
	if !ok {
		return fmt.Errorf("quality repository does not support active corrections")
	}
	records, err := reader.ListActiveCorrections(context.Background(), 500)
	if err != nil {
		return fmt.Errorf("list active corrections: %w", err)
	}
	entryRepo := repository.NewEntryRepository(sqlDB)
	settingsRepo := repository.NewSettingsRepository(sqlDB)
	svc := service.NewAIService(nil, nil, nil, settingsRepo, ai.NewRateLimiter(60))
	note := "纠错集评测：基线为 AI 原判（ai_snapshot）对人工纠正目标的误差，当前为重新打分对人工纠正目标的误差；delta=基线-当前（正数代表当前更好）。只读 DB，不写设置/rubric。"
	if useGuidance {
		note += " guidance on 臂的参考样例来自同一生效纠错集（仅排除当前条目自身），结果存在自指污染，只用于冒烟/回溯，不作为全局升级的独立泛化证据。"
	}
	output := correctionEvalOutput{
		ReportVersion: "krss-quality-correction-eval-v1",
		GeneratedAt:   time.Now().Format(time.RFC3339),
		GuidanceMode:  map[bool]string{true: "on", false: "off"}[useGuidance],
		Note:          note,
		Items:         make([]correctionEvalItem, 0, len(records)),
	}
	for _, rec := range records {
		if !rec.Quality.Corrected {
			continue
		}
		var snap correctionEvalSnapshot
		if strings.TrimSpace(rec.Quality.AISnapshot) == "" || json.Unmarshal([]byte(rec.Quality.AISnapshot), &snap) != nil {
			continue
		}
		output.ActiveCorrectionCount++
		entry, getErr := entryRepo.GetByID(context.Background(), rec.Quality.EntryID)
		if getErr != nil {
			output.Failed++
			output.Items = append(output.Items, correctionEvalItem{
				EntryID: rec.Quality.EntryID, FeedbackID: rec.FeedbackID, Feed: rec.FeedTitle,
				OriginalQuality: snap.Quality, OriginalCategory: snap.Category, OriginalIsAd: snap.IsAd, OriginalIsClickbait: snap.IsClickbait,
				CorrectedQuality: rec.Quality.Quality, CorrectedCategory: rec.Quality.Category, CorrectedIsAd: rec.Quality.IsAd, CorrectedIsClickbait: rec.Quality.IsClickbait,
				FreshError: getErr.Error(), BaselineScoreError: absInt(snap.Quality - rec.Quality.Quality),
			})
			continue
		}
		title := textOrEmpty(entry.Title)
		content, _ := entryScoringContent(modelEntryLike{
			Title: title, Content: textOrEmpty(entry.Content), ReadableContent: textOrEmpty(entry.ReadableContent),
		})
		if service.IsErrorOrEmptyContent(title, content) {
			output.SkippedNoContent++
			continue
		}
		var correctionState struct {
			Reason string `json:"reason"`
			Note   string `json:"note"`
		}
		_ = json.Unmarshal([]byte(rec.Quality.Correction), &correctionState)
		item := correctionEvalItem{
			EntryID: rec.Quality.EntryID, FeedbackID: rec.FeedbackID, Feed: rec.FeedTitle, Title: title,
			Reason: correctionState.Reason, Note: correctionState.Note,
			OriginalQuality: snap.Quality, OriginalCategory: snap.Category, OriginalIsAd: snap.IsAd, OriginalIsClickbait: snap.IsClickbait,
			CorrectedQuality: rec.Quality.Quality, CorrectedCategory: rec.Quality.Category, CorrectedIsAd: rec.Quality.IsAd, CorrectedIsClickbait: rec.Quality.IsClickbait,
			BaselineScoreError: absInt(snap.Quality - rec.Quality.Quality),
		}
		var guidance *service.QualityCorrectionGuidance
		if useGuidance {
			guidanceCtx, guidanceCancel := context.WithTimeout(context.Background(), timeout)
			guidance = service.BuildQualityCorrectionGuidance(guidanceCtx, reader, service.QualityGuidanceQuery{
				EntryID: rec.Quality.EntryID, FeedID: rec.FeedID, FeedTitle: rec.FeedTitle,
				Category: rec.Quality.Category, Title: title, Content: content,
			})
			guidanceCancel()
			if guidance != nil && guidance.Count > 0 {
				item.GuidanceApplied = true
				item.GuidanceCount = guidance.Count
				item.GuidanceIDs = append([]int64(nil), guidance.IDs...)
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		var fresh *service.QualityScore
		var freshErr error
		if useGuidance {
			fresh, freshErr = service.JudgeQualityWithGuidance(ctx, svc, title, content, guidance)
		} else {
			fresh, freshErr = svc.JudgeQuality(ctx, title, content)
		}
		cancel()
		if freshErr != nil {
			item.FreshError = freshErr.Error()
			output.Failed++
		} else {
			output.Scored++
			item.FreshQuality = fresh.Quality
			item.FreshCategory = fresh.Category
			item.FreshIsAd = fresh.IsAd
			item.FreshIsClickbait = fresh.IsClickbait
			item.FreshProvider = fresh.ProviderName
			item.FreshModel = fresh.Model
			item.FreshScoreError = absInt(fresh.Quality - rec.Quality.Quality)
		}
		output.Items = append(output.Items, item)
	}
	output.BaselineMetrics = computeCorrectionEvalMetrics(output.Items, false)
	output.CurrentMetrics = computeCorrectionEvalMetrics(output.Items, true)
	output.Delta = correctionEvalDelta{
		MeanAbsScoreErrorDelta:  round2(output.BaselineMetrics.MeanAbsScoreError - output.CurrentMetrics.MeanAbsScoreError),
		ExactCategoryDelta:      round2(output.CurrentMetrics.ExactCategoryPct - output.BaselineMetrics.ExactCategoryPct),
		AdAgreementDelta:        round2(output.CurrentMetrics.AdAgreementPct - output.BaselineMetrics.AdAgreementPct),
		ClickbaitAgreementDelta: round2(output.CurrentMetrics.ClickbaitAgreementPct - output.BaselineMetrics.ClickbaitAgreementPct),
	}
	if dir := filepathDir(outPath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create correction eval output dir: %w", err)
		}
	}
	buf, err := json.MarshalIndent(output, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(outPath, append(buf, '\n'), 0o644); err != nil {
		return fmt.Errorf("write correction eval: %w", err)
	}
	fmt.Fprintf(os.Stderr, "correction eval: active=%d scored=%d failed=%d -> %s\n", output.ActiveCorrectionCount, output.Scored, output.Failed, outPath)
	return nil
}

func computeCorrectionEvalMetrics(items []correctionEvalItem, current bool) correctionEvalMetrics {
	var count int
	var scoreErrSum float64
	var categoryOK, adOK, cbOK int
	for _, item := range items {
		if item.FreshError != "" {
			// 两侧使用同一分母：只在当前重打分成功的条目上同时统计基线与当前指标。
			continue
		}
		if current {
			if item.FreshError != "" {
				continue
			}
			count++
			scoreErrSum += float64(item.FreshScoreError)
			if item.FreshCategory == item.CorrectedCategory {
				categoryOK++
			}
			if item.FreshIsAd == item.CorrectedIsAd {
				adOK++
			}
			if item.FreshIsClickbait == item.CorrectedIsClickbait {
				cbOK++
			}
		} else {
			count++
			scoreErrSum += float64(item.BaselineScoreError)
			if item.OriginalCategory == item.CorrectedCategory {
				categoryOK++
			}
			if item.OriginalIsAd == item.CorrectedIsAd {
				adOK++
			}
			if item.OriginalIsClickbait == item.CorrectedIsClickbait {
				cbOK++
			}
		}
	}
	m := correctionEvalMetrics{Count: count}
	if count == 0 {
		return m
	}
	m.MeanAbsScoreError = round2(scoreErrSum / float64(count))
	m.ExactCategoryPct = round2(float64(categoryOK) * 100 / float64(count))
	m.AdAgreementPct = round2(float64(adOK) * 100 / float64(count))
	m.ClickbaitAgreementPct = round2(float64(cbOK) * 100 / float64(count))
	return m
}

func loadResultRecords(path string) ([]resultRecord, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 64*1024*1024)
	var results []resultRecord
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var r resultRecord
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			return nil, fmt.Errorf("parse %s line %d: %w", path, lineNo, err)
		}
		if r.EntryID == "" {
			continue
		}
		results = append(results, r)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return results, nil
}

func compareResultRecords(current, baseline []resultRecord) *comparisonOutput {
	out := &comparisonOutput{
		BaselineCount: len(baseline),
		CurrentCount:  len(current),
	}
	currentByID := make(map[string]resultRecord, len(current))
	for _, r := range current {
		currentByID[r.EntryID] = r
	}
	baselineByID := make(map[string]resultRecord, len(baseline))
	for _, r := range baseline {
		baselineByID[r.EntryID] = r
	}
	for id := range currentByID {
		if _, ok := baselineByID[id]; !ok {
			out.OnlyCurrent++
		}
	}
	for id := range baselineByID {
		if _, ok := currentByID[id]; !ok {
			out.OnlyBaseline++
		}
	}
	var baselineSum, currentSum, signedSum, absSum float64
	var deltaCount int
	for id, b := range baselineByID {
		c, ok := currentByID[id]
		if !ok {
			continue
		}
		out.Matched++
		bOK := b.Error == ""
		cOK := c.Error == ""
		if bOK {
			out.BaselineOK++
		}
		if cOK {
			out.CurrentOK++
		}
		if !bOK || !cOK {
			continue
		}
		d := c.Quality - b.Quality
		baselineSum += float64(b.Quality)
		currentSum += float64(c.Quality)
		signedSum += float64(d)
		absSum += math.Abs(float64(d))
		deltaCount++
		if absInt(d) > out.MaxAbsDelta {
			out.MaxAbsDelta = absInt(d)
		}
		if c.Category != b.Category {
			out.CategoryChanged++
			if len(out.CategoryChangedEntryIDs) < 50 {
				out.CategoryChangedEntryIDs = append(out.CategoryChangedEntryIDs, id)
			}
		}
		if c.IsAd != b.IsAd {
			out.AdChanged++
		}
		if c.IsClickbait != b.IsClickbait {
			out.ClickbaitChanged++
		}
	}
	if deltaCount > 0 {
		out.BaselineMean = round2(baselineSum / float64(deltaCount))
		out.CurrentMean = round2(currentSum / float64(deltaCount))
		out.MeanSignedDelta = round2(signedSum / float64(deltaCount))
		out.MeanAbsDelta = round2(absSum / float64(deltaCount))
	}
	return out
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
