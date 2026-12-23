package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"krss/backend/internal/model"
)

// PodcastTranscriptRepository 持久化播客字幕来源、已就绪字幕与异步任务状态（迁移 50）。
type PodcastTranscriptRepository interface {
	GetTranscript(ctx context.Context, entryID int64) (*model.PodcastTranscript, error)
	GetTranscriptSources(ctx context.Context, entryID int64) ([]model.PodcastTranscriptSource, error)
	// ReplaceTranscriptSources 整体替换某集字幕来源（供老库单集首次打开时从订阅源回填）。
	ReplaceTranscriptSources(ctx context.Context, entryID int64, sources []model.PodcastTranscriptSource) error
	GetTranscriptJob(ctx context.Context, entryID int64) (*model.PodcastTranscriptJob, error)
	// ClaimTranscriptJob 原子占坑：同一集同时只允许一个任务运行。
	// 已存在 processing 任务时返回 false；failed 行允许被新任务覆盖。
	ClaimTranscriptJob(ctx context.Context, job model.PodcastTranscriptJob) (bool, error)
	UpdateTranscriptJob(ctx context.Context, entryID int64, step string, progress int) error
	// CompleteTranscriptJob 在一个事务里写入字幕并删除任务行。
	CompleteTranscriptJob(ctx context.Context, transcript model.PodcastTranscript) error
	FailTranscriptJob(ctx context.Context, entryID int64, errMsg string) error
	// FailStaleTranscriptJobs 服务启动时把重启前遗留的 processing 任务标为失败。
	FailStaleTranscriptJobs(ctx context.Context) error
}

type podcastTranscriptRepository struct {
	db *sql.DB
}

func NewPodcastTranscriptRepository(db *sql.DB) PodcastTranscriptRepository {
	return &podcastTranscriptRepository{db: db}
}

