package service_test

import (
	"context"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/service"
)

func feedGateway(t *testing.T, env *syncTestEnv) service.SyncSourceFeedGateway {
	t.Helper()
	gw, ok := env.svc.(service.SyncSourceFeedGateway)
	require.True(t, ok, "sync source service must implement SyncSourceFeedGateway")
	return gw
}

func TestAddPolicy_DisabledByDefault(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	policy, err := gw.AddPolicy(context.Background())
	require.NoError(t, err)
	require.False(t, policy.Active)
	require.Empty(t, policy.PluginID)
}

func TestAddPolicy_OneEnabled(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	env.plugin.setCatalog([]plugin.CatalogItem{
		{
			Meta: plugin.Meta{ID: syncTestPluginID, Name: "Test Source", Sync: &plugin.SyncCapabilities{
				FeedOperations: []string{"create", "update", "delete"},
				FeedFields: []plugin.SyncFeedField{
					{ID: "custom_field", Label: "附加字段", Type: "text"},
				},
				NewFeed: &plugin.SyncNewFeedPolicy{EnabledSettingKey: "sync_enabled"},
			}},
			Enabled: true,
		},
	}, map[string]map[string]string{
		syncTestPluginID: {"sync_enabled": "true"},
	})

	policy, err := gw.AddPolicy(context.Background())
	require.NoError(t, err)
	require.True(t, policy.Active)
	require.Equal(t, syncTestPluginID, policy.PluginID)
	require.Equal(t, "Test Source", policy.PluginName)
	require.True(t, policy.AllowNested)
	require.Equal(t, []string{"create", "update", "delete"}, policy.FeedOperations)
	require.Len(t, policy.FeedFields, 1)
	require.Empty(t, policy.UnavailableReason)
}

func TestAddPolicy_MultipleEnabled_Conflict(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	env.plugin.setCatalog([]plugin.CatalogItem{
		{Meta: plugin.Meta{ID: "src-a", Sync: &plugin.SyncCapabilities{NewFeed: &plugin.SyncNewFeedPolicy{EnabledSettingKey: "on"}}}, Enabled: true},
		{Meta: plugin.Meta{ID: "src-b", Sync: &plugin.SyncCapabilities{NewFeed: &plugin.SyncNewFeedPolicy{EnabledSettingKey: "on"}}}, Enabled: true},
	}, map[string]map[string]string{
		"src-a": {"on": "true"},
		"src-b": {"on": "true"},
	})

	_, err := gw.AddPolicy(context.Background())
	require.Error(t, err)
	var syncErr *service.SyncSourceError
	require.ErrorAs(t, err, &syncErr)
	require.Equal(t, plugin.SyncErrorCodeConflict, syncErr.Code)
}

func TestCreateRemoteFeed_Success(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	env.plugin.setHandler(func(_ context.Context, req plugin.SyncRequest) (plugin.SyncResponse, error) {
		require.Equal(t, plugin.SyncOpFeedCreate, req.Op)
		require.NotNil(t, req.FeedCreate)
		return plugin.SyncResponse{FeedCreate: &plugin.SyncFeedCreateResult{Feed: &plugin.SyncFeed{
			Key:    "remote-1",
			URL:    "https://example.com/feed.xml",
			Title:  "Remote Title",
			Fields: map[string]string{"custom_field": "值"},
		}}}, nil
	})

	policy := service.SyncSourceAddPolicy{Active: true, PluginID: syncTestPluginID, PluginName: "Test Source"}
	remote, err := gw.CreateRemoteFeed(context.Background(), policy, plugin.SyncFeedCreateRequest{URL: "https://example.com/feed.xml"})
	require.NoError(t, err)
	require.Equal(t, "remote-1", remote.Feed.Key)
	require.Equal(t, "https://example.com/feed.xml", remote.Feed.URL)
	require.Equal(t, "值", remote.Feed.Fields["custom_field"])
}

func TestCreateRemoteFeed_UpstreamError(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	env.plugin.setHandler(func(_ context.Context, req plugin.SyncRequest) (plugin.SyncResponse, error) {
		return plugin.SyncResponse{Error: &plugin.SyncError{Code: plugin.SyncErrorCodeInvalid, Message: "上游拒绝了这条订阅"}}, nil
	})

	policy := service.SyncSourceAddPolicy{Active: true, PluginID: syncTestPluginID}
	_, err := gw.CreateRemoteFeed(context.Background(), policy, plugin.SyncFeedCreateRequest{URL: "https://example.com/feed.xml"})
	require.Error(t, err)
	var syncErr *service.SyncSourceError
	require.ErrorAs(t, err, &syncErr)
	require.Equal(t, plugin.SyncErrorCodeInvalid, syncErr.Code)
	require.Equal(t, "上游拒绝了这条订阅", syncErr.Message)
}

func TestUpdateRemoteFeed_NoMapping_NotFound(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	feed := model.Feed{ID: 999, SourceType: model.FeedSourcePlugin}
	_, err := gw.UpdateRemoteFeed(context.Background(), feed, plugin.SyncFeedUpdateRequest{})
	require.Error(t, err)
	var syncErr *service.SyncSourceError
	require.ErrorAs(t, err, &syncErr)
	require.Equal(t, plugin.SyncErrorCodeNotFound, syncErr.Code)
}

func TestUpdateRemoteFeed_Success(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	feedID := env.seedManagedFeed(t)
	require.NoError(t, env.syncRepo.UpsertFeedLink(context.Background(), syncTestPluginID, "remote-1", feedID, "2026-12-28T00:00:00Z"))

	env.plugin.setHandler(func(_ context.Context, req plugin.SyncRequest) (plugin.SyncResponse, error) {
		require.Equal(t, plugin.SyncOpFeedUpdate, req.Op)
		require.Equal(t, "remote-1", req.FeedUpdate.FeedKey)
		return plugin.SyncResponse{FeedUpdate: &plugin.SyncFeedUpdateResult{Feed: &plugin.SyncFeed{
			Key:   "remote-1",
			URL:   "https://example.com/updated.xml",
			Title: "Updated",
		}}}, nil
	})

	feed := model.Feed{ID: feedID, SourceType: model.FeedSourcePlugin}
	remote, err := gw.UpdateRemoteFeed(context.Background(), feed, plugin.SyncFeedUpdateRequest{Title: strPtr("Updated")})
	require.NoError(t, err)
	require.Equal(t, "https://example.com/updated.xml", remote.Feed.URL)
}

func TestDeleteRemoteFeed_AlreadyGone_Success(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	feedID := env.seedManagedFeed(t)
	require.NoError(t, env.syncRepo.UpsertFeedLink(context.Background(), syncTestPluginID, "remote-1", feedID, "2026-12-28T00:00:00Z"))

	env.plugin.setHandler(func(_ context.Context, req plugin.SyncRequest) (plugin.SyncResponse, error) {
		require.Equal(t, plugin.SyncOpFeedDelete, req.Op)
		return plugin.SyncResponse{FeedDelete: &plugin.SyncFeedDeleteResult{AlreadyGone: true}}, nil
	})

	feed := model.Feed{ID: feedID, SourceType: model.FeedSourcePlugin}
	require.NoError(t, gw.DeleteRemoteFeed(context.Background(), feed))
}

func TestDeleteRemoteFeed_NoMapping_CleanLocal(t *testing.T) {
	env := newSyncTestEnv(t, nil)
	gw := feedGateway(t, env)

	feed := model.Feed{ID: 4242, SourceType: model.FeedSourcePlugin}
	require.NoError(t, gw.DeleteRemoteFeed(context.Background(), feed))
}
