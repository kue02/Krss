package service

import (
	"context"
	"fmt"
	"html"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"krss/backend/internal/repository"
	"krss/backend/internal/service/ai"
	"krss/backend/pkg/logger"
)

// 质量打分「评分前参考本地纠错」的引导版本：本地样例检索/压缩/注入策略变化时递增，
// 每次打分明细 details.correctionGuidance 记录本版本、用到的纠错 id / 条数，便于回溯。
const QualityCorrectionGuidanceVersion = "krss-quality-correction-guide-v1"

const (
	qualityGuidanceMaxActive       = 200 // 每次打分最多读最近 200 条生效纠错做检索
	qualityGuidanceMaxExamples     = 4   // 最多注入 3–5 条中的 4 条，控制 token 与偏置
	qualityGuidanceMaxPromptRunes  = 1200
	qualityGuidanceMaxTitleRunes   = 36
	qualityGuidanceMaxNoteRunes    = 48
	qualityGuidanceContentExcerpt  = 1400
	qualityGuidanceMinKeywordMatch = 4
)

var (
	// qualityGuidanceHTMLTagRe 只用于关键词提取前粗去 HTML 标签/脚本体，不参与打分输入清洗。
	qualityGuidanceHTMLTagRe = regexp.MustCompile(`(?is)<[^>]+`)
	qualityGuidanceURLRe     = regexp.MustCompile(`(?i)https?://\S+|www\.\S+`)
	qualityGuidanceWordRe    = regexp.MustCompile(`[a-z0-9]{3,}`)
	qualityGuidanceLatinStop = map[string]struct{}{
		"http": {}, "https": {}, "www": {}, "com": {}, "html": {}, "src": {}, "href": {}, "style": {},
		"class": {}, "width": {}, "height": {}, "img": {}, "png": {}, "jpg": {}, "jpeg": {}, "gif": {},
		"webp": {}, "nbsp": {}, "quot": {}, "amp": {}, "div": {}, "span": {}, "alt": {}, "rel": {},
	}
	qualityGuidanceHanStop = map[string]struct{}{
		"的是": {}, "我们": {}, "这个": {}, "那个": {}, "一个": {}, "可以": {}, "没有": {}, "不是": {},
		"就是": {}, "对于": {}, "以及": {}, "什么": {}, "如果": {}, "但是": {}, "因为": {}, "所以": {},
		"已经": {}, "还是": {}, "可能": {}, "这样": {}, "需要": {}, "进行": {}, "通过": {}, "他们": {},
		"自己": {}, "这些": {}, "那些": {}, "或者": {}, "而且": {}, "并且": {}, "不过": {}, "只是": {},
		"如何": {}, "为什么": {}, "怎么": {}, "这里": {}, "那里": {}, "时候": {}, "之后": {}, "之前": {},
	}
)

// QualityCorrectionReader 读取当前生效中的人工质量纠错（entry_ai_quality.corrected=1）。
// 生产仓储 *entryAIQualityRepository 实现它；测试可注入窄替身。
type QualityCorrectionReader interface {
	ListActiveCorrections(ctx context.Context, limit int) ([]repository.ActiveQualityCorrection, error)
}

// QualityGuidanceQuery 当前待打分文章的检索上下文。
type QualityGuidanceQuery struct {
	EntryID   int64
	FeedID    int64
	FeedTitle string
	Category  string // 可选：当前条目已有质量分类（如重打分/重评分时）用于同分类加权
	Title     string
	Content   string
}

// QualityCorrectionReference 一条被选中用于提示词参考的本地纠错样例（短文本、可回溯）。
type QualityCorrectionReference struct {
	FeedbackID           int64  `json:"feedbackId"`
	EntryID              int64  `json:"entryId"`
	FeedID               int64  `json:"feedId,omitempty"`
	Feed                 string `json:"feed,omitempty"`
	Title                string `json:"title,omitempty"`
	OriginalQuality      int    `json:"originalQuality"`
	CorrectedQuality     int    `json:"correctedQuality"`
	QualityDelta         int    `json:"qualityDelta"`
	OriginalCategory     string `json:"originalCategory,omitempty"`
	CorrectedCategory    string `json:"correctedCategory,omitempty"`
	OriginalIsAd         bool   `json:"originalIsAd"`
	CorrectedIsAd        bool   `json:"correctedIsAd"`
	OriginalIsClickbait  bool   `json:"originalIsClickbait"`
	CorrectedIsClickbait bool   `json:"correctedIsClickbait"`
	Reason               string `json:"reason,omitempty"`
	Note                 string `json:"note,omitempty"`
	RubricVersion        string `json:"rubricVersion,omitempty"`
	ScoreVersion         string `json:"scoreVersion,omitempty"`
	CorrectedAt          string `json:"correctedAt,omitempty"`
	MatchReason          string `json:"matchReason,omitempty"`
}

