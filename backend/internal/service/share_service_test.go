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

type shareSvcFixture struct {
	svc      service.ShareService
	shareRepo repository.ShareLinkRepository
	folderID int64
	viewID   int64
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
	feedID := testutil.SeedFeed(t, db, model.Feed{
		Title:    "Feed A",
		URL:      "https://example.com/a",
		Type:     "article",
		FolderID: &folderID,
	})
	published := time.Now().Add(-time.Hour).UTC()
	testutil.SeedEntry(t, db, model.Entry{
		FeedID:      feedID,
		Title:       strPtr("Hello entry"),
		URL:         strPtr("https://example.com/a/1"),
		Author:      strPtr("bob"),
		PublishedAt: &published,
		Content:     strPtr("<p>body</p>"),
	})

	view, err := filterRepo.Create(context.Background(), model.Filter{
		Name:      "View V",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Enabled:   true,
	})
	require.NoError(t, err)

	svc := service.NewShareService(shareRepo, entryService, filterRepo, folderRepo, feedRepo, time.Now)
	return shareSvcFixture{svc: svc, shareRepo: shareRepo, folderID: folderID, viewID: view.ID}
}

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
}

func TestShareService_CreateViewShare(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetView,
		TargetID:   fx.viewID,
	})
	require.NoError(t, err)
	require.Equal(t, "View V", summary.TargetName)
}

func TestShareService_CreateValidation(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	// 非法目标类型。
	_, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: "channel", TargetID: fx.folderID})
	require.ErrorIs(t, err, service.ErrInvalid)

	// 目标不存在。
	_, err = fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetFolder, TargetID: 999999})
	require.ErrorIs(t, err, service.ErrNotFound)

	// 过期时间必须在未来。
	past := time.Now().Add(-time.Hour)
	_, err = fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFolder, TargetID: fx.folderID, ExpiresAt: &past,
	})
	require.ErrorIs(t, err, service.ErrInvalid)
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

	// 列表里标过期。
	list, err := fx.svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.True(t, list[0].Expired)

	// 公开解析：过期 → ErrShareExpired。
	_, err = fx.svc.ResolvePublic(ctx, "token-expired")
	require.ErrorIs(t, err, service.ErrShareExpired)

	// 撤销后 token 不存在。
	require.NoError(t, fx.svc.Delete(ctx, link.ID))
	_, err = fx.shareRepo.GetByToken(ctx, "token-expired")
	require.ErrorIs(t, err, repository.ErrNotFound)

	// 重复删除 → ErrNotFound。
	require.ErrorIs(t, fx.svc.Delete(ctx, link.ID), service.ErrNotFound)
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
	require.Equal(t, "Hello entry", *folderData.Entries[0].Entry.Title)

	viewShare, err := fx.svc.Create(ctx, service.CreateShareInput{TargetType: model.ShareTargetView, TargetID: fx.viewID})
	require.NoError(t, err)
	viewData, err := fx.svc.Entries(ctx, viewShare.Token, 0)
	require.NoError(t, err)
	require.NotEmpty(t, viewData.Entries)
}

func TestShareService_WebDisabledDoesNotBlockEntries(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	summary, err := fx.svc.Create(ctx, service.CreateShareInput{
		TargetType: model.ShareTargetFolder, TargetID: fx.folderID, WebEnabled: false,
	})
	require.NoError(t, err)

	// 网页解析被关 → ErrShareWebDisabled。
	_, err = fx.svc.ResolvePublic(ctx, summary.Token)
	require.ErrorIs(t, err, service.ErrShareWebDisabled)

	// JSON / Atom 通道不受开关影响。
	data, err := fx.svc.Entries(ctx, summary.Token, 0)
	require.NoError(t, err)
	require.Len(t, data.Entries, 1)
}

func TestShareService_TargetMissing(t *testing.T) {
	ctx := context.Background()
	fx := newShareSvc(t)

	// 直接落库一条指向不存在文件夹的链接（模拟目标被删）。
	_, err := fx.shareRepo.Create(ctx, model.ShareLink{
		Token:      "token-deleted-folder",
		TargetType: model.ShareTargetFolder,
		TargetID:   424242,
	})
	require.NoError(t, err)

	list, err := fx.svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.True(t, list[0].TargetMissing)

	_, err = fx.svc.Entries(ctx, "token-deleted-folder", 0)
	require.ErrorIs(t, err, service.ErrShareTargetMissing)
}
