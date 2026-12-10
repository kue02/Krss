package repository_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

// 被 <br/> 和标签切开的连续句子，应能整句搜到（search_text 抽纯文本后不再是断续的）
func TestEntryRepository_SearchEntries_BrSplitSentence(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "Feed", URL: "https://example.com/feed-br"})
	title := "教程"
	content := "具体方法如下：<br/><br/>1，先这样，再那样"
	id := testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: &title, Content: &content, URL: &title})

	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: "具体方法如下：1", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Len(t, res.Hits, 1)
	require.Equal(t, id, res.Hits[0].Entry.ID)
}

// 只在 readable_content（阅读全文）里出现的词也要能搜到
func TestEntryRepository_SearchEntries_ReadableOnly(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "Feed", URL: "https://example.com/feed-readable"})
	title := "普通标题"
	content := "普通摘要"
	readable := "这里有一段只在阅读全文里出现的独家词"
	id := testutil.SeedEntry(t, db, model.Entry{
		FeedID: feedID, Title: &title, Content: &content, ReadableContent: &readable, URL: &title,
	})

	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: "独家词", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Equal(t, id, res.Hits[0].Entry.ID)
}

// 范围过滤：feedId / unreadOnly / starredOnly
func TestEntryRepository_SearchEntries_ScopeFilters(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedA := testutil.SeedFeed(t, db, model.Feed{Title: "A", URL: "https://example.com/feed-a"})
	feedB := testutil.SeedFeed(t, db, model.Feed{Title: "B", URL: "https://example.com/feed-b"})

	kw := "共同关键词"
	tA := "A 标题"
	tB := "B 标题"
	// feedA：已读、未星标
	idA := testutil.SeedEntry(t, db, model.Entry{FeedID: feedA, Title: &tA, Content: &kw, URL: &tA, Read: true})
	// feedB：未读、已星标
	idB := testutil.SeedEntry(t, db, model.Entry{FeedID: feedB, Title: &tB, Content: &kw, URL: &tB, Read: false, Starred: true})

	// 不设范围：两条都命中
	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: kw, Limit: 20})
	require.NoError(t, err)
	require.Equal(t, 2, res.Total)

	// feedId=feedB 只命中 B
	feedFilter := feedB
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: kw, Limit: 20, FeedID: &feedFilter})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Equal(t, idB, res.Hits[0].Entry.ID)

	// unreadOnly 只命中未读的 B
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: kw, Limit: 20, UnreadOnly: true})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Equal(t, idB, res.Hits[0].Entry.ID)

	// starredOnly 只命中已星标的 B
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: kw, Limit: 20, StarredOnly: true})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Equal(t, idB, res.Hits[0].Entry.ID)

	// 组合 feedId=A + unreadOnly：A 已读，应 0 条
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: kw, Limit: 20, FeedID: &feedA, UnreadOnly: true})
	require.NoError(t, err)
	require.Equal(t, 0, res.Total)
	_ = idA
}

// 分页：Total 反映全部命中数，Hits 长度受 limit/offset 约束
func TestEntryRepository_SearchEntries_Pagination(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "Feed", URL: "https://example.com/feed-page"})
	for i := 0; i < 5; i++ {
		title := "分页条目"
		content := "都包含 分页词"
		url := fmt.Sprintf("https://example.com/page/%d", i)
		testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: &title, Content: &content, URL: &url})
	}

	// offset 0 limit 2
	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: "分页词", Limit: 2, Offset: 0})
	require.NoError(t, err)
	require.Equal(t, 5, res.Total)
	require.Len(t, res.Hits, 2)

	// offset 4 limit 2 → 只剩 1 条
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: "分页词", Limit: 2, Offset: 4})
	require.NoError(t, err)
	require.Equal(t, 5, res.Total)
	require.Len(t, res.Hits, 1)

	// offset 越界 → 0 条，但 Total 仍 5
	res, err = repo.SearchEntries(ctx, repository.SearchParams{Keyword: "分页词", Limit: 2, Offset: 10})
	require.NoError(t, err)
	require.Equal(t, 5, res.Total)
	require.Empty(t, res.Hits)
}

// snippet 非空且包含关键词
func TestEntryRepository_SearchEntries_Snippet(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "Feed", URL: "https://example.com/feed-sn"})
	title := "标题占位"
	content := "前面铺垫很多内容，然后出现了一个独特的检索目标词，后面还有收尾内容"
	testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: &title, Content: &content, URL: &title})

	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: "检索目标词", Limit: 20})
	require.NoError(t, err)
	require.Len(t, res.Hits, 1)
	require.NotEmpty(t, res.Hits[0].Snippet)
	require.Contains(t, res.Hits[0].Snippet, "检索目标词")
}

// 静音条目仍然排除
func TestEntryRepository_SearchEntries_ExcludesMuted(t *testing.T) {
	db := testutil.NewTestDB(t)
	repo := repository.NewEntryRepository(db)
	ctx := context.Background()

	feedID := testutil.SeedFeed(t, db, model.Feed{Title: "Feed", URL: "https://example.com/feed-muted2"})
	visibleTitle := "正常检索内容"
	testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: &visibleTitle, URL: &visibleTitle})

	mutedTitle := "静音检索内容"
	testutil.SeedEntry(t, db, model.Entry{FeedID: feedID, Title: &mutedTitle, URL: &mutedTitle, Muted: true})

	res, err := repo.SearchEntries(ctx, repository.SearchParams{Keyword: "检索内容", Limit: 20})
	require.NoError(t, err)
	require.Equal(t, 1, res.Total)
	require.Contains(t, firstTitle(res.Hits), "正常")
}

func firstTitle(hits []repository.SearchHit) string {
	if len(hits) == 0 || hits[0].Entry.Title == nil {
		return ""
	}
	return *hits[0].Entry.Title
}
