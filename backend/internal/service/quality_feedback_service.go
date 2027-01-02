package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/repository"
	"krss/backend/pkg/logger"
)

// 质量判定人工纠错（迁移 102）：
//   - 单条生效、可撤销/可恢复 AI 原判；不回写全局 rubric，不自动重训；
//   - entry_ai_quality 保持「当前有效结果」，徽章/筛选/推荐/自动规则都直接读它；
//   - AI 原判完整快照保存到 entry_ai_quality.ai_snapshot，每次动作追加一条不可变流水
//     entry_ai_quality_feedback（AI 原判 + 动作前/后状态 + action/reason/note + 版本 + 时间）。
const (
	QualityFeedbackTooHigh     = "too_high"
	QualityFeedbackTooLow      = "too_low"
	QualityFeedbackNotAd       = "not_ad"
	QualityFeedbackNotCB       = "not_clickbait"
	QualityFeedbackSetCategory = "set_category"
	QualityFeedbackAnnotate    = "annotate"
	QualityFeedbackUndo        = "undo"
	QualityFeedbackRestoreAI   = "restore_ai"

	// 原因 code：与前端原因 chip 对齐，只允许这 5 个；其他说明写 note。
	QualityFeedbackReasonLowInfo          = "low_info"
	QualityFeedbackReasonClickbait        = "clickbait"
	QualityFeedbackReasonSoftAd           = "soft_ad"
	QualityFeedbackReasonCategoryMismatch = "category_mismatch"
	QualityFeedbackReasonOther            = "other"

	qualityFeedbackStep       = 10
	qualityFeedbackMaxNote    = 240
	qualityFeedbackMaxReason  = 80
	qualityFeedbackMaxActions = 16
)

var (
	// ErrQualityScoreNotFound 该条目还没有任何 AI 质量打分记录（无法纠错）。
	ErrQualityScoreNotFound = fmt.Errorf("%w: quality score not found", ErrNotFound)
	// ErrQualityFeedbackNoop 这次操作不会带来任何变化（例如本来就不是推广、分数已到底、重复撤销）。
	ErrQualityFeedbackNoop = fmt.Errorf("%w: quality feedback makes no change", ErrConflict)
	// ErrQualityFeedbackSuperseded 要撤销的那次纠错已经被后续动作覆盖。
	ErrQualityFeedbackSuperseded = fmt.Errorf("%w: quality feedback superseded", ErrConflict)
)

// QualityFeedbackRequest 一次人工纠错动作。
type QualityFeedbackRequest struct {
	EntryID    int64
	Action     string
	Category   string
	Reason     string
	Note       string
	FeedbackID int64
}

// QualityFeedbackResult 纠错后的有效结果 + 本次流水 id（前端撤销时传回）。
type QualityFeedbackResult struct {
	Quality       model.EntryAIQuality
	FeedbackID    int64
	AppliedAction string
}

// QualityFeedbackService 单条质量纠错：保存有效结果与本地流水，并通知下游刷新。
type QualityFeedbackService interface {
	Apply(ctx context.Context, req QualityFeedbackRequest) (*QualityFeedbackResult, error)
}

// QualityCorrectionView 返回给前端的当前纠错摘要（AI 原判保留在 original）。
type QualityCorrectionView struct {
	Corrected bool                    `json:"corrected"`
	Actions   []string                `json:"actions,omitempty"`
	Reason    string                  `json:"reason,omitempty"`
	Note      string                  `json:"note,omitempty"`
	UpdatedAt string                  `json:"updatedAt,omitempty"`
	Original  *QualityOriginalSummary `json:"original,omitempty"`
}

// QualityOriginalSummary 给前端展示/恢复提示用的 AI 原判摘要（完整快照仍在 DB/流水里）。
type QualityOriginalSummary struct {
	Quality     int    `json:"quality"`
	Category    string `json:"category"`
	IsAd        bool   `json:"isAd"`
	IsClickbait bool   `json:"isClickbait"`
}