// QualityCorrectionGuidance 一次打分前构建好的本地纠错引导；nil 或 PromptBlock 为空表示未注入。
type QualityCorrectionGuidance struct {
	Version           string                       `json:"version"`
	Count             int                          `json:"count"`
	IDs               []int64                      `json:"ids"`
	EntryIDs          []int64                      `json:"entryIds"`
	Examples          []QualityCorrectionReference `json:"examples,omitempty"`
	PromptBlock       string                       `json:"-"`
	SkippedDuplicates int                          `json:"skippedDuplicates,omitempty"`
	SkippedConflicts  int                          `json:"skippedConflicts,omitempty"`
}

// GuidanceDetailsRecord 生成写进打分明细 details.correctionGuidance 的可回溯记录。
func (g *QualityCorrectionGuidance) GuidanceDetailsRecord(applied bool, mode, reason string) map[string]any {
	return qualityGuidanceDetailsRecord(g, applied, mode, reason)
}

func qualityGuidanceDetailsRecord(g *QualityCorrectionGuidance, applied bool, mode, reason string) map[string]any {
	version := ""
	count := 0
	ids := make([]int64, 0)
	entryIDs := make([]int64, 0)
	promptChars := 0
	skippedDuplicates := 0
	skippedConflicts := 0
	if g != nil {
		version = g.Version
		count = g.Count
		if g.Version == "" {
			version = QualityCorrectionGuidanceVersion
		}
		if len(g.IDs) > 0 {
			ids = append(ids, g.IDs...)
		}
		if len(g.EntryIDs) > 0 {
			entryIDs = append(entryIDs, g.EntryIDs...)
		}
		promptChars = utf8.RuneCountInString(g.PromptBlock)
		skippedDuplicates = g.SkippedDuplicates
		skippedConflicts = g.SkippedConflicts
	}
	if version == "" {
		version = QualityCorrectionGuidanceVersion
	}
	record := map[string]any{
		"version":     version,
		"applied":     applied,
		"mode":        mode,
		"count":       count,
		"ids":         ids,
		"entryIds":    entryIDs,
		"promptChars": promptChars,
	}
	if skippedDuplicates > 0 {
		record["skippedDuplicates"] = skippedDuplicates
	}
	if skippedConflicts > 0 {
		record["skippedConflicts"] = skippedConflicts
	}
	if reason != "" {
		record["reason"] = reason
	}
	return record
}

// BuildQualityCorrectionGuidance 从本机生效中的纠错里检索与当前文章相似的样例，压成短文本引导。
// 无额外模型/向量模型：只用来源、分类、关键词重叠做本地排序；无相似样例时返回 nil（不注入任何全局偏置）。
// 读取失败只记日志并返回 nil，不阻塞打分主链路。
func BuildQualityCorrectionGuidance(ctx context.Context, reader QualityCorrectionReader, query QualityGuidanceQuery) *QualityCorrectionGuidance {
	if reader == nil {
		return nil
	}
	records, err := reader.ListActiveCorrections(ctx, qualityGuidanceMaxActive)
	if err != nil {
		logger.Warn("quality correction guidance read failed", "module", "service", "action", "quality_guidance", "result", "failed", "error", err)
		return nil
	}
	return buildQualityCorrectionGuidanceFromRecords(records, query)
}

type qualityGuidanceCandidate struct {
	ref         QualityCorrectionReference
	score       float64
	matchParts  []string
	conflictKey string
	changeSig   string
}

