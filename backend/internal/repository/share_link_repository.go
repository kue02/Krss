package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/pkg/snowflake"
)

// ShareLinkRepository 只读分享链接仓储（迁移 81/82 的 share_links 表，issue #26）。
// 权限边界在 service 层：本仓储不认识「谁在调」，只认 id / token。
type ShareLinkRepository interface {
	// Create 写入一条链接；token 冲突由调用方重试。
	Create(ctx context.Context, link model.ShareLink) (model.ShareLink, error)
	// List 全部链接，按创建时间倒序。
	List(ctx context.Context) ([]model.ShareLink, error)
	// GetByToken 按公开 token 取；不存在返回 ErrNotFound。
	GetByToken(ctx context.Context, token string) (model.ShareLink, error)
	// GetByID 按内部主键取；不存在返回 ErrNotFound。
	GetByID(ctx context.Context, id int64) (model.ShareLink, error)
	// Delete 撤销即删行；不存在返回 ErrNotFound。
	Delete(ctx context.Context, id int64) error
}

type shareLinkRepository struct {
	db *sql.DB
}

func NewShareLinkRepository(db *sql.DB) ShareLinkRepository {
	return &shareLinkRepository{db: db}
}

const shareLinkColumns = `id, token, target_type, target_id, target_key, feed_ids, web_enabled, expires_at, created_at, updated_at`

// marshalFeedIDs 把订阅 id 列表序列化为 JSON 数组；空列表存空串（区分「无目标订阅」与空数组）。
func marshalFeedIDs(ids []int64) (string, error) {
	if len(ids) == 0 {
		return "", nil
	}
	payload, err := json.Marshal(ids)
	if err != nil {
		return "", err
	}
	return string(payload), nil
}

// unmarshalFeedIDs 解析 JSON 数组；空串 → nil；非法 JSON 报错。
func unmarshalFeedIDs(raw string) ([]int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var ids []int64
	if err := json.Unmarshal([]byte(trimmed), &ids); err != nil {
		return nil, fmt.Errorf("parse feed_ids: %w", err)
	}
	return ids, nil
}

func (r *shareLinkRepository) Create(ctx context.Context, link model.ShareLink) (model.ShareLink, error) {
	if link.ID == 0 {
		link.ID = snowflake.NextID()
	}
	now := time.Now().UTC()
	link.CreatedAt = now
	link.UpdatedAt = now
	var expiresAt any
	if link.ExpiresAt != nil {
		expiresAt = formatTime(*link.ExpiresAt)
	}
	webEnabled := 0
	if link.WebEnabled {
		webEnabled = 1
	}
	feedIDs, err := marshalFeedIDs(link.FeedIDs)
	if err != nil {
		return model.ShareLink{}, err
	}
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO share_links (id, token, target_type, target_id, target_key, feed_ids, web_enabled, expires_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, link.ID, link.Token, link.TargetType, link.TargetID, link.TargetKey, feedIDs, webEnabled, expiresAt,
		formatTime(link.CreatedAt), formatTime(link.UpdatedAt))
	if err != nil {
		return model.ShareLink{}, err
	}
	return link, nil
}

func (r *shareLinkRepository) List(ctx context.Context) ([]model.ShareLink, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+shareLinkColumns+` FROM share_links ORDER BY created_at DESC, id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.ShareLink, 0)
	for rows.Next() {
		link, err := scanShareLink(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, link)
	}
	return out, rows.Err()
}

func (r *shareLinkRepository) GetByToken(ctx context.Context, token string) (model.ShareLink, error) {
	row := r.db.QueryRowContext(ctx, `
		SELECT `+shareLinkColumns+` FROM share_links WHERE token = ?
	`, token)
	return scanShareLink(row.Scan)
}

func (r *shareLinkRepository) GetByID(ctx context.Context, id int64) (model.ShareLink, error) {
	row := r.db.QueryRowContext(ctx, `
		SELECT `+shareLinkColumns+` FROM share_links WHERE id = ?
	`, id)
	return scanShareLink(row.Scan)
}

func (r *shareLinkRepository) Delete(ctx context.Context, id int64) error {
	result, err := r.db.ExecContext(ctx, `DELETE FROM share_links WHERE id = ?`, id)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// shareLinkScanner 统一 *sql.Row / *sql.Rows 的 Scan 签名。
type shareLinkScanner func(dest ...any) error

func scanShareLink(scan shareLinkScanner) (model.ShareLink, error) {
	var (
		link        model.ShareLink
		webEnabled  int
		targetKey   sql.NullString
		feedIDsRaw  sql.NullString
		expiresAt   sql.NullString
		createdAt   string
		updatedAt   string
	)
	if err := scan(&link.ID, &link.Token, &link.TargetType, &link.TargetID, &targetKey, &feedIDsRaw,
		&webEnabled, &expiresAt, &createdAt, &updatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return model.ShareLink{}, ErrNotFound
		}
		return model.ShareLink{}, err
	}
	link.TargetKey = targetKey.String
	feedIDs, err := unmarshalFeedIDs(feedIDsRaw.String)
	if err != nil {
		return model.ShareLink{}, err
	}
	link.FeedIDs = feedIDs
	link.WebEnabled = webEnabled != 0
	if expiresAt.Valid && expiresAt.String != "" {
		exp, err := parseTime(expiresAt.String)
		if err != nil {
			return model.ShareLink{}, err
		}
		link.ExpiresAt = &exp
	}
	link.CreatedAt, _ = parseTime(createdAt)
	link.UpdatedAt, _ = parseTime(updatedAt)
	return link, nil
}