// qualityCorrectionState 存在 entry_ai_quality.correction 的纠错摘要。
type qualityCorrectionState struct {
	Corrected bool     `json:"corrected"`
	Actions   []string `json:"actions,omitempty"`
	Reason    string   `json:"reason,omitempty"`
	Note      string   `json:"note,omitempty"`
	UpdatedAt string   `json:"updatedAt,omitempty"`
}

// qualityOriginalSnapshot 存在 entry_ai_quality.ai_snapshot 的 AI 原判完整快照。
type qualityOriginalSnapshot struct {
	Quality       int     `json:"quality"`
	Category      string  `json:"category"`
	IsAd          bool    `json:"isAd"`
	AdProb        float64 `json:"adProb"`
	IsClickbait   bool    `json:"isClickbait"`
	ClickbaitProb float64 `json:"clickbaitProb"`
	Confidence    float64 `json:"confidence"`
	Model         string  `json:"model"`
	ProviderName  string  `json:"providerName"`
	Details       string  `json:"details,omitempty"`
	RubricVersion string  `json:"rubricVersion,omitempty"`
	ScoreVersion  string  `json:"scoreVersion,omitempty"`
	ScoredAt      string  `json:"scoredAt,omitempty"`
}

// applyQualityCorrectionToFresh 在保留人工纠错的前提下，把旧纠错动作重新套到新的 AI 原判上：
//   - 分数：保留用户此前调整的净幅度（旧有效分 - 旧 AI 原判分），新原判分同幅平移；
//   - 分类：用户改过分类（set_category）时沿用旧有效分类；
//   - 标志：用户点过「不是推广 / 不是标题党」时继续压为 false；
//   - 原因/备注/动作列表与纠错时间原样保留；新 ai_snapshot 已是本次新鲜原判。
// 返回是否应用了纠错覆盖。仅在 existing 为生效纠错时生效。
func applyQualityCorrectionToFresh(fresh *model.EntryAIQuality, existing model.EntryAIQuality) bool {
	if fresh == nil || !existing.Corrected {
		return false
	}
	state := parseCorrectionState(existing.Correction)
	if !state.Corrected {
		// 兼容字段缺失但 corrected=1 的极旧记录：至少保留纠错标记与原因备注，不凭空算分差。
		state.Corrected = true
	}
	hasAction := func(target string) bool {
		for _, a := range state.Actions {
			if a == target {
				return true
			}
		}
		return false
	}
	if hasAction(QualityFeedbackTooHigh) || hasAction(QualityFeedbackTooLow) {
		delta := 0
		if strings.TrimSpace(existing.AISnapshot) != "" {
			oldSnap := parseOriginalSnapshot(existing.AISnapshot)
			delta = existing.Quality - oldSnap.Quality
		} else {
			if hasAction(QualityFeedbackTooHigh) {
				delta -= qualityFeedbackStep
			}
			if hasAction(QualityFeedbackTooLow) {
				delta += qualityFeedbackStep
			}
		}
		fresh.Quality = clampQuality(fresh.Quality + delta)
	}
	if hasAction(QualityFeedbackNotAd) {
		fresh.IsAd = false
		fresh.AdProb = 0
	}
	if hasAction(QualityFeedbackNotCB) {
		fresh.IsClickbait = false
		fresh.ClickbaitProb = 0
	}
	if hasAction(QualityFeedbackSetCategory) && isFixedQualityCategory(existing.Category) {
		fresh.Category = existing.Category
	}
	fresh.Corrected = true
	fresh.Correction = marshalCorrection(state)
	fresh.CorrectedAt = existing.CorrectedAt
	if fresh.CorrectedAt.IsZero() {
		fresh.CorrectedAt = time.Now()
	}
	return true
}

// qualityEffectiveState 动作前/后的有效状态快照（用于撤销与流水审计）。
type qualityEffectiveState struct {
	Quality       int                    `json:"quality"`
	Category      string                 `json:"category"`
	IsAd          bool                   `json:"isAd"`
	AdProb        float64                `json:"adProb"`
	IsClickbait   bool                   `json:"isClickbait"`
	ClickbaitProb float64                `json:"clickbaitProb"`
	Confidence    float64                `json:"confidence"`
	Model         string                 `json:"model"`
	ProviderName  string                 `json:"providerName"`
	Details       string                 `json:"details,omitempty"`
	Correction    qualityCorrectionState `json:"correction"`
}

