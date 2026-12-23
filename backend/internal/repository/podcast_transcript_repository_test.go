package repository_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func TestPodcastTranscriptRepository_EntryUpsertSyncsSources(t *testing.T) {
	db := testutil.NewTestDB(t)
	entryRepo := repository.NewEntryRepository(db)
	transcriptRepo := repository.NewPodcastTranscriptRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "字幕播客", URL: "https://example.com/feed", Type: "podcast"})
	entry := model.Entry{
		FeedID:       feedID,
		Hash:         "transcript-sources-1",
		Title:        ptr("第 1 期"),
		URL:          ptr("https://example.com/ep1"),
		EnclosureURL: ptr("https://example.com/ep1.mp3"),
		TranscriptSources: []model.PodcastTranscriptSource{
			{URL: "https://example.com/ep1.srt", Type: "application/x-subrip", Language: "zh"},
			{URL: "https://example.com/ep1.vtt", Type: "text/vtt", Language: "zh", Rel: "captions"},
		},
	}
	require.NoError(t, entryRepo.CreateOrUpdate(ctx, entry))
	stored, err := entryRepo.GetExistingEntry(ctx, feedID, "transcript-sources-1", "")
	require.NoError(t, err)
	require.NotNil(t, stored)
	// 刷新比较前读旧条目时必须带回字幕来源，否则 entryContentEqual 每次都判不等。
	require.Equal(t, entry.TranscriptSources, stored.TranscriptSources)

	sources, err := transcriptRepo.GetTranscriptSources(ctx, stored.ID)
	require.NoError(t, err)
	require.Equal(t, []model.PodcastTranscriptSource{
		{URL: "https://example.com/ep1.srt", Type: "application/x-subrip", Language: "zh"},
		{URL: "https://example.com/ep1.vtt", Type: "text/vtt", Language: "zh", Rel: "captions"},
	}, sources)

	// 刷新后用新来源整体替换旧来源（包含走 SkippingTombstones 的入库路径）。
	entry.TranscriptSources = []model.PodcastTranscriptSource{
		{URL: "https://example.com/ep1.json", Type: "application/json", Language: "en"},
	}
	written, err := entryRepo.CreateOrUpdateSkippingTombstones(ctx, entry)
	require.NoError(t, err)
	require.True(t, written)

	sources, err = transcriptRepo.GetTranscriptSources(ctx, stored.ID)
	require.NoError(t, err)
	require.Equal(t, []model.PodcastTranscriptSource{
		{URL: "https://example.com/ep1.json", Type: "application/json", Language: "en"},
	}, sources)

	// 来源为空时清空旧行。
	entry.TranscriptSources = nil
	require.NoError(t, entryRepo.CreateOrUpdate(ctx, entry))
	sources, err = transcriptRepo.GetTranscriptSources(ctx, stored.ID)
	require.NoError(t, err)
	require.Empty(t, sources)
}

func TestPodcastTranscriptRepository_JobLifecycle(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewPodcastTranscriptRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "播客", URL: "https://example.com/job-feed", Type: "podcast"})
	entryID := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: ptr("ep1"), URL: ptr("https://example.com/job-ep1")})

	job := model.PodcastTranscriptJob{
		EntryID: entryID, Status: "processing", Engine: "cloud", Step: "download_audio", Progress: 2,
		Language: "auto", Model: "whisper-1", Provider: "OpenAI",
	}
	claimed, err := repo.ClaimTranscriptJob(ctx, job)
	require.NoError(t, err)
	require.True(t, claimed)

	// 同一集正在跑时不能再起一个任务。
	second, err := repo.ClaimTranscriptJob(ctx, job)
	require.NoError(t, err)
	require.False(t, second)

	require.NoError(t, repo.UpdateTranscriptJob(ctx, entryID, "transcribe", 55))
	running, err := repo.GetTranscriptJob(ctx, entryID)
	require.NoError(t, err)
	require.NotNil(t, running)
	require.Equal(t, "transcribe", running.Step)
	require.Equal(t, 55, running.Progress)

	// 服务重启：遗留 processing 被标为 failed。
	require.NoError(t, repo.FailStaleTranscriptJobs(ctx))
	failed, err := repo.GetTranscriptJob(ctx, entryID)
	require.NoError(t, err)
	require.NotNil(t, failed)
	require.Equal(t, "failed", failed.Status)
	require.Contains(t, failed.Error, "restart")

	// 失败行允许新任务覆盖。
	claimed, err = repo.ClaimTranscriptJob(ctx, job)
	require.NoError(t, err)
	require.True(t, claimed)
	require.NoError(t, repo.FailTranscriptJob(ctx, entryID, "upstream status 401"))
	failed, err = repo.GetTranscriptJob(ctx, entryID)
	require.NoError(t, err)
	require.NotNil(t, failed)
	require.Equal(t, "failed", failed.Status)
	require.Equal(t, "upstream status 401", failed.Error)

	// 成功后写字幕并删除任务行。
	claimed, err = repo.ClaimTranscriptJob(ctx, job)
	require.NoError(t, err)
	require.True(t, claimed)
	transcript := model.PodcastTranscript{
		EntryID:   entryID,
		Source:    "generated",
		Format:    "asr",
		Language:  "zh",
		Text:      "第一句。第二句。",
		Segments:  []model.PodcastTranscriptSegment{{Start: 0, End: 1.5, Text: "第一句。"}, {Start: 1.5, End: 3, Text: "第二句。"}},
		Model:     "whisper-1",
		Provider:  "OpenAI",
		UpdatedAt: time.Now().UTC(),
	}
	require.NoError(t, repo.CompleteTranscriptJob(ctx, transcript))

	stored, err := repo.GetTranscript(ctx, entryID)
	require.NoError(t, err)
	require.NotNil(t, stored)
	require.Equal(t, "generated", stored.Source)
	require.Equal(t, "asr", stored.Format)
	require.Equal(t, "zh", stored.Language)
	require.Len(t, stored.Segments, 2)
	require.InDelta(t, 1.5, stored.Segments[1].Start, 0.001)

	jobAfter, err := repo.GetTranscriptJob(ctx, entryID)
	require.NoError(t, err)
	require.Nil(t, jobAfter)
}
