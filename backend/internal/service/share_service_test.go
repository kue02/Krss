package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// stubRecommend 测试用推荐服务替身：固定返回注入的条目，记录最后一次查询参数。
type stubRecommend struct {
	entries []model.Entry
	lastQ   service.RecommendQuery
	lastN   int
}

func (s *stubRecommend) ListRecommended(_ context.Context, limit, offset int, query service.RecommendQuery) (*service.RecommendResult, error) {
	s.lastQ = query
	s.lastN = limit
	return &service.RecommendResult{Entries: s.entries, Total: len(s.entries)}, nil
}

func (s *stubRecommend) CountRecommended(_ context.Context, _ service.RecommendQuery) (*service.RecommendCountResult, error) {
	return &service.RecommendCountResult{Total: 0}, nil
}

func (s *stubRecommend) ListRecommendedFolded(_ context.Context, _, _ int) (*service.RecommendFoldedResult, error) {
	return &service.RecommendFoldedResult{}, nil
}

func (s *stubRecommend) CountRecommendedFolded(_ context.Context) (int, error) {
	return 0, nil
}

type shareSvcFixture struct {
	svc       service.ShareService
	shareRepo repository.ShareLinkRepository
	folderID  int64
	feedA     int64
	feedB     int64
	feedC     int64
	viewID    int64
	ruleID    int64
	recommend *stubRecommend
}

func newShareSvc(t *testing.T) shareSvcFixture {
	t.Helper()
	db := testutil.NewTestDB(t)

	folderRepo := repository.NewFolderRepository(db)
	feedRepo := repository.NewFeedRepository(db)
	filterRepo := repository.NewFilterRepository(db)
	entryRepo := repository.NewEntryRepository(db)
	shareRepo := repository.NewShareLinkRepository(db)

	entryService := service.NewEntryService(entryRepo, feedRepo, folderRepo, filterRepo)

	folderID := testutil.SeedFolder(t, db, "Folder A", nil, "article")
	feedA := testutil.SeedFeed(t, db, model.Feed{
		Title: "Feed A", URL: "https://example.com/a", Type: "article", FolderID: &folderID,
	})
	feedB := testutil.SeedFeed(t, db, model.Feed{
		Title: "Feed B", URL: "https://example.com/b", Type: "article",
	})
	feedC := testutil.SeedFeed(t, db, model.Feed{
		Title: "Feed C", URL: "https://example.com/c", Type: "article",
	})

	now := time.Now()
	testutil.SeedEntry(t, db, model.Entry{
		FeedID: feedA, Title: strPtr("A1"), URL: strPtr("https://example.com/a/1"),
		Author: strPtr("bob"), PublishedAt: ptrTime(now.Add(-2 * time.Hour)),
		Content: strPtr("<p>body</p>"),
	})
	testutil.SeedEntry(t, db, model.Entry{
		FeedID: feedB, Title: strPtr("B1"), URL: strPtr("https://example.com/b/1"),
		PublishedAt: ptrTime(now.Add(-time.Hour)),
	})
	testutil.SeedEntry(t, db, model.Entry{
		FeedID: feedB, Title: strPtr("B2"), URL: strPtr("https://example.com/b/2"),
		PublishedAt: ptrTime(now.Add(-30 * time.Minute)),
	})
	testutil.SeedEntry(t, db, model.Entry{
		FeedID: feedC, Title: strPtr("C1"), URL: strPtr("https://example.com/c/1"),
		PublishedAt: ptrTime(now.Add(-45 * time.Minute)),
	})

	view, err := filterRepo.Create(context.Background(), model.Filter{
		Name: "View V", Kind: model.FilterKindView, ScopeType: model.FilterScopeAll, Enabled: true,
	})
	require.NoError(t, err)
	rule, err := filterRepo.Create(context.Background(), model.Filter{
		Name: "Rule R", Kind: model.FilterKindRule, ScopeType: model.FilterScopeAll, Enabled: true,
	})
	require.NoError(t, err)

	recommend := &stubRecommend{}
	svc := service.NewShareService(shareRepo, entryService, filterRepo, folderRepo, feedRepo, recommend, time.Now)

	return shareSvcFixture{
		svc: svc, shareRepo: shareRepo, folderID: folderID,
		feedA: feedA, feedB: feedB, feedC: feedC,
		viewID: view.ID, ruleID: rule.ID, recommend: recommend,
	}
}

