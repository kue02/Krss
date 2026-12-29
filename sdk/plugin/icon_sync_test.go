package plugin_test

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
)

func TestIconName_Miniflux(t *testing.T) {
	require.True(t, plugin.IsIconName("miniflux"), "SDK 图标白名单必须包含内置的 Miniflux 品牌图标")
	require.False(t, plugin.IsIconName("not-a-brand-icon"))
}

// TestIconName_LegacyAliases 历史 manifest 里的图标别名（前端 plugin-icon.tsx 早已兼容）宿主校验也必须放行，
// 否则像 youtubecomments 0.0.1 这类 icon="youtube" 的已发布插件会在安装时被宿主以「未知图标名」拒收。
func TestIconName_LegacyAliases(t *testing.T) {
	for _, name := range []string{"youtube", "rss-icon", "article", "external"} {
		require.True(t, plugin.IsIconName(name), "历史图标别名 %q 应被宿主白名单接受", name)
	}
}

func TestSyncIconContract_JSONRoundTrip(t *testing.T) {
	req := plugin.SyncRequest{
		Op:         plugin.SyncOpPull,
		IconHashes: map[string]string{"f1": "0123456789abcdef"},
	}
	raw, err := json.Marshal(req)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"iconHashes"`)
	var gotReq plugin.SyncRequest
	require.NoError(t, json.Unmarshal(raw, &gotReq))
	require.Equal(t, "0123456789abcdef", gotReq.IconHashes["f1"])

	feed := plugin.SyncFeed{
		Key:          "f1",
		URL:          "https://example.com/feed.xml",
		IconHash:     "0123456789abcdef",
		IconMimeType: "image/x-icon",
		IconData:     "AAABAA==",
	}
	raw, err = json.Marshal(feed)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"iconHash"`)
	require.Contains(t, string(raw), `"iconMimeType"`)
	require.Contains(t, string(raw), `"iconData"`)
	var gotFeed plugin.SyncFeed
	require.NoError(t, json.Unmarshal(raw, &gotFeed))
	require.Equal(t, feed.IconHash, gotFeed.IconHash)
	require.Equal(t, feed.IconMimeType, gotFeed.IconMimeType)
	require.Equal(t, feed.IconData, gotFeed.IconData)
}