// QualityRuleReconciler 可选下游：纠错后按有效质量重算 ai_quality_* 规则（filterService 实现）。
type QualityRuleReconciler interface {
	ReconcileQualityRules(ctx context.Context, entryIDs []int64) (int, error)
}

// QualityRecommendInvalidator 可选下游：纠错后清空推荐会话排序快照（recommendService 实现）。
type QualityRecommendInvalidator interface {
	InvalidateOrderCache()
}

type qualityFeedbackService struct {
	quality    repository.EntryAIQualityRepository
	feedback   repository.QualityFeedbackRepository
	reconciler QualityRuleReconciler
	recommend  QualityRecommendInvalidator
	now        func() time.Time
}

func NewQualityFeedbackService(quality repository.EntryAIQualityRepository, feedback repository.QualityFeedbackRepository) *qualityFeedbackService {
	return &qualityFeedbackService{quality: quality, feedback: feedback, now: time.Now}
}

// WithRuleReconciler 注入纠错后的质量规则重算（筛选/自动已读/静音/折叠等立即按新结果重跑）。
func (s *qualityFeedbackService) WithRuleReconciler(reconciler QualityRuleReconciler) *qualityFeedbackService {
	s.reconciler = reconciler
	return s
}

// WithRecommendCacheInvalidator 注入推荐排序快照失效钩子（纠错后推荐立即按新质量重排）。
func (s *qualityFeedbackService) WithRecommendCacheInvalidator(invalidator QualityRecommendInvalidator) *qualityFeedbackService {
	s.recommend = invalidator
	return s
}