func ptrTime(t time.Time) *time.Time { return &t }

func TestShareService_CreateFolderShare(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFolder,
		TargetID:   fx.folderID,
		WebEnabled: true,
	})
	require.NoError(t, err)
	require.Equal(t, "Folder A", summary.TargetName)
	require.False(t, summary.TargetMissing)
	require.False(t, summary.Expired)
	require.True(t, summary.WebEnabled)
	require.Len(t, summary.Token, 32)
	require.Empty(t, summary.TargetKey)
	require.Empty(t, summary.FeedIDs)
}

func TestShareService_CreateSmartFolderShare(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetSmartFolder,
		TargetID:   fx.viewID,
	})
	require.NoError(t, err)
	require.Equal(t, "View V", summary.TargetName)
	require.False(t, summary.TargetMissing)

	// 规则类 filter 不能作为智能文件夹目标。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetSmartFolder, TargetID: fx.ruleID,
	})
	require.ErrorIs(t, err, service.ErrNotFound)
}

func TestShareService_CreateViewShare(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetView,
		TargetKey:  model.ShareViewKeyArticle,
	})
	require.NoError(t, err)
	require.Equal(t, "文章", summary.TargetName)
	require.Equal(t, model.ShareViewKeyArticle, summary.TargetKey)
	require.Equal(t, int64(0), summary.TargetID)
}

func TestShareService_CreateFeedsShare(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFeeds,
		FeedIDs:    []int64{fx.feedB, fx.feedA},
	})
	require.NoError(t, err)
	require.False(t, summary.TargetMissing)
	// 现存订阅 ≤3 个：标题用「、」拼接（顺序按传入去重后的顺序，标题各自存在）。
	require.Contains(t, summary.TargetName, "Feed A")
	require.Contains(t, summary.TargetName, "Feed B")
	require.Len(t, summary.FeedIDs, 2)
}

func TestShareService_CreateValidation(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	// 非法目标类型。
	_, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: "channel", TargetID: fx.folderID})
	require.ErrorIs(t, err, service.ErrInvalid)

	// view key 不在白名单。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetView, TargetKey: "favorites"})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetView})
	require.ErrorIs(t, err, service.ErrInvalid)

	// folder 缺 id / 目标不存在。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFolder})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFolder, TargetID: 999999})
	require.ErrorIs(t, err, service.ErrNotFound)

	// smart_folder 缺 id / 目标不存在。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetSmartFolder})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetSmartFolder, TargetID: 999999})
	require.ErrorIs(t, err, service.ErrNotFound)

	// feeds：空列表 / 非正 id / 重复 id / 超 100。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFeeds})
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFeeds, FeedIDs: []int64{0, fx.feedA}})
	require.ErrorIs(t, err, service.ErrInvalid)
	dup := []int64{fx.feedA, fx.feedA, fx.feedB}
	summary, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFeeds, FeedIDs: dup})
	require.NoError(t, err)
	require.Equal(t, []int64{fx.feedA, fx.feedB}, summary.FeedIDs)

	tooMany := make([]int64, 0, 101)
	for i := 1; i <= 101; i++ {
		tooMany = append(tooMany, int64(i))
	}
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFeeds, FeedIDs: tooMany})
	require.ErrorIs(t, err, service.ErrInvalid)

	// feeds 含不存在的订阅 → ErrNotFound 带 id。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFeeds, FeedIDs: []int64{fx.feedA, 999999}})
	require.ErrorIs(t, err, service.ErrNotFound)
	require.Contains(t, err.Error(), "999999")

	// 过期时间必须在未来。
	past := time.Now().Add(-time.Hour)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFolder, TargetID: fx.folderID, ExpiresAt: &past,
	})
	require.ErrorIs(t, err, service.ErrInvalid)
}

func TestShareService_EntriesByFolderAndView(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	folderShare, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFolder, TargetID: fx.folderID})
	require.NoError(t, err)
	folderData, err := fx.svc.Entries(ctx, folderShare.Token, 0)
	require.NoError(t, err)
	require.Len(t, folderData.Entries, 1)
	require.Equal(t, "Feed A", folderData.Entries[0].FeedTitle)
	require.Equal(t, "A1", *folderData.Entries[0].Entry.Title)

	viewShare, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetView, TargetKey: model.ShareViewKeyArticle})
	require.NoError(t, err)
	viewData, err := fx.svc.Entries(ctx, viewShare.Token, 0)
	require.NoError(t, err)
	require.NotEmpty(t, viewData.Entries)
}

