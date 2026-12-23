package repository_test

import (
	"context"
	"testing"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"

	"github.com/stretchr/testify/require"
)

func newFeedbackEntry(t *testing.T, repo repository.EntryRepository, feedID int64, title, url string) model.Entry {
	t.Helper()
	entry := model.Entry{FeedID: feedID, Title: &title, URL: &url, Hash: hashString(url)}
	require.NoError(t, repo.CreateOrUpdate(context.Background(), entry))
	list, err := repo.List(context.Background(), repository.EntryListFilter{FeedID: &feedID})
	require.NoError(t, err)
	for _, e := range list {
		if *e.URL == url {
			return e
		}
	}
	require.Fail(t, "entry not found after create")
	return model.Entry{}
}

// TestEntryRepository_MarkOpened 累加打开次数、刷新 opened_at（每次调用累加）。
func TestEntryRepository_MarkOpened(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	entry := newFeedbackEntry(t, repo, feedID, "打开", "https://example.com/open")

	count, openedAt, err := repo.MarkOpened(ctx, entry.ID)
	require.NoError(t, err)
	require.Equal(t, 1, count)
	require.False(t, openedAt.IsZero())

	count, _, err = repo.MarkOpened(ctx, entry.ID)
	require.NoError(t, err)
	require.Equal(t, 2, count)

	fetched, err := repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.Equal(t, 2, fetched.OpenCount)
	require.NotNil(t, fetched.OpenedAt)
}

// TestEntryRepository_MarkReadComplete 置读完并标已读（幂等）。
func TestEntryRepository_MarkReadComplete(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	entry := newFeedbackEntry(t, repo, feedID, "读完", "https://example.com/done")

	require.NoError(t, repo.MarkReadComplete(ctx, entry.ID))
	fetched, err := repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.True(t, fetched.ReadCompleted)
	require.True(t, fetched.Read)

	// 幂等：再调一次不回退。
	require.NoError(t, repo.MarkReadComplete(ctx, entry.ID))
	fetched, err = repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.True(t, fetched.ReadCompleted)
	require.True(t, fetched.Read)
}

// TestEntryRepository_SetNotInterested 置/清不感兴趣；撤销不标已读、不删条目。
func TestEntryRepository_SetNotInterested(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	entry := newFeedbackEntry(t, repo, feedID, "不感兴趣", "https://example.com/meh")

	require.NoError(t, repo.SetNotInterested(ctx, entry.ID, true))
	fetched, err := repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.True(t, fetched.NotInterested)
	require.False(t, fetched.Read, "撤销前不应标已读")

	require.NoError(t, repo.SetNotInterested(ctx, entry.ID, false))
	fetched, err = repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.False(t, fetched.NotInterested)
	require.False(t, fetched.Read)
}

// TestEntryRepository_ReadStatusClearsReadCompleted 标回未读清 read_completed；标已读保留。
func TestEntryRepository_ReadStatusClearsReadCompleted(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	entry := newFeedbackEntry(t, repo, feedID, "已读语义", "https://example.com/read")

	require.NoError(t, repo.MarkReadComplete(ctx, entry.ID))
	// 标回未读 → read_completed 清零。
	require.NoError(t, repo.UpdateReadStatus(ctx, entry.ID, false))
	fetched, err := repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.False(t, fetched.Read)
	require.False(t, fetched.ReadCompleted)

	// 标已读 → 不抹掉 read_completed（先置回读完再标已读）。
	require.NoError(t, repo.MarkReadComplete(ctx, entry.ID))
	require.NoError(t, repo.UpdateReadStatus(ctx, entry.ID, true))
	fetched, err = repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.True(t, fetched.Read)
	require.True(t, fetched.ReadCompleted)

	// 批量标回未读同样清零。
	require.NoError(t, repo.UpdateManyReadStatus(ctx, []int64{entry.ID}, false))
	fetched, err = repo.GetByID(ctx, entry.ID)
	require.NoError(t, err)
	require.False(t, fetched.Read)
	require.False(t, fetched.ReadCompleted)
}