func (s *qualityFeedbackService) Apply(ctx context.Context, req QualityFeedbackRequest) (*QualityFeedbackResult, error) {
	entryID := req.EntryID
	if entryID <= 0 {
		return nil, fmt.Errorf("%w: entryId is required", ErrInvalid)
	}
	action := strings.ToLower(strings.TrimSpace(req.Action))
	reason := strings.TrimSpace(req.Reason)
	note := strings.TrimSpace(req.Note)
	if utf8.RuneCountInString(reason) > qualityFeedbackMaxReason {
		return nil, fmt.Errorf("%w: reason too long", ErrInvalid)
	}
	if reason != "" && !isQualityFeedbackReason(reason) {
		return nil, fmt.Errorf("%w: unknown quality feedback reason %q", ErrInvalid, reason)
	}
	if utf8.RuneCountInString(note) > qualityFeedbackMaxNote {
		return nil, fmt.Errorf("%w: note too long", ErrInvalid)
	}

	rows, err := s.quality.GetBatch(ctx, []int64{entryID})
	if err != nil {
		return nil, err
	}
	q, ok := rows[entryID]
	if !ok {
		return nil, ErrQualityScoreNotFound
	}

	now := s.now()
	nowText := now.Format(time.RFC3339)
	snapshot := parseOriginalSnapshot(q.AISnapshot)
	if snapshot.Quality == 0 && snapshot.Category == "" && snapshot.Details == "" && len(q.AISnapshot) == 0 {
		snapshot = snapshotFromQuality(q, nowText)
	}
	snapshotJSON, _ := json.Marshal(snapshot)
	q.AISnapshot = string(snapshotJSON)

	correction := parseCorrectionState(q.Correction)
	before := stateFromQuality(q, correction)
	after := before
	stateChange := true
	feedbackReason := reason
	feedbackNote := note
	appliedAction := action

	switch action {
	case QualityFeedbackTooHigh, QualityFeedbackTooLow:
		next := before.Quality
		if action == QualityFeedbackTooHigh {
			next -= qualityFeedbackStep
		} else {
			next += qualityFeedbackStep
		}
		if next < 0 {
			next = 0
		}
		if next > 100 {
			next = 100
		}
		if next == before.Quality {
			return nil, ErrQualityFeedbackNoop
		}
		after.Quality = next
		after.Correction.Corrected = true
		after.Correction.Actions = appendActionUnique(after.Correction.Actions, action)
		after.Correction.UpdatedAt = nowText
	case QualityFeedbackNotAd:
		if !before.IsAd {
			return nil, ErrQualityFeedbackNoop
		}
		after.IsAd = false
		after.AdProb = 0
		after.Correction.Corrected = true
		after.Correction.Actions = appendActionUnique(after.Correction.Actions, action)
		after.Correction.UpdatedAt = nowText
	case QualityFeedbackNotCB:
		if !before.IsClickbait {
			return nil, ErrQualityFeedbackNoop
		}
		after.IsClickbait = false
		after.ClickbaitProb = 0
		after.Correction.Corrected = true
		after.Correction.Actions = appendActionUnique(after.Correction.Actions, action)
		after.Correction.UpdatedAt = nowText
	case QualityFeedbackSetCategory:
		target := strings.TrimSpace(req.Category)
		if !isFixedQualityCategory(target) {
			return nil, fmt.Errorf("%w: category must be one of the 5 fixed content types", ErrInvalid)
		}
		if target == before.Category {
			return nil, ErrQualityFeedbackNoop
		}
		after.Category = target
		after.Correction.Corrected = true
		after.Correction.Actions = appendActionUnique(after.Correction.Actions, action)
		after.Correction.UpdatedAt = nowText
	case QualityFeedbackRestoreAI:
		if !before.Correction.Corrected {
			return nil, ErrQualityFeedbackNoop
		}
		after = stateFromSnapshot(snapshot)
		appliedAction = QualityFeedbackRestoreAI
	case QualityFeedbackUndo:
		latest, latestErr := s.feedback.LatestStateFeedback(ctx, entryID)
		if latestErr != nil {
			if errors.Is(latestErr, sql.ErrNoRows) {
				return nil, ErrQualityFeedbackNoop
			}
			return nil, latestErr
		}
		if req.FeedbackID > 0 && latest.ID != req.FeedbackID {
			return nil, ErrQualityFeedbackSuperseded
		}
		var restored qualityEffectiveState
		if unmarshalErr := json.Unmarshal([]byte(latest.BeforeState), &restored); unmarshalErr != nil {
			return nil, fmt.Errorf("restore quality feedback before state: %w", unmarshalErr)
		}
		if qualityStateEqual(before, restored) {
			return nil, ErrQualityFeedbackNoop
		}
		after = restored
		appliedAction = QualityFeedbackUndo
	case QualityFeedbackAnnotate:
		if !before.Correction.Corrected {
			return nil, ErrQualityFeedbackNoop
		}
		if reason == "" && note == "" {
			return nil, fmt.Errorf("%w: reason or note is required", ErrInvalid)
		}
		if reason != "" {
			after.Correction.Reason = reason
		}
		if note != "" {
			after.Correction.Note = note
		}
		after.Correction.UpdatedAt = nowText
		stateChange = false
		appliedAction = QualityFeedbackAnnotate
	default:
		return nil, fmt.Errorf("%w: unknown quality feedback action %q", ErrInvalid, req.Action)
	}

	if len(after.Correction.Actions) > qualityFeedbackMaxActions {
		after.Correction.Actions = after.Correction.Actions[len(after.Correction.Actions)-qualityFeedbackMaxActions:]
	}
	applyStateToQuality(&q, after)
	q.Corrected = after.Correction.Corrected
	if q.Corrected {
		if action == QualityFeedbackAnnotate {
			if q.CorrectedAt.IsZero() {
				q.CorrectedAt = now
			}
		} else {
			q.CorrectedAt = now
		}
		q.Correction = marshalCorrection(after.Correction)
	} else {
		q.CorrectedAt = time.Time{}
		q.Correction = ""
	}

	// 版本取自 AI 原判 Details（纠错不改 rubric/score 版本）。
	versionsSource := snapshot.Details
	if versionsSource == "" {
		versionsSource = q.Details
	}
	rubricVersion, scoreVersion := qualityVersionFromDetails(versionsSource)

	beforeJSON, _ := json.Marshal(before)
	afterJSON, _ := json.Marshal(after)
	record := repository.QualityFeedbackRecord{
		EntryID:       entryID,
		Action:        action,
		Reason:        feedbackReason,
		Note:          feedbackNote,
		AISnapshot:    q.AISnapshot,
		BeforeState:   string(beforeJSON),
		AfterState:    string(afterJSON),
		RubricVersion: rubricVersion,
		ScoreVersion:  scoreVersion,
		StateChange:   stateChange,
		CreatedAt:     nowText,
	}
	feedbackID, err := s.feedback.SaveCorrection(ctx, q, record)
	if err != nil {
		return nil, err
	}
	// 返回前同步刷新 q.Correction 以便 handler 直接构造 correction 视图。
	if q.Corrected {
		q.Correction = marshalCorrection(after.Correction)
	}

	if stateChange {
		s.notifyDownstream(ctx, entryID)
	}
	return &QualityFeedbackResult{Quality: q, FeedbackID: feedbackID, AppliedAction: appliedAction}, nil
}