func TestShareService_RecommendedEntries(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	// 替身返回一条来自 Feed A 的条目。
	fx.recommend.entries = []model.Entry{{
		ID:          1,
		FeedID:      fx.feedA,
		Title:       strPtr("Rec 1"),
		URL:         strPtr("https://example.com/rec/1"),
		PublishedAt: ptrTime(time.Now()),
	}}

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetView, TargetKey: model.ShareViewKeyRecommended,
	})
	require.NoError(t, err)
	require.Equal(t, "推荐", summary.TargetName)

	data, err := fx.svc.Entries(ctx, summary.Token, 0)
	require.NoError(t, err)
	require.Len(t, data.Entries, 1)
	require.Equal(t, "Rec 1", *data.Entries[0].Entry.Title)
	require.Equal(t, "Feed A", data.Entries[0].FeedTitle)
	require.Equal(t, service.ShareDefaultLimit, fx.recommend.lastN)
	require.Equal(t, service.RecommendQuery{}, fx.recommend.lastQ)
}

// TestShareService_RecommendedNilUnavailable 推荐服务未装配时，recommended 目标返回
// ErrShareRecommendUnavailable，不再兜底空列表。
func TestShareService_RecommendedNilUnavailable(t *testing.T) {
	ctx := context.Background()
	db := testutil.NewTestDB(t)
	folderRepo := repository.NewFolderRepository(db)
	feedRepo := repository.NewFeedRepository(db)
	filterRepo := repository.NewFilterRepository(db)
	entryRepo := repository.NewEntryRepository(db)
	shareRepo := repository.NewShareLinkRepository(db)
	entryService := service.NewEntryService(entryRepo, feedRepo, folderRepo, filterRepo)
	svc := service.NewShareService(shareRepo, entryService, filterRepo, folderRepo, feedRepo, nil, nil)

	summary, err := svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetView, TargetKey: model.ShareViewKeyRecommended,
	})
	require.NoError(t, err)
	_, err = svc.Entries(ctx, summary.Token, 0)
	require.ErrorIs(t, err, service.ErrShareRecommendUnavailable)
}

// TestShareService_FeedsMergeOrderAndTruncate 多订阅合并：publishedAt 倒序、同刻 id 倒序、截断 limit。
func TestShareService_FeedsMergeOrderAndTruncate(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFeeds,
		FeedIDs:    []int64{fx.feedA, fx.feedB, fx.feedC},
	})
	require.NoError(t, err)

	data, err := fx.svc.Entries(ctx, summary.Token, 2)
	require.NoError(t, err)
	require.Len(t, data.Entries, 2)
	// 最新两条：B2（30m）、C1（45m）。
	require.Equal(t, "B2", *data.Entries[0].Entry.Title)
	require.Equal(t, "C1", *data.Entries[1].Entry.Title)

	// 不传 limit 时取默认上限内全部 4 条。
	data, err = fx.svc.Entries(ctx, summary.Token, 0)
	require.NoError(t, err)
	require.Len(t, data.Entries, 4)
	require.Equal(t, "B2", *data.Entries[0].Entry.Title)
	require.Equal(t, "A1", *data.Entries[3].Entry.Title)
}

