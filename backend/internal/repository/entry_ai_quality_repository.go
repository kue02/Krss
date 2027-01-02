//go:generate mockgen -source=$GOFILE -destination=mock/$GOFILE -package=mock
package repository

import (
	"context"
	"time"

	"github.com/kue02/krss/sdk/model"
)

// EntryAIQualityRepository 条目 AI 质量打分结果（issue #12，迁移 46）。
type EntryAIQualityRepository interface {
	// Save 写入/覆盖一条打分明细（entry_id 主键，ON CONFLICT 覆盖）。
	Save(ctx context.Context, quality model.EntryAIQuality) error
	// GetBatch 批量取已落库的质量打分；去重 + 200 条上限，没有记录的条目不出现在结果里。
	GetBatch(ctx context.Context, entryIDs []int64) (map[int64]model.EntryAIQuality, error)
	// ListRecent 按「最近一次打分时间」倒序取最近 limit 条已落库的打分记录（设置页预览的历史），
	// 联表带出标题与所属订阅名；条目已被删掉的打分记录直接跳过。
	ListRecent(ctx context.Context, limit int) ([]RecentQualityRecord, error)
}

// RecentQualityRecord 一条「已打过分的条目」汇总行：打分明细 + 条目标题 + 所属订阅（供设置页预览历史）。
type RecentQualityRecord struct {
	Quality model.EntryAIQuality
	Title   string
	FeedID  int64
	Feed    string
}

// ActiveQualityCorrection 当前生效中的人工质量纠错（entry_ai_quality.corrected=1）：
// 带出所属订阅与条目正文摘录，供打分前检索本地相似纠错样例与离线校准汇总复用。
// 已撤销 / 已恢复 AI 原判的记录 corrected=0，不在此列。
type ActiveQualityCorrection struct {
	Quality        model.EntryAIQuality
	FeedbackID     int64
	FeedID         int64
	FeedTitle      string
	Title          string
	ContentExcerpt string
}

type entryAIQualityRepository struct {
	db dbtx
}

func NewEntryAIQualityRepository(db dbtx) EntryAIQualityRepository {
	return &entryAIQualityRepository{db: db}
}

func (r *entryAIQualityRepository) Save(ctx context.Context, q model.EntryAIQuality) error {
	now := formatTime(time.Now())
	correctedAt := ""
	if q.Corrected && !q.CorrectedAt.IsZero() {
		correctedAt = formatTime(q.CorrectedAt)
	}
	_, err := r.db.ExecContext(
		ctx,
		`INSERT INTO entry_ai_quality
			(entry_id, quality, category, is_ad, ad_prob, is_clickbait, clickbait_prob,
			 confidence, model, provider_name, details, ai_snapshot, corrected, correction, corrected_at, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(entry_id) DO UPDATE SET
		   quality = excluded.quality,
		   category = excluded.category,
		   is_ad = excluded.is_ad,
		   ad_prob = excluded.ad_prob,
		   is_clickbait = excluded.is_clickbait,
		   clickbait_prob = excluded.clickbait_prob,
		   confidence = excluded.confidence,
		   model = excluded.model,
		   provider_name = excluded.provider_name,
		   details = excluded.details,
		   ai_snapshot = excluded.ai_snapshot,
		   corrected = excluded.corrected,
		   correction = excluded.correction,
		   corrected_at = excluded.corrected_at,
		   updated_at = excluded.updated_at`,
		q.EntryID, q.Quality, q.Category, boolToInt(q.IsAd), q.AdProb,
		boolToInt(q.IsClickbait), q.ClickbaitProb, q.Confidence, q.Model, q.ProviderName,
		q.Details, q.AISnapshot, boolToInt(q.Corrected), q.Correction, correctedAt, now, now,
	)
	return err
}

