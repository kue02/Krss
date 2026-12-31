package repository

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// ShadowRule 推荐影子规则：先只观察命中与显式反馈一致率，不参与打分；达到门槛后由用户显式启用写入正式偏好。
type ShadowRule struct {
	ID         int64
	Name       string
	Dimension  string // feed / author / tag
	Value      string // feed id 字符串 / 作者规范小写 / tag id 字符串
	Effect     string // more / less / focus / ignore
	Status     string // shadow / active
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// ShadowRuleStats 影子规则命中统计：Matches 命中的独立条目数；Positive/Negative 为命中条目里的显式正/负反馈数。
type ShadowRuleStats struct {
	Matches  int
	Positive int
	Negative int
}

// RecommendShadowRuleRepository 影子规则存储。
type RecommendShadowRuleRepository interface {
	ListShadowRules(ctx context.Context) ([]ShadowRule, error)
	GetShadowRule(ctx context.Context, id int64) (*ShadowRule, error)
	CreateShadowRule(ctx context.Context, rule ShadowRule) (ShadowRule, error)
	UpdateShadowRuleStatus(ctx context.Context, id int64, status string) error
	DeleteShadowRule(ctx context.Context, id int64) error
	RecordShadowHits(ctx context.Context, ruleID int64, entryIDs []int64, at time.Time) error
	ShadowRuleStats(ctx context.Context, ruleID int64) (ShadowRuleStats, error)
}

type recommendShadowRuleRepository struct {
	db dbtx
}

func NewRecommendShadowRuleRepository(db dbtx) RecommendShadowRuleRepository {
	return &recommendShadowRuleRepository{db: db}
}

func (r *recommendShadowRuleRepository) ListShadowRules(ctx context.Context) ([]ShadowRule, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT id, name, dimension, value, effect, status, created_at, updated_at
		   FROM recommend_shadow_rules
		  ORDER BY CASE status WHEN 'shadow' THEN 0 ELSE 1 END, created_at DESC, id DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list shadow rules: %w", err)
	}
	defer rows.Close()
	out := make([]ShadowRule, 0)
	for rows.Next() {
		var rule ShadowRule
		var createdRaw, updatedRaw string
		if err := rows.Scan(&rule.ID, &rule.Name, &rule.Dimension, &rule.Value, &rule.Effect, &rule.Status, &createdRaw, &updatedRaw); err != nil {
			return nil, err
		}
		if t, perr := parseTime(createdRaw); perr == nil {
			rule.CreatedAt = t
		}
		if t, perr := parseTime(updatedRaw); perr == nil {
			rule.UpdatedAt = t
		}
		out = append(out, rule)
	}
	return out, rows.Err()
}

func (r *recommendShadowRuleRepository) GetShadowRule(ctx context.Context, id int64) (*ShadowRule, error) {
	var rule ShadowRule
	var createdRaw, updatedRaw string
	err := r.db.QueryRowContext(ctx,
		`SELECT id, name, dimension, value, effect, status, created_at, updated_at
		   FROM recommend_shadow_rules WHERE id = ?`, id,
	).Scan(&rule.ID, &rule.Name, &rule.Dimension, &rule.Value, &rule.Effect, &rule.Status, &createdRaw, &updatedRaw)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, fmt.Errorf("get shadow rule: %w", err)
	}
	if t, perr := parseTime(createdRaw); perr == nil {
		rule.CreatedAt = t
	}
	if t, perr := parseTime(updatedRaw); perr == nil {
		rule.UpdatedAt = t
	}
	return &rule, nil
}

func (r *recommendShadowRuleRepository) CreateShadowRule(ctx context.Context, rule ShadowRule) (ShadowRule, error) {
	now := formatTime(time.Now())
	if rule.Status == "" {
		rule.Status = "shadow"
	}
	_, err := r.db.ExecContext(ctx,
		`INSERT INTO recommend_shadow_rules (name, dimension, value, effect, status, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(dimension, value, effect) DO UPDATE SET
		   name = excluded.name,
		   updated_at = excluded.updated_at`,
		rule.Name, rule.Dimension, rule.Value, rule.Effect, rule.Status, now, now,
	)
	if err != nil {
		return ShadowRule{}, fmt.Errorf("create shadow rule: %w", err)
	}
	row := r.db.QueryRowContext(ctx,
		`SELECT id, name, dimension, value, effect, status, created_at, updated_at
		   FROM recommend_shadow_rules WHERE dimension = ? AND value = ? AND effect = ?`,
		rule.Dimension, rule.Value, rule.Effect,
	)
	var out ShadowRule
	var createdRaw, updatedRaw string
	if err := row.Scan(&out.ID, &out.Name, &out.Dimension, &out.Value, &out.Effect, &out.Status, &createdRaw, &updatedRaw); err != nil {
		return ShadowRule{}, fmt.Errorf("load created shadow rule: %w", err)
	}
	if t, perr := parseTime(createdRaw); perr == nil {
		out.CreatedAt = t
	}
	if t, perr := parseTime(updatedRaw); perr == nil {
		out.UpdatedAt = t
	}
	return out, nil
}

func (r *recommendShadowRuleRepository) UpdateShadowRuleStatus(ctx context.Context, id int64, status string) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE recommend_shadow_rules SET status = ?, updated_at = ? WHERE id = ?`,
		status, formatTime(time.Now()), id,
	)
	if err != nil {
		return fmt.Errorf("update shadow rule status: %w", err)
	}
	return nil
}

func (r *recommendShadowRuleRepository) DeleteShadowRule(ctx context.Context, id int64) error {
	_, err := r.db.ExecContext(ctx, `DELETE FROM recommend_shadow_rules WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete shadow rule: %w", err)
	}
	return nil
}

func (r *recommendShadowRuleRepository) RecordShadowHits(ctx context.Context, ruleID int64, entryIDs []int64, at time.Time) error {
	ids := uniquePositiveIDs(entryIDs)
	if ruleID <= 0 || len(ids) == 0 {
		return nil
	}
	now := formatTime(at)
	tx, err := beginTx(ctx, r.db)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO recommend_shadow_hits (rule_id, entry_id, created_at)
			 SELECT ?, id, ? FROM entries WHERE id = ?`,
			ruleID, now, id,
		); err != nil {
			return fmt.Errorf("record shadow hit: %w", err)
		}
	}
	return tx.Commit()
}

func (r *recommendShadowRuleRepository) ShadowRuleStats(ctx context.Context, ruleID int64) (ShadowRuleStats, error) {
	var stats ShadowRuleStats
	err := r.db.QueryRowContext(ctx,
		`SELECT COUNT(*),
		        COALESCE(SUM(CASE WHEN e.starred = 1 OR e.read_completed = 1 OR e.interested = 1 THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN (e.starred = 1 OR e.read_completed = 1 OR e.interested = 1) THEN 0
		                          WHEN e.not_interested = 1 OR e.muted = 1 OR e.folded = 1 THEN 1 ELSE 0 END), 0)
		   FROM recommend_shadow_hits h
		   INNER JOIN entries e ON e.id = h.entry_id
		  WHERE h.rule_id = ?`, ruleID,
	).Scan(&stats.Matches, &stats.Positive, &stats.Negative)
	if err != nil {
		return ShadowRuleStats{}, fmt.Errorf("shadow rule stats: %w", err)
	}
	return stats, nil
}

var _ RecommendShadowRuleRepository = (*recommendShadowRuleRepository)(nil)