func (r *podcastTranscriptRepository) GetTranscript(ctx context.Context, entryID int64) (*model.PodcastTranscript, error) {
	var (
		t           model.PodcastTranscript
		segmentsRaw string
		updatedAt   string
	)
	err := r.db.QueryRowContext(
		ctx,
		`SELECT entry_id, source, format, language, text, segments, model, provider, updated_at
		 FROM podcast_transcripts WHERE entry_id = ?`,
		entryID,
	).Scan(&t.EntryID, &t.Source, &t.Format, &t.Language, &t.Text, &segmentsRaw, &t.Model, &t.Provider, &updatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if segmentsRaw != "" {
		if err := json.Unmarshal([]byte(segmentsRaw), &t.Segments); err != nil {
			t.Segments = nil
		}
	}
	if t.Segments == nil {
		t.Segments = []model.PodcastTranscriptSegment{}
	}
	t.UpdatedAt, _ = parseTime(updatedAt)
	return &t, nil
}

func (r *podcastTranscriptRepository) GetTranscriptSources(ctx context.Context, entryID int64) ([]model.PodcastTranscriptSource, error) {
	return queryTranscriptSources(ctx, r.db, entryID)
}

func queryTranscriptSources(ctx context.Context, db dbtx, entryID int64) ([]model.PodcastTranscriptSource, error) {
	rows, err := db.QueryContext(
		ctx,
		`SELECT url, type, language, rel FROM podcast_transcript_sources
		 WHERE entry_id = ? ORDER BY position ASC, url ASC`,
		entryID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.PodcastTranscriptSource, 0, 2)
	for rows.Next() {
		var s model.PodcastTranscriptSource
		if err := rows.Scan(&s.URL, &s.Type, &s.Language, &s.Rel); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *podcastTranscriptRepository) ReplaceTranscriptSources(ctx context.Context, entryID int64, sources []model.PodcastTranscriptSource) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM podcast_transcript_sources WHERE entry_id = ?`, entryID); err != nil {
		return err
	}
	for i, source := range sources {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO podcast_transcript_sources (entry_id, url, type, language, rel, position) VALUES (?, ?, ?, ?, ?, ?)`,
			entryID, source.URL, source.Type, source.Language, source.Rel, i,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (r *podcastTranscriptRepository) GetTranscriptJob(ctx context.Context, entryID int64) (*model.PodcastTranscriptJob, error) {
	var (
		j                    model.PodcastTranscriptJob
		startedAt, updatedAt string
	)
	err := r.db.QueryRowContext(
		ctx,
		`SELECT entry_id, status, engine, step, progress, error, language, model, provider, started_at, updated_at
		 FROM podcast_transcript_jobs WHERE entry_id = ?`,
		entryID,
	).Scan(&j.EntryID, &j.Status, &j.Engine, &j.Step, &j.Progress, &j.Error, &j.Language, &j.Model, &j.Provider, &startedAt, &updatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	j.StartedAt, _ = parseTime(startedAt)
	j.UpdatedAt, _ = parseTime(updatedAt)
	return &j, nil
}

func (r *podcastTranscriptRepository) ClaimTranscriptJob(ctx context.Context, job model.PodcastTranscriptJob) (bool, error) {
	now := formatTime(time.Now())
	started := job.StartedAt
	if started.IsZero() {
		started = time.Now()
	}
	res, err := r.db.ExecContext(
		ctx,
		`INSERT INTO podcast_transcript_jobs
		   (entry_id, status, engine, step, progress, error, language, model, provider, started_at, updated_at)
		 VALUES (?, 'processing', ?, ?, ?, '', ?, ?, ?, ?, ?)
		 ON CONFLICT(entry_id) DO UPDATE SET
		   status = 'processing',
		   engine = excluded.engine,
		   step = excluded.step,
		   progress = excluded.progress,
		   error = '',
		   language = excluded.language,
		   model = excluded.model,
		   provider = excluded.provider,
		   started_at = excluded.started_at,
		   updated_at = excluded.updated_at
		 WHERE podcast_transcript_jobs.status <> 'processing'`,
		job.EntryID,
		job.Engine,
		job.Step,
		job.Progress,
		job.Language,
		job.Model,
		job.Provider,
		formatTime(started),
		now,
	)
	if err != nil {
		return false, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return affected > 0, nil
}

func (r *podcastTranscriptRepository) UpdateTranscriptJob(ctx context.Context, entryID int64, step string, progress int) error {
	if progress < 0 {
		progress = 0
	}
	if progress > 100 {
		progress = 100
	}
	_, err := r.db.ExecContext(
		ctx,
		`UPDATE podcast_transcript_jobs SET step = ?, progress = ?, updated_at = ?
		 WHERE entry_id = ? AND status = 'processing'`,
		step,
		progress,
		formatTime(time.Now()),
		entryID,
	)
	return err
}

func (r *podcastTranscriptRepository) CompleteTranscriptJob(ctx context.Context, transcript model.PodcastTranscript) error {
	segments, err := json.Marshal(transcript.Segments)
	if err != nil {
		return err
	}
	if transcript.UpdatedAt.IsZero() {
		transcript.UpdatedAt = time.Now()
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO podcast_transcripts
		   (entry_id, source, format, language, text, segments, model, provider, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(entry_id) DO UPDATE SET
		   source = excluded.source,
		   format = excluded.format,
		   language = excluded.language,
		   text = excluded.text,
		   segments = excluded.segments,
		   model = excluded.model,
		   provider = excluded.provider,
		   updated_at = excluded.updated_at`,
		transcript.EntryID,
		transcript.Source,
		transcript.Format,
		transcript.Language,
		transcript.Text,
		string(segments),
		transcript.Model,
		transcript.Provider,
		formatTime(transcript.UpdatedAt),
	)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM podcast_transcript_jobs WHERE entry_id = ?`, transcript.EntryID); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *podcastTranscriptRepository) FailTranscriptJob(ctx context.Context, entryID int64, errMsg string) error {
	_, err := r.db.ExecContext(
		ctx,
		`UPDATE podcast_transcript_jobs SET status = 'failed', error = ?, updated_at = ?
		 WHERE entry_id = ?`,
		errMsg,
		formatTime(time.Now()),
		entryID,
	)
	return err
}

func (r *podcastTranscriptRepository) FailStaleTranscriptJobs(ctx context.Context) error {
	_, err := r.db.ExecContext(
		ctx,
		`UPDATE podcast_transcript_jobs
		 SET status = 'failed', error = 'Interrupted by service restart. Please retry.', updated_at = ?
		 WHERE status = 'processing'`,
		formatTime(time.Now()),
	)
	return err
}