func buildQualityCorrectionGuidanceFromRecords(records []repository.ActiveQualityCorrection, query QualityGuidanceQuery) *QualityCorrectionGuidance {
	if len(records) == 0 {
		return nil
	}
	queryTokens := qualityKeywordTokens(query.Title + "\n" + truncateRunes(query.Content, qualityGuidanceContentExcerpt))
	queryTitleTokens := qualityKeywordTokens(query.Title)
	queryFeed := strings.TrimSpace(query.FeedTitle)
	queryCategory := strings.TrimSpace(query.Category)

	candidates := make([]qualityGuidanceCandidate, 0, len(records))
	for _, rec := range records {
		if rec.Quality.EntryID == 0 || rec.Quality.EntryID == query.EntryID {
			continue
		}
		// 只认生效中的纠错；已撤销 / 恢复 AI 的记录 corrected=0，仓储已排除，这里再防一层。
		if !rec.Quality.Corrected {
			continue
		}
		snap := parseOriginalSnapshot(rec.Quality.AISnapshot)
		corr := parseCorrectionState(rec.Quality.Correction)
		if strings.TrimSpace(rec.Quality.AISnapshot) == "" || (snap.Quality == 0 && snap.Category == "" && snap.Details == "") {
			continue // 没有 AI 原判快照，无法构成可比较的纠错样例
		}
		delta := rec.Quality.Quality - snap.Quality
		catChanged := snap.Category != "" && rec.Quality.Category != snap.Category
		adChanged := rec.Quality.IsAd != snap.IsAd
		cbChanged := rec.Quality.IsClickbait != snap.IsClickbait
		if delta == 0 && !catChanged && !adChanged && !cbChanged && corr.Reason == "" && corr.Note == "" {
			continue
		}

		sameFeed := query.FeedID > 0 && rec.FeedID == query.FeedID
		if !sameFeed && queryFeed != "" && strings.EqualFold(queryFeed, strings.TrimSpace(rec.FeedTitle)) {
			sameFeed = true
		}
		sameCategory := queryCategory != "" && (queryCategory == snap.Category || queryCategory == rec.Quality.Category)
		candTokens := qualityKeywordTokens(rec.Title + "\n" + rec.ContentExcerpt)
		candTitleTokens := qualityKeywordTokens(rec.Title)
		overlap := countTokenOverlap(queryTokens, candTokens)
		titleOverlap := countTokenOverlap(queryTitleTokens, candTitleTokens)

		if !sameFeed && !sameCategory && overlap < qualityGuidanceMinKeywordMatch && titleOverlap == 0 {
			continue
		}
		score := 0.0
		matchParts := make([]string, 0, 4)
		if sameFeed {
			score += 4.0
			matchParts = append(matchParts, "same_feed")
		}
		if sameCategory {
			score += 2.5
			matchParts = append(matchParts, "same_category")
		}
		if overlap > 0 {
			kwScore := float64(overlap) / 4.0
			if kwScore > 1 {
				kwScore = 1
			}
			score += kwScore * 2.0
			matchParts = append(matchParts, "keyword_overlap")
		}
		if titleOverlap > 0 {
			titleScore := float64(titleOverlap) / 2.0
			if titleScore > 1 {
				titleScore = 1
			}
			score += titleScore * 1.5
			matchParts = append(matchParts, "title_overlap")
		}
		if score < 1.0 {
			continue
		}

		title := truncateGuidanceRunes(strings.TrimSpace(rec.Title), qualityGuidanceMaxTitleRunes)
		note := truncateGuidanceRunes(strings.TrimSpace(corr.Note), qualityGuidanceMaxNoteRunes)
		rubricVersion := snap.RubricVersion
		scoreVersion := snap.ScoreVersion
		if rubricVersion == "" || scoreVersion == "" {
			fromDetailsRubric, fromDetailsScore := qualityVersionFromDetails(snap.Details)
			if rubricVersion == "" {
				rubricVersion = fromDetailsRubric
			}
			if scoreVersion == "" {
				scoreVersion = fromDetailsScore
			}
		}
		reference := QualityCorrectionReference{
			FeedbackID:           rec.FeedbackID,
			EntryID:              rec.Quality.EntryID,
			FeedID:               rec.FeedID,
			Feed:                 strings.TrimSpace(rec.FeedTitle),
			Title:                title,
			OriginalQuality:      snap.Quality,
			CorrectedQuality:     rec.Quality.Quality,
			QualityDelta:         delta,
			OriginalCategory:     snap.Category,
			CorrectedCategory:    rec.Quality.Category,
			OriginalIsAd:         snap.IsAd,
			CorrectedIsAd:        rec.Quality.IsAd,
			OriginalIsClickbait:  snap.IsClickbait,
			CorrectedIsClickbait: rec.Quality.IsClickbait,
			Reason:               strings.TrimSpace(corr.Reason),
			Note:                 note,
			RubricVersion:        rubricVersion,
			ScoreVersion:         scoreVersion,
			CorrectedAt:          strings.TrimSpace(rec.Quality.CorrectedAt.Format(time.RFC3339)),
			MatchReason:          strings.Join(matchParts, "+"),
		}
		if rec.Quality.CorrectedAt.IsZero() {
			reference.CorrectedAt = ""
		}
		changeSig := qualityGuidanceChangeSignature(reference)
		conflictKey := fmt.Sprintf("feed:%d|cat:%s|reason:%s", rec.FeedID, reference.OriginalCategory, reference.Reason)
		candidates = append(candidates, qualityGuidanceCandidate{
			ref:         reference,
			score:       score,
			matchParts:  matchParts,
			conflictKey: conflictKey,
			changeSig:   changeSig,
		})
	}
	if len(candidates) == 0 {
		return nil
	}

	// 同一上下文（同来源/同原分类/同原因）下出现方向/目标互相矛盾的纠错：整组丢弃，避免把模型往两边拉。
	conflictSigs := make(map[string]map[string]struct{})
	for _, c := range candidates {
		if conflictSigs[c.conflictKey] == nil {
			conflictSigs[c.conflictKey] = make(map[string]struct{})
		}
		conflictSigs[c.conflictKey][c.changeSig] = struct{}{}
	}
	skippedConflicts := 0
	filtered := candidates[:0]
	for _, c := range candidates {
		if len(conflictSigs[c.conflictKey]) > 1 {
			skippedConflicts++
			continue
		}
		filtered = append(filtered, c)
	}
	candidates = filtered
	if len(candidates) == 0 {
		return nil
	}

	// 排序：相似度优先，其次更近的纠错；同分按条目 ID 稳定排序。
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].ref.CorrectedAt != candidates[j].ref.CorrectedAt {
			return candidates[i].ref.CorrectedAt > candidates[j].ref.CorrectedAt
		}
		return candidates[i].ref.EntryID > candidates[j].ref.EntryID
	})

	selected := make([]QualityCorrectionReference, 0, qualityGuidanceMaxExamples)
	seenChange := make(map[string]struct{})
	skippedDuplicates := 0
	for _, c := range candidates {
		// 同上下文 + 同改变模式只留最新一条，避免同一类纠错占满样例槽位。
		dedupKey := c.conflictKey + "|" + c.changeSig
		if _, exists := seenChange[dedupKey]; exists {
			skippedDuplicates++
			continue
		}
		seenChange[dedupKey] = struct{}{}
		selected = append(selected, c.ref)
		if len(selected) >= qualityGuidanceMaxExamples {
			break
		}
	}
	if len(selected) == 0 {
		return nil
	}

	guidance := &QualityCorrectionGuidance{
		Version:           QualityCorrectionGuidanceVersion,
		Count:             len(selected),
		IDs:               make([]int64, 0, len(selected)),
		EntryIDs:          make([]int64, 0, len(selected)),
		Examples:          selected,
		SkippedDuplicates: skippedDuplicates,
		SkippedConflicts:  skippedConflicts,
	}
	for _, ref := range selected {
		if ref.FeedbackID > 0 {
			guidance.IDs = append(guidance.IDs, ref.FeedbackID)
		}
		guidance.EntryIDs = append(guidance.EntryIDs, ref.EntryID)
	}
	guidance.PromptBlock = qualityGuidancePromptBlock(selected)
	if strings.TrimSpace(guidance.PromptBlock) == "" {
		return nil
	}
	return guidance
}