func (s *qualityFeedbackService) notifyDownstream(ctx context.Context, entryID int64) {
	if s.reconciler != nil {
		if _, err := s.reconciler.ReconcileQualityRules(ctx, []int64{entryID}); err != nil {
			logger.Warn("quality feedback reconcile rules failed", "module", "service", "action", "reconcile", "resource", "ai_quality", "result", "failed", "entry_id", entryID, "error", err)
		}
	}
	if s.recommend != nil {
		s.recommend.InvalidateOrderCache()
	}
}

// QualityCorrectionFor 把落库的 q.Correction + q.AISnapshot 转成 API 展示结构；未纠错返回 nil。
func QualityCorrectionFor(q model.EntryAIQuality) *QualityCorrectionView {
	if !q.Corrected && strings.TrimSpace(q.Correction) == "" {
		return nil
	}
	state := parseCorrectionState(q.Correction)
	if !state.Corrected && !q.Corrected {
		return nil
	}
	view := &QualityCorrectionView{
		Corrected: true,
		Actions:   state.Actions,
		Reason:    state.Reason,
		Note:      state.Note,
		UpdatedAt: state.UpdatedAt,
	}
	if snap := parseOriginalSnapshot(q.AISnapshot); snap.Quality != 0 || snap.Category != "" || snap.Details != "" || len(q.AISnapshot) > 0 {
		view.Original = &QualityOriginalSummary{
			Quality:     snap.Quality,
			Category:    snap.Category,
			IsAd:        snap.IsAd,
			IsClickbait: snap.IsClickbait,
		}
	}
	return view
}

// isQualityFeedbackReason 限定与前端原因 chip 一致的 5 个原因 code；自由文本走 note。
func isQualityFeedbackReason(reason string) bool {
	switch reason {
	case QualityFeedbackReasonLowInfo, QualityFeedbackReasonClickbait, QualityFeedbackReasonSoftAd,
		QualityFeedbackReasonCategoryMismatch, QualityFeedbackReasonOther:
		return true
	default:
		return false
	}
}

func isFixedQualityCategory(value string) bool {
	for _, c := range qualityCategoryOrder {
		if c == value {
			return true
		}
	}
	return false
}

func appendActionUnique(actions []string, action string) []string {
	for _, a := range actions {
		if a == action {
			return actions
		}
	}
	return append(actions, action)
}

func qualityStateEqual(a, b qualityEffectiveState) bool {
	aj, err := json.Marshal(a)
	if err != nil {
		return false
	}
	bj, err := json.Marshal(b)
	if err != nil {
		return false
	}
	return string(aj) == string(bj)
}

func parseCorrectionState(raw string) qualityCorrectionState {
	var state qualityCorrectionState
	if strings.TrimSpace(raw) == "" {
		return state
	}
	_ = json.Unmarshal([]byte(raw), &state)
	return state
}

func marshalCorrection(state qualityCorrectionState) string {
	if !state.Corrected {
		return ""
	}
	raw, _ := json.Marshal(state)
	return string(raw)
}

