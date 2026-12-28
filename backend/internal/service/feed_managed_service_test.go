package service_test

import (
	"context"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository/mock"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

// fakeManagedGateway 测试用同步源写网关：按注入的回调记录调用次数，校验 FeedService 编排顺序。
type fakeManagedGateway struct {
	policy service.SyncSourceAddPolicy

	createFn func(plugin.SyncFeedCreateRequest) (service.SyncRemoteFeed, error)
	updateFn func(model.Feed, plugin.SyncFeedUpdateRequest) (service.SyncRemoteFeed, error)
	deleteFn func(model.Feed) error

	createCalls int
	updateCalls int
	deleteCalls int
	links       []fakeManagedLink
	unlinked    []int64
}

type fakeManagedLink struct {
	PluginID  string
	RemoteKey string
	FeedID    int64
}

func (g *fakeManagedGateway) AddPolicy(context.Context) (service.SyncSourceAddPolicy, error) {
	return g.policy, nil
}

func (g *fakeManagedGateway) CreateRemoteFeed(_ context.Context, _ service.SyncSourceAddPolicy, req plugin.SyncFeedCreateRequest) (service.SyncRemoteFeed, error) {
	g.createCalls++
	return g.createFn(req)
}

func (g *fakeManagedGateway) UpdateRemoteFeed(_ context.Context, feed model.Feed, req plugin.SyncFeedUpdateRequest) (service.SyncRemoteFeed, error) {
	g.updateCalls++
	return g.updateFn(feed, req)
}

func (g *fakeManagedGateway) DeleteRemoteFeed(_ context.Context, feed model.Feed) error {
	g.deleteCalls++
	return g.deleteFn(feed)
}

func (g *fakeManagedGateway) ValidateManagedFolder(context.Context, string, *model.Folder) error {
	return nil
}

func (g *fakeManagedGateway) LinkManagedFeed(_ context.Context, pluginID, remoteKey string, feedID int64) error {
	g.links = append(g.links, fakeManagedLink{PluginID: pluginID, RemoteKey: remoteKey, FeedID: feedID})
	return nil
}

func (g *fakeManagedGateway) Capabilities(context.Context, string) (*plugin.SyncCapabilities, error) {
	return nil, nil
}

func (g *fakeManagedGateway) ManagedPluginID(context.Context, int64) (string, error) {
	return "src-a", nil
}

func (g *fakeManagedGateway) UnlinkManagedFeed(_ context.Context, feedID int64) error {
	g.unlinked = append(g.unlinked, feedID)
	return nil
}

func newManagedFeedService(ctrl *gomock.Controller, gw service.SyncSourceFeedGateway) (service.FeedService, *mock.MockFeedRepository, *mock.MockFolderRepository) {
	feeds := mock.NewMockFeedRepository(ctrl)
	folders := mock.NewMockFolderRepository(ctrl)
	svc := service.NewFeedService(feeds, folders, nil, nil, nil, nil, nil, nil)
	svc.WithSyncSourceFeedGateway(gw)
	return svc, feeds, folders
}

func TestManagedFeed_Add_CreatesLocalAfterRemote(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	gw := &fakeManagedGateway{
		policy: service.SyncSourceAddPolicy{Active: true, PluginID: "src-a", PluginName: "Source A"},
		createFn: func(_ plugin.SyncFeedCreateRequest) (service.SyncRemoteFeed, error) {
			return service.SyncRemoteFeed{
				PluginID:   "src-a",
				PluginName: "Source A",
				Feed: plugin.SyncFeed{
					Key:    "remote-1",
					URL:    "https://example.com/rss",
					Title:  "远端标题",
					Fields: map[string]string{"custom_field": "v"},
				},
			}, nil
		},
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().FindByURL(gomock.Any(), "https://example.com/rss").Return(nil, nil)
	var captured model.Feed
	feeds.EXPECT().Create(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, feed model.Feed) (model.Feed, error) {
			captured = feed
			feed.ID = 123
			return feed, nil
		},
	)

	created, err := svc.Add(context.Background(), "https://example.com/rss", nil, "覆盖标题", "article", false)
	require.NoError(t, err)
	require.Equal(t, model.FeedSourcePlugin, captured.SourceType)
	require.Equal(t, "远端标题", captured.Title)
	require.Equal(t, "https://example.com/rss", captured.URL)
	require.Equal(t, map[string]string{"custom_field": "v"}, captured.SyncFields)
	require.False(t, captured.IsR18)
	require.Equal(t, int64(123), created.ID)
	require.Equal(t, 1, gw.createCalls)
	require.Len(t, gw.links, 1)
	require.Equal(t, "remote-1", gw.links[0].RemoteKey)
	require.Equal(t, int64(123), gw.links[0].FeedID)
}

func TestManagedFeed_Add_RemoteFailureLeavesNoLocal(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	gw := &fakeManagedGateway{
		policy: service.SyncSourceAddPolicy{Active: true, PluginID: "src-a"},
		createFn: func(_ plugin.SyncFeedCreateRequest) (service.SyncRemoteFeed, error) {
			return service.SyncRemoteFeed{}, &service.SyncSourceError{Code: "upstream", Message: "上游不可用"}
		},
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().FindByURL(gomock.Any(), "https://example.com/rss").Return(nil, nil)
	// Create 不得被调用（gomock 遇到未期望调用会直接失败）。

	_, err := svc.Add(context.Background(), "https://example.com/rss", nil, "", "article", false)
	require.Error(t, err)
	require.Contains(t, err.Error(), "上游不可用")
	require.Equal(t, 1, gw.createCalls)
	require.Empty(t, gw.links)
}

func TestManagedFeed_Update_RemoteSuccessUpdatesLocal(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	existing := model.Feed{ID: 123, SourceType: model.FeedSourcePlugin, URL: "https://example.com/rss", Title: "旧标题"}
	gw := &fakeManagedGateway{
		policy: service.SyncSourceAddPolicy{Active: true, PluginID: "src-a"},
		updateFn: func(_ model.Feed, _ plugin.SyncFeedUpdateRequest) (service.SyncRemoteFeed, error) {
			return service.SyncRemoteFeed{PluginID: "src-a", Feed: plugin.SyncFeed{
				Title:  "新标题",
				URL:    "https://example.com/rss",
				Fields: map[string]string{"custom_field": "new"},
			}}, nil
		},
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().GetByID(gomock.Any(), int64(123)).Return(existing, nil).Times(1)
	feeds.EXPECT().GetByID(gomock.Any(), int64(123)).Return(model.Feed{ID: 123, Title: "新标题", SourceType: model.FeedSourcePlugin}, nil).Times(1)
	var captured model.Feed
	feeds.EXPECT().Update(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, feed model.Feed) (model.Feed, error) {
			captured = feed
			return feed, nil
		},
	)

	updated, err := svc.UpdateFeed(context.Background(), service.FeedUpdateInput{
		ID:         123,
		Title:      "新标题",
		SyncFields: map[string]string{"custom_field": "new"},
	})
	require.NoError(t, err)
	require.Equal(t, "新标题", captured.Title)
	require.Equal(t, map[string]string{"custom_field": "new"}, captured.SyncFields)
	require.Equal(t, model.FeedSourcePlugin, captured.SourceType)
	require.Equal(t, "新标题", updated.Title)
	require.Equal(t, 1, gw.updateCalls)
}

func TestManagedFeed_Update_RemoteFailureKeepsLocal(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	existing := model.Feed{ID: 123, SourceType: model.FeedSourcePlugin, URL: "https://example.com/rss", Title: "旧标题"}
	gw := &fakeManagedGateway{
		policy: service.SyncSourceAddPolicy{Active: true, PluginID: "src-a"},
		updateFn: func(_ model.Feed, _ plugin.SyncFeedUpdateRequest) (service.SyncRemoteFeed, error) {
			return service.SyncRemoteFeed{}, &service.SyncSourceError{Code: "upstream", Message: "远端不可用"}
		},
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().GetByID(gomock.Any(), int64(123)).Return(existing, nil)
	// feeds.Update 不得被调用（远端失败本地任何字段都不改）。

	_, err := svc.UpdateFeed(context.Background(), service.FeedUpdateInput{ID: 123, Title: "新标题"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "远端不可用")
	require.Equal(t, 1, gw.updateCalls)
}

func TestManagedFeed_Delete_RemoteFailureKeepsLocal(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	existing := model.Feed{ID: 123, SourceType: model.FeedSourcePlugin, URL: "https://example.com/rss"}
	gw := &fakeManagedGateway{
		policy:   service.SyncSourceAddPolicy{Active: true, PluginID: "src-a"},
		deleteFn: func(model.Feed) error { return &service.SyncSourceError{Code: "upstream", Message: "远端不可达"} },
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().GetByID(gomock.Any(), int64(123)).Return(existing, nil)
	// feeds.Delete 不得被调用（远端失败保留本地）。

	err := svc.Delete(context.Background(), 123)
	require.Error(t, err)
	require.Contains(t, err.Error(), "远端不可达")
	require.Equal(t, 1, gw.deleteCalls)
}

func TestManagedFeed_Delete_RemoteSuccessCleansLocalAndLink(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	existing := model.Feed{ID: 123, SourceType: model.FeedSourcePlugin, URL: "https://example.com/rss"}
	gw := &fakeManagedGateway{
		policy:   service.SyncSourceAddPolicy{Active: true, PluginID: "src-a"},
		deleteFn: func(model.Feed) error { return nil },
	}
	svc, feeds, _ := newManagedFeedService(ctrl, gw)

	feeds.EXPECT().GetByID(gomock.Any(), int64(123)).Return(existing, nil)
	feeds.EXPECT().Delete(gomock.Any(), int64(123)).Return(nil)

	err := svc.Delete(context.Background(), 123)
	require.NoError(t, err)
	require.Equal(t, 1, gw.deleteCalls)
	require.Equal(t, []int64{123}, gw.unlinked)
}