func qualityGuidanceChangeSignature(ref QualityCorrectionReference) string {
	direction := "same"
	if ref.QualityDelta < 0 {
		direction = "lower"
	} else if ref.QualityDelta > 0 {
		direction = "raise"
	}
	return fmt.Sprintf("%s|cat:%s->%s|ad:%t->%t|cb:%t->%t",
		direction, ref.OriginalCategory, ref.CorrectedCategory,
		ref.OriginalIsAd, ref.CorrectedIsAd, ref.OriginalIsClickbait, ref.CorrectedIsClickbait)
}

func qualityGuidancePromptBlock(refs []QualityCorrectionReference) string {
	header := "【本地人工纠错参考】引导版本 " + QualityCorrectionGuidanceVersion +
		"；以下为同来源/同分类/关键词相近文章的人工纠错样例（最多 4 条，仅供参考，不覆盖 rubric、正文证据与保守护栏）。\n" +
		"用途：校准同类内容的评分尺度、分类与广告/标题党标记倾向；若当前文章证据与样例不同，以当前正文和 rubric 独立判断，不要照抄样例结论或编造证据。\n"
	lines := make([]string, 0, len(refs)+1)
	lines = append(lines, header)
	used := 0
	for _, ref := range refs {
		line := qualityGuidanceExampleLine(ref)
		if line == "" {
			continue
		}
		lineRunes := utf8.RuneCountInString(line) + 1
		if used+lineRunes > qualityGuidanceMaxPromptRunes {
			break
		}
		lines = append(lines, line)
		used += lineRunes
	}
	if len(lines) <= 1 {
		return ""
	}
	return strings.Join(lines, "\n")
}