// TestShareService_FeedsPartialAndMissing 部分订阅被删按现存取名；全部被删标 TargetMissing。
func TestShareService_FeedsPartialAndMissing(t *testing.T) {
	ctx := context.Background()
	db := testutil.NewTestDB(t)
	folderRepo := repository.NewFolderRepository(db)
	feedRepo := repository.NewFeedRepository(db)
	filterRepo := repository.NewFilterRepository(db)
	entryRepo := repository.NewEntryRepository(db)
	shareRepo := repository.NewShareLinkRepository(db)
	entryService := service.NewEntryService(entryRepo, feedRepo, folderRepo, filterRepo)
	svc := service.NewShareService(shareRepo, entryService, filterRepo, folderRepo, feedRepo, nil, nil)

	feed1 := testutil.SeedFeed(t, db, model.Feed{Title: "One", URL: "https://example.com/1", Type: "article"})
	feed2 := testutil.SeedFeed(t, db, model.Feed{Title: "Two", URL: "https://example.com/2", Type: "article"})
	feed3 := testutil.SeedFeed(t, db, model.Feed{Title: "Three", URL: "https://example.com/3", Type: "article"})
	feed4 := testutil.SeedFeed(t, db, model.Feed{Title: "Four", URL: "https://example.com/4", Type: "article"})

	// 4 个订阅：名称用前 2 个 + 等 N 个订阅。
	four, err := svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFeeds, FeedIDs: []int64{feed1, feed2, feed3, feed4},
	})
	require.NoError(t, err)
	require.Equal(t, "One、Two 等 4 个订阅", four.TargetName)

	// 名称顺序跟随传入顺序，而不是数据库 id 顺序。
	reordered, err := svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFeeds, FeedIDs: []int64{feed4, feed2, feed1, feed3},
	})
	require.NoError(t, err)
	require.Equal(t, "Four、Two 等 4 个订阅", reordered.TargetName)

	// 部分订阅被删：公开取条目跳过缺失订阅，仅返回现存订阅的条目。
	testutil.SeedEntry(t, db, model.Entry{
		FeedID: feed1, Title: strPtr("Feed1 entry"), URL: strPtr("https://example.com/1/e1"),
		PublishedAt: ptrTime(time.Now().Add(-time.Hour)),
	})
	_, err = shareRepo.Create(ctx, model.ShareLink{
		Token: "token-feeds-partial", TargetType: model.ShareTargetFeeds, FeedIDs: []int64{feed1, 999999},
	})
	require.NoError(t, err)
	partial, err := svc.Entries(ctx, "token-feeds-partial", 0)
	require.NoError(t, err)
	require.False(t, partial.Summary.TargetMissing)
	require.Equal(t, "One", partial.Summary.TargetName)
	require.Len(t, partial.Entries, 1)
	require.Equal(t, "Feed1 entry", *partial.Entries[0].Entry.Title)

	// 直接落库一条指向已删订阅的链接。
	_, err = shareRepo.Create(ctx, model.ShareLink{
		Token: "token-feeds-missing", TargetType: model.ShareTargetFeeds, FeedIDs: []int64{999999},
	})
	require.NoError(t, err)
	list, err := svc.List(ctx)
	require.NoError(t, err)
	var missing service.ShareLinkSummary
	for _, item := range list {
		if item.Token == "token-feeds-missing" {
			missing = item
		}
	}
	require.True(t, missing.TargetMissing)
	_, err = svc.Entries(ctx, "token-feeds-missing", 0)
	require.ErrorIs(t, err, service.ErrShareTargetMissing)
}

func TestShareService_ExpiredAndResolve(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	past := time.Now().Add(-time.Minute)
	link, err := fx.shareRepo.Create(ctx, model.ShareLink{
		Token:      "token-expired",
		TargetType: model.ShareTargetFolder,
		TargetID:   fx.folderID,
		ExpiresAt:  &past,
	})
	require.NoError(t, err)

	list, err := fx.svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.True(t, list[0].Expired)

	_, err = fx.svc.ResolvePublic(ctx, "token-expired")
	require.ErrorIs(t, err, service.ErrShareExpired)

	require.NoError(t, fx.svc.Delete(ctx, link.ID))
	_, err = fx.shareRepo.GetByToken(ctx, "token-expired")
	require.ErrorIs(t, err, repository.ErrNotFound)

	require.ErrorIs(t, fx.svc.Delete(ctx, link.ID), service.ErrNotFound)
}

func TestShareService_WebDisabledDoesNotBlockEntries(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFolder, TargetID: fx.folderID, WebEnabled: false,
	})
	require.NoError(t, err)

	_, err = fx.svc.ResolvePublic(ctx, summary.Token)
	require.ErrorIs(t, err, service.ErrShareWebDisabled)

	data, err := fx.svc.Entries(ctx, summary.Token, 0)
	require.NoError(t, err)
	require.Len(t, data.Entries, 1)
}

func TestShareService_TargetMissing(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	_, err := fx.shareRepo.Create(ctx, model.ShareLink{
		Token: "token-deleted-folder", TargetType: model.ShareTargetFolder, TargetID: 424242,
	})
	require.NoError(t, err)

	list, err := fx.svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.True(t, list[0].TargetMissing)

	_, err = fx.svc.Entries(ctx, "token-deleted-folder", 0)
	require.ErrorIs(t, err, service.ErrShareTargetMissing)
}
