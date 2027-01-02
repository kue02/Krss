package repository

import (
	"context"
	"database/sql"
	"time"

	"github.com/kue02/krss/sdk/model"
)

// QualityFeedbackRecord 一条本地质量纠错流水（entry_ai_quality_feedback）。
// 保存 AI 原判、动作前/后的有效状态、动作/原因/备注、版本与时间，供离线评测与校准追溯；
// 不改变全局 rubric，也不自动参与在线训练。
type QualityFeedbackRecord struct {
	ID            int64  `json:"id"`
	EntryID       int64  `json:"entryId"`
	Action        string `json:"action"`
	Reason        string `json:"reason,omitempty"`
	Note          string `json:"note,omitempty"`
	AISnapshot    string `json:"aiOriginal"`
	BeforeState   string `json:"beforeState"`
	AfterState    string `json:"afterState"`
	RubricVersion string `json:"rubricVersion,omitempty"`
	ScoreVersion  string `json:"scoreVersion,omitempty"`
	StateChange   bool   `json:"stateChange"`
	CreatedAt     string `json:"createdAt"`
}

// QualityFeedbackRepository 质量纠错落库与流水读取。
type QualityFeedbackRepository interface {
	// SaveCorrection 在单事务里写 effective 结果（entry_ai_quality）并追加一条纠错流水，返回流水 id。
	SaveCorrection(ctx context.Context, q model.EntryAIQuality, fb QualityFeedbackRecord) (int64, error)
	// ListFeedback 取某条目的纠错流水（新→旧）。
	ListFeedback(ctx context.Context, entryID int64, limit int) ([]QualityFeedbackRecord, error)
	// GetFeedback 取单条流水。
	GetFeedback(ctx context.Context, id int64) (QualityFeedbackRecord, error)
	// LatestStateFeedback 取某条目最近一次改变有效状态（含纠错/撤销/恢复 AI）的流水。
	LatestStateFeedback(ctx context.Context, entryID int64) (QualityFeedbackRecord, error)
	// ListAllFeedback 导出全部纠错流水（旧→新），供离线评测 CLI 使用。
	ListAllFeedback(ctx context.Context, limit int) ([]QualityFeedbackRecord, error)
}

type qualityFeedbackRepository struct {
	db *sql.DB
}

func NewQualityFeedbackRepository(db *sql.DB) QualityFeedbackRepository {
	return &qualityFeedbackRepository{db: db}
}

func (r *qualityFeedbackRepository) SaveCorrection(ctx context.Context, q model.EntryAIQuality, fb QualityFeedbackRecord) (int64, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	now := time.Now()
	if fb.CreatedAt == "" {
		fb.CreatedAt = formatTime(now)
	}
	correctedAt := ""
	if q.Corrected && !q.CorrectedAt.IsZero() {
		correctedAt = formatTime(q.CorrectedAt)
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE entry_ai_quality SET
		   quality = ?, category = ?, is_ad = ?, ad_prob = ?, is_clickbait = ?, clickbait_prob = ?,
		   confidence = ?, model = ?, provider_name = ?, details = ?,
		   ai_snapshot = ?, corrected = ?, correction = ?, corrected_at = ?, updated_at = ?
		 WHERE entry_id = ?`,
		q.Quality, q.Category, boolToInt(q.IsAd), q.AdProb,
		boolToInt(q.IsClickbait), q.ClickbaitProb, q.Confidence, q.Model, q.ProviderName, q.Details,
		q.AISnapshot, boolToInt(q.Corrected), q.Correction, correctedAt, formatTime(now), q.EntryID,
	)
	if err != nil {
		return 0, err
	}
	if rows, rowErr := res.RowsAffected(); rowErr == nil && rows == 0 {
		return 0, sql.ErrNoRows
	}

	inserted, err := tx.ExecContext(ctx,
		`INSERT INTO entry_ai_quality_feedback
			(entry_id, action, reason, note, ai_snapshot, before_state, after_state, rubric_version, score_version, state_change, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		fb.EntryID, fb.Action, fb.Reason, fb.Note, fb.AISnapshot, fb.BeforeState, fb.AfterState,
		fb.RubricVersion, fb.ScoreVersion, boolToInt(fb.StateChange), fb.CreatedAt,
	)
	if err != nil {
		return 0, err
	}
	id, err := inserted.LastInsertId()
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

const qualityFeedbackColumns = `id, entry_id, action, reason, note, ai_snapshot, before_state, after_state, rubric_version, score_version, state_change, created_at`

func scanQualityFeedback(scan func(dest ...interface{}) error) (QualityFeedbackRecord, error) {
	var (
		fb          QualityFeedbackRecord
		stateChange int
	)
	if err := scan(
		&fb.ID, &fb.EntryID, &fb.Action, &fb.Reason, &fb.Note, &fb.AISnapshot,
		&fb.BeforeState, &fb.AfterState, &fb.RubricVersion, &fb.ScoreVersion, &stateChange, &fb.CreatedAt,
	); err != nil {
		return fb, err
	}
	fb.StateChange = stateChange == 1
	return fb, nil
}

func (r *qualityFeedbackRepository) ListFeedback(ctx context.Context, entryID int64, limit int) ([]QualityFeedbackRecord, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+qualityFeedbackColumns+` FROM entry_ai_quality_feedback
		  WHERE entry_id = ? ORDER BY id DESC LIMIT ?`, entryID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]QualityFeedbackRecord, 0)
	for rows.Next() {
		fb, scanErr := scanQualityFeedback(rows.Scan)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, fb)
	}
	return out, rows.Err()
}

func (r *qualityFeedbackRepository) GetFeedback(ctx context.Context, id int64) (QualityFeedbackRecord, error) {
	row := r.db.QueryRowContext(ctx,
		`SELECT `+qualityFeedbackColumns+` FROM entry_ai_quality_feedback WHERE id = ?`, id)
	return scanQualityFeedback(row.Scan)
}

func (r *qualityFeedbackRepository) LatestStateFeedback(ctx context.Context, entryID int64) (QualityFeedbackRecord, error) {
	row := r.db.QueryRowContext(ctx,
		`SELECT `+qualityFeedbackColumns+` FROM entry_ai_quality_feedback
		  WHERE entry_id = ? AND state_change = 1 AND action <> 'undo' ORDER BY id DESC LIMIT 1`, entryID)
	return scanQualityFeedback(row.Scan)
}

func (r *qualityFeedbackRepository) ListAllFeedback(ctx context.Context, limit int) ([]QualityFeedbackRecord, error) {
	if limit <= 0 || limit > 100000 {
		limit = 100000
	}
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+qualityFeedbackColumns+` FROM entry_ai_quality_feedback
		  ORDER BY id ASC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]QualityFeedbackRecord, 0)
	for rows.Next() {
		fb, scanErr := scanQualityFeedback(rows.Scan)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, fb)
	}
	return out, rows.Err()
}