func qualityGuidanceExampleLine(ref QualityCorrectionReference) string {
	feed := ref.Feed
	if feed == "" {
		feed = "未知来源"
	}
	title := ref.Title
	if title == "" {
		title = "无标题"
	}
	parts := make([]string, 0, 4)
	if ref.QualityDelta != 0 {
		parts = append(parts, fmt.Sprintf("分数 %d→%d", ref.OriginalQuality, ref.CorrectedQuality))
	}
	if ref.OriginalCategory != ref.CorrectedCategory && ref.CorrectedCategory != "" {
		parts = append(parts, fmt.Sprintf("分类 %s→%s", ref.OriginalCategory, ref.CorrectedCategory))
	}
	if ref.OriginalIsAd != ref.CorrectedIsAd {
		parts = append(parts, fmt.Sprintf("广告 %s→%s", yesNo(ref.OriginalIsAd), yesNo(ref.CorrectedIsAd)))
	}
	if ref.OriginalIsClickbait != ref.CorrectedIsClickbait {
		parts = append(parts, fmt.Sprintf("标题党 %s→%s", yesNo(ref.OriginalIsClickbait), yesNo(ref.CorrectedIsClickbait)))
	}
	if len(parts) == 0 {
		parts = append(parts, "仅补充原因/备注")
	}
	line := fmt.Sprintf("- 来源「%s」标题「%s」：AI 原判 %d分/%s/%s/%s；人工纠正 %s",
		feed, title, ref.OriginalQuality, fallbackCategory(ref.OriginalCategory), adLabel(ref.OriginalIsAd), clickbaitLabel(ref.OriginalIsClickbait),
		strings.Join(parts, "、"))
	if ref.Reason != "" {
		line += "；原因：" + qualityGuidanceReasonLabel(ref.Reason)
	}
	if ref.Note != "" {
		line += "；备注：" + ref.Note
	}
	if ref.CorrectedAt != "" {
		if t, err := time.Parse(time.RFC3339, ref.CorrectedAt); err == nil {
			line += "；" + t.Format("2006-01-02")
		}
	}
	return line
}

func fallbackCategory(category string) string {
	if strings.TrimSpace(category) == "" {
		return "未分类"
	}
	return category
}

func yesNo(v bool) string {
	if v {
		return "是"
	}
	return "否"
}

func adLabel(v bool) string {
	if v {
		return "广告"
	}
	return "非广告"
}

