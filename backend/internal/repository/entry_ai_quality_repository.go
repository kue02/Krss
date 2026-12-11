//go:generate mockgen -source=$GOFILE -destination=mock/$GOFILE -package=mock
package repository

import (
	"context"
	"time"

	"krss/backend/internal/model"
)

// EntryAIQualityRepository 条目 AI 质量打分结果（issue #12，迁移 46）。
type EntryAIQualityRepository interface {
	// Save 写入/覆盖一条打分明细（entry_id 主键，ON CONFLICT 覆盖）。
	Save(ctx context.Context, quality model.EntryAIQuality) error
	// GetBatch 批量取已落库的质量打分；去重 + 200 条上限，没有记录的条目不出现在结果里。
	GetBatch(ctx context.Context, entryIDs []int64) (map[int64]model.EntryAIQuality, error)
}

type entryAIQualityRepository struct {
	db dbtx
}

func NewEntryAIQualityRepository(db dbtx) EntryAIQualityRepository {
	return &entryAIQualityRepository{db: db}
}

func (r *entryAIQualityRepository) Save(ctx context.Context, q model.EntryAIQuality) error {
	now := formatTime(time.Now())
	_, err := r.db.ExecContext(
		ctx,
		`INSERT INTO entry_ai_quality
			(entry_id, quality, category, is_ad, ad_prob, is_clickbait, clickbait_prob,
			 confidence, model, provider_name, details, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
		   updated_at = excluded.updated_at`,
		q.EntryID, q.Quality, q.Category, boolToInt(q.IsAd), q.AdProb,
		boolToInt(q.IsClickbait), q.ClickbaitProb, q.Confidence, q.Model, q.ProviderName,
		q.Details, now, now,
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
	                confidence, model, provider_name, details, created_at, updated_at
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
			q                       model.EntryAIQuality
			isAd, isClickbait       int
			createdAt, updatedAtStr string
		)
		if err := rows.Scan(
			&q.EntryID, &q.Quality, &q.Category, &isAd, &q.AdProb,
			&isClickbait, &q.ClickbaitProb, &q.Confidence, &q.Model,
			&q.ProviderName, &q.Details, &createdAt, &updatedAtStr,
		); err != nil {
			return nil, err
		}
		q.IsAd = isAd == 1
		q.IsClickbait = isClickbait == 1
		q.CreatedAt, _ = parseTime(createdAt)
		q.UpdatedAt, _ = parseTime(updatedAtStr)
		result[q.EntryID] = q
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}
