package service

import (
	"context"
	"testing"

	"github.com/kue02/krss/sdk/plugin"
	"github.com/stretchr/testify/require"
)

type stubSearchExtBridge struct {
	query string
	hits  []plugin.SearchHit
	err   error
}

func (b *stubSearchExtBridge) FavoriteSources(context.Context) []plugin.FavoriteSourceEntry {
	return nil
}
func (b *stubSearchExtBridge) FavoritePull(context.Context, string, string) (plugin.FavoriteList, error) {
	return plugin.FavoriteList{}, nil
}
func (b *stubSearchExtBridge) FavoriteRemove(context.Context, string, plugin.FavoriteRef) error {
	return nil
}
func (b *stubSearchExtBridge) MCPTools(context.Context) []plugin.MCPToolEntry { return nil }
func (b *stubSearchExtBridge) MCPCall(context.Context, string, map[string]any) (plugin.MCPToolResult, error) {
	return plugin.MCPToolResult{}, nil
}
func (b *stubSearchExtBridge) SearchProviders(context.Context) []plugin.SearchProviderEntry {
	return nil
}
func (b *stubSearchExtBridge) SearchQuery(_ context.Context, query string) ([]plugin.SearchHit, error) {
	b.query = query
	return b.hits, b.err
}

func TestEntryService_SearchProviderHits(t *testing.T) {
	prev := pluginExtBridge()
	SetPluginExtensionBridge(nil)
	t.Cleanup(func() { SetPluginExtensionBridge(prev) })

	svc := &entryService{}
	require.Nil(t, svc.SearchProviderHits(context.Background(), "猫"))

	bridge := &stubSearchExtBridge{hits: []plugin.SearchHit{{ID: "1", Title: "插件补充", URL: "https://plugin.example/1"}}}
	SetPluginExtensionBridge(bridge)
	require.Nil(t, svc.SearchProviderHits(context.Background(), "   "), "空关键词不触发插件搜索")
	require.Empty(t, bridge.query)

	hits := svc.SearchProviderHits(context.Background(), "猫")
	require.Equal(t, "猫", bridge.query)
	require.Len(t, hits, 1)
	require.Equal(t, "插件补充", hits[0].Title)
}