func clickbaitLabel(v bool) string {
	if v {
		return "标题党"
	}
	return "非标题党"
}

func qualityGuidanceReasonLabel(reason string) string {
	switch reason {
	case QualityFeedbackReasonLowInfo:
		return "信息量低(low_info)"
	case QualityFeedbackReasonClickbait:
		return "标题党(clickbait)"
	case QualityFeedbackReasonSoftAd:
		return "软广(soft_ad)"
	case QualityFeedbackReasonCategoryMismatch:
		return "分类不符(category_mismatch)"
	case QualityFeedbackReasonOther:
		return "其他(other)"
	default:
		return truncateGuidanceRunes(reason, qualityGuidanceMaxNoteRunes)
	}
}

// qualityKeywordTokens 本地轻量关键词：英文/数字词 + 中文二元组；无外部词典/向量模型。
func qualityKeywordTokens(text string) map[string]struct{} {
	out := make(map[string]struct{})
	text = qualityGuidanceURLRe.ReplaceAllString(text, " ")
	text = qualityGuidanceHTMLTagRe.ReplaceAllString(text, " ")
	text = strings.ToLower(html.UnescapeString(text))
	for _, word := range qualityGuidanceWordRe.FindAllString(text, -1) {
		if len(word) >= 3 {
			if _, stop := qualityGuidanceLatinStop[word]; stop {
				continue
			}
			out[word] = struct{}{}
		}
	}
	var hanRun []rune
	flushHan := func() {
		if len(hanRun) < 2 {
			hanRun = hanRun[:0]
			return
		}
		if len(hanRun) == 2 {
			gram := string(hanRun)
			if _, stop := qualityGuidanceHanStop[gram]; !stop {
				out[gram] = struct{}{}
			}
		} else {
			for i := 0; i+1 < len(hanRun); i++ {
				gram := string(hanRun[i : i+2])
				if _, stop := qualityGuidanceHanStop[gram]; stop {
					continue
				}
				out[gram] = struct{}{}
			}
		}
		hanRun = hanRun[:0]
	}
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			hanRun = append(hanRun, r)
			continue
		}
		flushHan()
	}
	flushHan()
	return out
}

func countTokenOverlap(a, b map[string]struct{}) int {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	if len(a) > len(b) {
		a, b = b, a
	}
	n := 0
	for token := range a {
		if _, ok := b[token]; ok {
			n++
		}
	}
	return n
}

func guidancePrompt(g *QualityCorrectionGuidance) string {
	if g == nil {
		return ""
	}
	return strings.TrimSpace(g.PromptBlock)
}

func qualityGuidanceDetailsRecordWithChars(g *QualityCorrectionGuidance, applied bool, mode, reason string, promptChars int) map[string]any {
	record := qualityGuidanceDetailsRecord(g, applied, mode, reason)
	record["promptChars"] = promptChars
	return record
}

// applyQualityGuidanceToTypeSafe 把本地纠错参考放进 System One 的 state 新字段，并给每个问题追加一句
// 简短引用提示；不重复拼接样例正文，控制请求 token。无参考时 state/questions 零变化。
func applyQualityGuidanceToTypeSafe(questions map[string]ai.SystemOneQuestion, state map[string]any, guidance *QualityCorrectionGuidance) (applied bool, reason string, promptChars int) {
	prompt := guidancePrompt(guidance)
	if prompt == "" {
		if guidance != nil {
			return false, "empty-guidance", 0
		}
		return false, "no-similar-active-corrections", 0
	}
	state["local_corrections_guidance"] = prompt
	const suffix = "；若 state.local_corrections_guidance 存在，仅作同类内容的本地尺度/分类/标记参考，仍以当前正文证据与 rubric 为准"
	for key, q := range questions {
		q.Instructions = strings.TrimSpace(q.Instructions) + suffix
		questions[key] = q
	}
	return true, "", utf8.RuneCountInString(prompt)
}

// truncateGuidanceRunes 与 truncateRunes 同义但把省略号也算进上限，保证短样例字段不超预算。
func truncateGuidanceRunes(value string, max int) string {
	if max <= 1 || utf8.RuneCountInString(value) <= max {
		return value
	}
	return truncateRunes(value, max-1)
}