// TestEntryRepository_ListRecommendedCandidates 候选过滤：未读/未静音/未折叠/未不感兴趣 + 7 天内。
func TestEntryRepository_ListRecommendedCandidates(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})

	seed := func(url string, mutate func(*model.Entry)) model.Entry {
		e := newFeedbackEntry(t, repo, feedID, url, "https://example.com/"+url)
		mutate(&e)
		return e
	}
	clean := seed("clean", func(*model.Entry) {})
	read := seed("read", func(e *model.Entry) { e.Read = true })
	muted := seed("muted", func(e *model.Entry) { e.Muted = true })
	folded := seed("folded", func(e *model.Entry) { e.Folded = true })
	meh := seed("meh", func(e *model.Entry) { e.NotInterested = true })
	stale := seed("stale", func(*model.Entry) {})

	// 直接把标记写库（CreateOrUpdate 不接受这些反馈位）。
	for _, e := range []model.Entry{read, muted, folded, meh} {
		_, err := db.ExecContext(ctx,
			`UPDATE entries SET read = ?, muted = ?, folded = ?, not_interested = ? WHERE id = ?`,
				boolToIntForTest(e.Read), boolToIntForTest(e.Muted), boolToIntForTest(e.Folded), boolToIntForTest(e.NotInterested), e.ID)
		require.NoError(t, err)
	}

	// 超过 7 天窗：published_at 记为 10 天前，应被候选 SQL 排除。
	_, staleErr := db.ExecContext(ctx,
		`UPDATE entries SET published_at = ? WHERE id = ?`,
		time.Now().Add(-10*24*time.Hour).Format("2006-01-02 15:04:05"), stale.ID)
	require.NoError(t, staleErr)

	since := time.Now().Add(-7 * 24 * time.Hour)
	candidates, err := repo.ListRecommendedCandidates(ctx, since, 500)
	require.NoError(t, err)
	ids := make(map[int64]bool, len(candidates))
	for _, c := range candidates {
		ids[c.Entry.ID] = true
		require.NotEqual(t, read.ID, c.Entry.ID, "已读不进候选")
		require.NotEqual(t, muted.ID, c.Entry.ID, "静音不进候选")
		require.NotEqual(t, folded.ID, c.Entry.ID, "折叠不进候选")
		require.NotEqual(t, meh.ID, c.Entry.ID, "不感兴趣不进候选")
		require.NotEqual(t, stale.ID, c.Entry.ID, "超 7 天窗不进候选")
	}
	require.True(t, ids[clean.ID], "干净条目应进候选")
}

// TestEntryRepository_FeedFeedbackStats 近 30 天订阅反馈聚合。
func TestEntryRepository_FeedFeedbackStats(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()
	feedA := testutil.SeedFeed(t, db, model.Feed{Title: "A", URL: "a"})
	feedB := testutil.SeedFeed(t, db, model.Feed{Title: "B", URL: "b"})

	add := func(feedID int64, url string, starred, readCompleted, muted, folded, notInterested bool) {
		e := newFeedbackEntry(t, repo, feedID, url, "https://example.com/"+url)
		_, err := db.ExecContext(ctx,
			`UPDATE entries SET starred = ?, read_completed = ?, muted = ?, folded = ?, not_interested = ? WHERE id = ?`,
				boolToIntForTest(starred), boolToIntForTest(readCompleted), boolToIntForTest(muted), boolToIntForTest(folded), boolToIntForTest(notInterested), e.ID)
		require.NoError(t, err)
	}
	add(feedA, "s1", true, false, false, false, false)
	add(feedA, "s2", true, true, false, false, false)
	add(feedA, "m1", false, false, true, false, false)
	add(feedB, "x1", false, false, false, false, true)

	stats, err := repo.FeedFeedbackStats(ctx, time.Now().Add(-30*24*time.Hour))
	require.NoError(t, err)
	require.Equal(t, repository.FeedFeedbackStat{Starred: 2, ReadCompleted: 1, Muted: 1, Folded: 0, NotInterested: 0}, stats[feedA])
	require.Equal(t, repository.FeedFeedbackStat{Starred: 0, ReadCompleted: 0, Muted: 0, Folded: 0, NotInterested: 1}, stats[feedB])
}

// TestEntryRepository_LatestFeedbackSignalAt 最近反馈信号时间。
func TestEntryRepository_LatestFeedbackSignalAt(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	latest, err := repo.LatestFeedbackSignalAt(ctx)
	require.NoError(t, err)
	require.Nil(t, latest, "无信号时返回 nil")

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "F", URL: "u"})
	e := newFeedbackEntry(t, repo, feedID, "signal", "https://example.com/signal")
	_, err = db.ExecContext(ctx, `UPDATE entries SET starred = 1 WHERE id = ?`, e.ID)
	require.NoError(t, err)

	latest, err = repo.LatestFeedbackSignalAt(ctx)
	require.NoError(t, err)
	require.NotNil(t, latest)
}

func boolToIntForTest(v bool) int {
	if v {
		return 1
	}
	return 0
}