func (r *entryAIQualityRepository) GetBatch(ctx context.Context, entryIDs []int64) (map[int64]model.EntryAIQuality, error) {
	result := make(map[int64]model.EntryAIQuality)
	if len(entryIDs) == 0 {
		return result, nil
	}
	seen := make(map[int64]struct{}, len(entryIDs))
	ids := make([]int64, 0, len(entryIDs))
	for _, id := range entryIDs {
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
		if len(ids) >= 200 {
			break
		}
	}

	query := `SELECT entry_id, quality, category, is_ad, ad_prob, is_clickbait, clickbait_prob,
	                confidence, model, provider_name, details, ai_snapshot, corrected, correction, corrected_at, created_at, updated_at
	          FROM entry_ai_quality WHERE entry_id IN (`
	args := make([]interface{}, 0, len(ids))
	for i, id := range ids {
		if i > 0 {
			query += ","
		}
		query += "?"
		args = append(args, id)
	}
	query += ")"

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var (
			q                                    model.EntryAIQuality
			isAd, isClickbait, corrected         int
			createdAt, updatedAtStr, correctedAt string
		)
		if err := rows.Scan(
			&q.EntryID, &q.Quality, &q.Category, &isAd, &q.AdProb,
			&isClickbait, &q.ClickbaitProb, &q.Confidence, &q.Model,
			&q.ProviderName, &q.Details, &q.AISnapshot, &corrected, &q.Correction, &correctedAt, &createdAt, &updatedAtStr,
		); err != nil {
			return nil, err
		}
		q.IsAd = isAd == 1
		q.IsClickbait = isClickbait == 1
		q.Corrected = corrected == 1
		q.CorrectedAt, _ = parseTime(correctedAt)
		q.CreatedAt, _ = parseTime(createdAt)
		q.UpdatedAt, _ = parseTime(updatedAtStr)
		result[q.EntryID] = q
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// ListRecent 设置页「质量打分预览」的历史来源：直接读已落库的 entry_ai_quality，
// 按 updated_at 倒序（每次打分都会刷新 updated_at）取最近 limit 条。
// 用 julianday() 比较而不是字符串排序：RFC3339Nano 字符串在不同小数位长度下字典序不可靠。
func (r *entryAIQualityRepository) ListRecent(ctx context.Context, limit int) ([]RecentQualityRecord, error) {
	if limit <= 0 {
		return []RecentQualityRecord{}, nil
	}
	rows, err := r.db.QueryContext(ctx,
		`SELECT q.entry_id, q.quality, q.category, q.is_ad, q.ad_prob, q.is_clickbait, q.clickbait_prob,
		        q.confidence, q.model, q.provider_name, q.details, q.ai_snapshot, q.corrected, q.correction, q.corrected_at, q.created_at, q.updated_at,
		        COALESCE(e.title, ''), COALESCE(e.feed_id, 0), COALESCE(f.title, '')
		   FROM entry_ai_quality q
		   JOIN entries e ON e.id = q.entry_id
		   LEFT JOIN feeds f ON f.id = e.feed_id
		  ORDER BY julianday(q.updated_at) DESC, q.entry_id DESC
		  LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]RecentQualityRecord, 0, limit)
	for rows.Next() {
		var (
			record                               RecentQualityRecord
			q                                    model.EntryAIQuality
			isAd, isClickbait, corrected         int
			createdAt, updatedAtStr, correctedAt string
		)
		if err := rows.Scan(
			&q.EntryID, &q.Quality, &q.Category, &isAd, &q.AdProb,
			&isClickbait, &q.ClickbaitProb, &q.Confidence, &q.Model,
			&q.ProviderName, &q.Details, &q.AISnapshot, &corrected, &q.Correction, &correctedAt, &createdAt, &updatedAtStr,
			&record.Title, &record.FeedID, &record.Feed,
		); err != nil {
			return nil, err
		}
		q.IsAd = isAd == 1
		q.IsClickbait = isClickbait == 1
		q.Corrected = corrected == 1
		q.CorrectedAt, _ = parseTime(correctedAt)
		q.CreatedAt, _ = parseTime(createdAt)
		q.UpdatedAt, _ = parseTime(updatedAtStr)
		record.Quality = q
		result = append(result, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// ListActiveCorrections 按纠错时间倒序列出当前生效中的本地纠错样例（仅 corrected=1）。
// 只读、带上限；正文只取前 2000 字符作为关键词匹配摘录，避免把整篇长文拉进内存。
func (r *entryAIQualityRepository) ListActiveCorrections(ctx context.Context, limit int) ([]ActiveQualityCorrection, error) {
	if limit <= 0 {
		return []ActiveQualityCorrection{}, nil
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := r.db.QueryContext(ctx,
		`SELECT q.entry_id, q.quality, q.category, q.is_ad, q.ad_prob, q.is_clickbait, q.clickbait_prob,
		        q.confidence, q.model, q.provider_name, q.details, q.ai_snapshot, q.corrected, q.correction, q.corrected_at, q.created_at, q.updated_at,
		        COALESCE(e.feed_id, 0), COALESCE(f.title, ''), COALESCE(e.title, ''),
		        SUBSTR(COALESCE(NULLIF(e.readable_content, ''), e.content, ''), 1, 2000),
		        COALESCE((SELECT fb.id FROM entry_ai_quality_feedback fb WHERE fb.entry_id = q.entry_id ORDER BY fb.id DESC LIMIT 1), 0)
		   FROM entry_ai_quality q
		   JOIN entries e ON e.id = q.entry_id
		   LEFT JOIN feeds f ON f.id = e.feed_id
		  WHERE q.corrected = 1
		  ORDER BY julianday(q.corrected_at) DESC, q.entry_id DESC
		  LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]ActiveQualityCorrection, 0, limit)
	for rows.Next() {
		var (
			record                               ActiveQualityCorrection
			q                                    model.EntryAIQuality
			isAd, isClickbait, corrected         int
			createdAt, updatedAtStr, correctedAt string
		)
		if err := rows.Scan(
			&q.EntryID, &q.Quality, &q.Category, &isAd, &q.AdProb,
			&isClickbait, &q.ClickbaitProb, &q.Confidence, &q.Model,
			&q.ProviderName, &q.Details, &q.AISnapshot, &corrected, &q.Correction, &correctedAt, &createdAt, &updatedAtStr,
			&record.FeedID, &record.FeedTitle, &record.Title, &record.ContentExcerpt, &record.FeedbackID,
		); err != nil {
			return nil, err
		}
		q.IsAd = isAd == 1
		q.IsClickbait = isClickbait == 1
		q.Corrected = corrected == 1
		q.CorrectedAt, _ = parseTime(correctedAt)
		q.CreatedAt, _ = parseTime(createdAt)
		q.UpdatedAt, _ = parseTime(updatedAtStr)
		record.Quality = q
		result = append(result, record)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// ListStaleQualityEntryIDs 列出 details 里 rubric/scoreVersion 与当前版本不一致的已打分条目（旧版 v1 等），
// 供启动后的后台版本升级刷新使用；按最后打分时间从旧到新，只读且有上限。
func (r *entryAIQualityRepository) ListStaleQualityEntryIDs(ctx context.Context, rubricVersion, scoreVersion string, limit int) ([]int64, error) {
	if limit <= 0 {
		return []int64{}, nil
	}
	if limit > 500 {
		limit = 500
	}
	rubricNeedle := `%"rubric":"` + rubricVersion + `"%`
	scoreNeedle := `%"scoreVersion":"` + scoreVersion + `"%`
	rows, err := r.db.QueryContext(ctx,
		`SELECT q.entry_id
		   FROM entry_ai_quality q
		   JOIN entries e ON e.id = q.entry_id
		  WHERE q.details NOT LIKE ? OR q.details NOT LIKE ?
		  ORDER BY julianday(q.updated_at) ASC, q.entry_id ASC
		  LIMIT ?`,
		rubricNeedle, scoreNeedle, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]int64, 0, limit)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
