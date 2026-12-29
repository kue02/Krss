package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/service"
	"krss/backend/pkg/network"
	"net/http"
)

type fakeFeedBadgePlugin struct {
	fakeFeedIconPlugin
	badges []plugin.FeedBadgeSpec
	ids    []string
}

func (p fakeFeedBadgePlugin) Meta() plugin.Meta {
	return plugin.Meta{ID: p.id, Name: p.id, Builtin: true, Badges: p.badges}
}

func (p fakeFeedBadgePlugin) FeedBadges(_ context.Context, _ model.FeedBadgeContext) ([]string, error) {
	return p.ids, nil
}

// 通用 FeedBadgeProvider：按订阅返回 manifest 声明过的徽标 id，宿主规范成 "<pluginId>:<badgeId>" 并持久化；
// 未声明的 id 被丢弃，且只在结果变化时写库。
func TestIconService_RefreshProviderIcons_GenericFeedBadges(t *testing.T) {
	reg := plugin.NewRegistry()
	require.NoError(t, reg.Register(fakeFeedBadgePlugin{
		fakeFeedIconPlugin: fakeFeedIconPlugin{id: "gh", url: "https://example.com/a.png"},
		badges: []plugin.FeedBadgeSpec{
			{ID: "repo", Label: "仓库", Description: "GitHub 仓库徽标"},
			{ID: "star", Label: "星标", Description: "GitHub 星标徽标"},
		},
		ids: []string{"repo", "undeclared", "repo"},
	}))

	remoteIcon := "remote-0123456789abcdef.png"
	var updates [][]string
	repo := &feedRepoStub{
		listFn: func(context.Context, *int64) ([]model.Feed, error) {
			return []model.Feed{{ID: 5, Title: "GitHub", IconPath: &remoteIcon, PluginBadges: []string{"old:badge"}}}, nil
		},
		updatePluginBadgesFn: func(_ context.Context, _ int64, keys []string) error {
			updates = append(updates, append([]string(nil), keys...))
			return nil
		},
	}
	svc := service.NewIconService(t.TempDir(), repo, network.NewClientFactoryForTest(&http.Client{}), nil,
		service.WithPluginRegistry(reg))

	require.NoError(t, svc.RefreshProviderIcons(context.Background()))
	require.Equal(t, [][]string{{"gh:repo"}}, updates)
}

// 没有任何声明 badges 的插件时，旧的残留徽标键会被清空。
func TestIconService_RefreshProviderIcons_ClearsStaleBadges(t *testing.T) {
	var updates [][]string
	remoteIcon := "remote-0123456789abcdef.png"
	repo := &feedRepoStub{
		listFn: func(context.Context, *int64) ([]model.Feed, error) {
			return []model.Feed{{ID: 6, IconPath: &remoteIcon, PluginBadges: []string{"gone:badge"}}}, nil
		},
		updatePluginBadgesFn: func(_ context.Context, _ int64, keys []string) error {
			updates = append(updates, append([]string(nil), keys...))
			return nil
		},
	}
	reg := plugin.NewRegistry()
	svc := service.NewIconService(t.TempDir(), repo, network.NewClientFactoryForTest(&http.Client{}), nil,
		service.WithPluginRegistry(reg))

	require.NoError(t, svc.RefreshProviderIcons(context.Background()))
	require.Len(t, updates, 1)
	require.Empty(t, updates[0])
}
