package repository

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// RecommendBriefing 轻量推荐简报缓存（只保留最新一条）。
type RecommendBriefing struct {
	Content      string
	GeneratedAt  string
	EntryIDsJSON string
	ProfileHash  string
}

// RecommendBriefingRepository 推荐简报存储。
type RecommendBriefingRepository interface {
	SaveRecommendBriefing(ctx context.Context, briefing RecommendBriefing) error
	GetLatestRecommendBriefing(ctx context.Context) (*RecommendBriefing, error)
}

type recommendBriefingRepository struct {
	db dbtx
}

func NewRecommendBriefingRepository(db dbtx) RecommendBriefingRepository {
	return &recommendBriefingRepository{db: db}
}

func (r *recommendBriefingRepository) SaveRecommendBriefing(ctx context.Context, briefing RecommendBriefing) error {
	if briefing.GeneratedAt == "" {
		briefing.GeneratedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if briefing.EntryIDsJSON == "" {
		briefing.EntryIDsJSON = "[]"
	}
	tx, err := beginTx(ctx, r.db)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM recommend_briefings`); err != nil {
		return fmt.Errorf("clear recommend briefings: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO recommend_briefings (generated_at, content, entry_ids, profile_hash) VALUES (?, ?, ?, ?)`,
		briefing.GeneratedAt, briefing.Content, briefing.EntryIDsJSON, briefing.ProfileHash,
	); err != nil {
		return fmt.Errorf("save recommend briefing: %w", err)
	}
	return tx.Commit()
}

func (r *recommendBriefingRepository) GetLatestRecommendBriefing(ctx context.Context) (*RecommendBriefing, error) {
	var briefing RecommendBriefing
	err := r.db.QueryRowContext(ctx,
		`SELECT generated_at, content, entry_ids, profile_hash FROM recommend_briefings ORDER BY id DESC LIMIT 1`,
	).Scan(&briefing.GeneratedAt, &briefing.Content, &briefing.EntryIDsJSON, &briefing.ProfileHash)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("get recommend briefing: %w", err)
	}
	return &briefing, nil
}

var _ RecommendBriefingRepository = (*recommendBriefingRepository)(nil)