func parseOriginalSnapshot(raw string) qualityOriginalSnapshot {
	var snap qualityOriginalSnapshot
	if strings.TrimSpace(raw) == "" {
		return snap
	}
	_ = json.Unmarshal([]byte(raw), &snap)
	return snap
}

func snapshotFromQuality(q model.EntryAIQuality, scoredAt string) qualityOriginalSnapshot {
	rubricVersion, scoreVersion := qualityVersionFromDetails(q.Details)
	if scoredAt == "" && !q.UpdatedAt.IsZero() {
		scoredAt = q.UpdatedAt.Format(time.RFC3339)
	}
	return qualityOriginalSnapshot{
		Quality:       q.Quality,
		Category:      q.Category,
		IsAd:          q.IsAd,
		AdProb:        q.AdProb,
		IsClickbait:   q.IsClickbait,
		ClickbaitProb: q.ClickbaitProb,
		Confidence:    q.Confidence,
		Model:         q.Model,
		ProviderName:  q.ProviderName,
		Details:       q.Details,
		RubricVersion: rubricVersion,
		ScoreVersion:  scoreVersion,
		ScoredAt:      scoredAt,
	}
}

// BuildQualityOriginalSnapshot 供新鲜 AI 打分落库时写入 ai_snapshot（完整原判）。
func BuildQualityOriginalSnapshot(q model.EntryAIQuality) string {
	snap := snapshotFromQuality(q, time.Now().Format(time.RFC3339))
	raw, _ := json.Marshal(snap)
	return string(raw)
}

func stateFromQuality(q model.EntryAIQuality, correction qualityCorrectionState) qualityEffectiveState {
	return qualityEffectiveState{
		Quality:       q.Quality,
		Category:      q.Category,
		IsAd:          q.IsAd,
		AdProb:        q.AdProb,
		IsClickbait:   q.IsClickbait,
		ClickbaitProb: q.ClickbaitProb,
		Confidence:    q.Confidence,
		Model:         q.Model,
		ProviderName:  q.ProviderName,
		Details:       q.Details,
		Correction:    correction,
	}
}

func stateFromSnapshot(snap qualityOriginalSnapshot) qualityEffectiveState {
	return qualityEffectiveState{
		Quality:       snap.Quality,
		Category:      snap.Category,
		IsAd:          snap.IsAd,
		AdProb:        snap.AdProb,
		IsClickbait:   snap.IsClickbait,
		ClickbaitProb: snap.ClickbaitProb,
		Confidence:    snap.Confidence,
		Model:         snap.Model,
		ProviderName:  snap.ProviderName,
		Details:       snap.Details,
		Correction:    qualityCorrectionState{},
	}
}

func applyStateToQuality(q *model.EntryAIQuality, state qualityEffectiveState) {
	q.Quality = state.Quality
	q.Category = state.Category
	q.IsAd = state.IsAd
	q.AdProb = state.AdProb
	q.IsClickbait = state.IsClickbait
	q.ClickbaitProb = state.ClickbaitProb
	q.Confidence = state.Confidence
	q.Model = state.Model
	q.ProviderName = state.ProviderName
	q.Details = state.Details
}

func qualityVersionFromDetails(details string) (rubricVersion, scoreVersion string) {
	var parsed map[string]any
	if strings.TrimSpace(details) != "" {
		_ = json.Unmarshal([]byte(details), &parsed)
	}
	get := func(key string) string {
		if v, ok := parsed[key].(string); ok {
			return strings.TrimSpace(v)
		}
		return ""
	}
	rubricVersion = get("rubric")
	scoreVersion = get("scoreVersion")
	if scoreVersion == "" {
		scoreVersion = rubricVersion
	}
	if rubricVersion == "" {
		rubricVersion = scoreVersion
	}
	if scoreVersion == "" {
		scoreVersion = "legacy"
	}
	if rubricVersion == "" {
		rubricVersion = "legacy"
	}
	return rubricVersion, scoreVersion
}

// 编译期断言：默认下游能力由现有服务实现，装配失败会在编译期暴露。
var (
	_ QualityRuleReconciler       = (*filterService)(nil)
	_ QualityRecommendInvalidator = (*recommendService)(nil)
)
