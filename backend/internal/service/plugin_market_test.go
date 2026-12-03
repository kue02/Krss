package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/pkg/network"
)

const sampleRegistry = `{
  "version": 1,
  "generatedAt": "2026-12-02",
  "plugins": [
    {"id":"bark","name":"Bark 推送","description":"推送到手机","version":"1.1.0",
     "platforms":{"darwin-arm64":{"url":"https://example.com/bark.zip","sha256":"abc","size":12}}},
    {"id":"rsshub","name":"RSSHub","description":"实例适配","version":"1.0.0","platforms":{}}
  ]
}`

func TestFetchPluginMarket(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(sampleRegistry))
	}))
	defer ts.Close()
	items, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.Equal(t, "bark", items[0].ID)
	require.Equal(t, "1.1.0", items[0].Version)
	require.Equal(t, "https://example.com/bark.zip", items[0].Platforms["darwin-arm64"].URL)
}

// registry.json 地址固定，代理/CDN 会缓存旧副本 → 索引里的 sha256 与真实包对不上。
// 必须每次回源，所以请求头要带 no-cache。
func TestFetchPluginMarket_RequestsNoCache(t *testing.T) {
	var gotCache, gotPragma string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCache = r.Header.Get("Cache-Control")
		gotPragma = r.Header.Get("Pragma")
		_, _ = w.Write([]byte(sampleRegistry))
	}))
	defer ts.Close()
	_, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	require.Equal(t, "no-cache", gotCache)
	require.Equal(t, "no-cache", gotPragma)
}

func TestFetchPluginMarket_Non200(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer ts.Close()
	_, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.ErrorIs(t, err, ErrPluginMarketUnavailable)
}

func TestDownloadAndVerify_OK(t *testing.T) {
	payload := []byte("PK\x03\x04fake-zip")
	sum := sha256.Sum256(payload)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer ts.Close()
	got, err := downloadAndVerify(context.Background(), ts.Client(), MarketPlatform{URL: ts.URL, SHA256: hex.EncodeToString(sum[:])}, true)
	require.NoError(t, err)
	require.Equal(t, payload, got)
}

// 官方包（requireChecksum=true）缺 sha256 必须拒绝：否则索引被替换 = 远程执行任意二进制。
func TestDownloadAndVerify_RequireChecksumMissing(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("PK\\x03\\x04fake-zip"))
	}))
	defer ts.Close()
	_, err := downloadAndVerify(context.Background(), ts.Client(), MarketPlatform{URL: ts.URL}, true)
	require.ErrorIs(t, err, ErrPluginMarketChecksum)
}

// 非官方源（requireChecksum=false）没有 sha256 时按旧行为放行。
func TestDownloadAndVerify_OptionalChecksum(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("PK\\x03\\x04fake-zip"))
	}))
	defer ts.Close()
	got, err := downloadAndVerify(context.Background(), ts.Client(), MarketPlatform{URL: ts.URL}, false)
	require.NoError(t, err)
	require.Equal(t, []byte("PK\\x03\\x04fake-zip"), got)
}

func TestDownloadAndVerify_ChecksumMismatch(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("data"))
	}))
	defer ts.Close()
	_, err := downloadAndVerify(context.Background(), ts.Client(), MarketPlatform{URL: ts.URL, SHA256: "deadbeef"}, true)
	require.ErrorIs(t, err, ErrPluginMarketChecksum)
}

func TestDownloadAndVerify_NoURL(t *testing.T) {
	_, err := downloadAndVerify(context.Background(), http.DefaultClient, MarketPlatform{}, true)
	require.ErrorIs(t, err, ErrPluginMarketNoPlatform)
}

func TestMarketState(t *testing.T) {
	items := []MarketItem{{ID: "bark", Version: "1.1.0"}, {ID: "rsshub", Version: "1.0.0"}}
	installed := []plugin.CatalogItem{
		{Meta: plugin.Meta{ID: "bark", Version: "1.0.0"}},   // 旧版本 → 可更新
		{Meta: plugin.Meta{ID: "rsshub", Version: "1.0.0"}}, // 同版本 → 无更新
	}
	out := marketState(items, installed)
	require.True(t, out[0].Installed)
	require.Equal(t, "1.0.0", out[0].InstalledVersion)
	require.True(t, out[0].UpdateAvailable)
	require.True(t, out[1].Installed)
	require.False(t, out[1].UpdateAvailable)
}

func TestFetchPluginMarket_DefaultTierOfficial(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(sampleRegistry))
	}))
	defer ts.Close()
	items, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	require.Equal(t, "official", items[0].Tier)
}

func TestFetchCommunityPlugins(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "application/vnd.github+json", r.Header.Get("Accept"))
		_, _ = w.Write([]byte(`{"items":[
			{"full_name":"alice/krss-plugin-foo","name":"krss-plugin-foo","description":"社区插件","html_url":"https://github.com/alice/krss-plugin-foo","stargazers_count":3},
			{"full_name":"","name":"bad"}
		]}`))
	}))
	defer ts.Close()
	items, err := FetchCommunityPlugins(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "alice/krss-plugin-foo", items[0].ID)
	require.Equal(t, "community", items[0].Tier)
	require.Empty(t, items[0].Platforms)
}

func TestFetchCommunityPlugins_Non200(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer ts.Close()
	_, err := FetchCommunityPlugins(context.Background(), ts.Client(), ts.URL)
	require.ErrorIs(t, err, ErrPluginMarketUnavailable)
}

func TestPluginService_MarketHTTPClient_PrefersFactoryAndExplicit(t *testing.T) {
	// 显式注入的客户端优先级最高（测试 / 私有源）。
	explicit := &http.Client{}
	svc := &pluginService{marketClient: explicit, netClientFactory: network.NewClientFactoryForTest(&http.Client{})}
	require.Same(t, explicit, svc.marketHTTPClient(context.Background(), time.Second))

	// 没显式注入时走统一出网工厂：工厂拿到什么就用什么（= 跟随用户代理设置）。
	injected := &http.Client{}
	svc = &pluginService{netClientFactory: network.NewClientFactoryForTest(injected)}
	require.Same(t, injected, svc.marketHTTPClient(context.Background(), time.Second))

	// 两者都没有时退回直连客户端，且不 panic。
	svc = &pluginService{}
	require.NotNil(t, svc.marketHTTPClient(context.Background(), time.Second))
}

// 详情面板要展示 README：registry 里的 Markdown 原文在后端转成 HTML 一起下发，
// 前端直接挂到 parseHtml 管线上，不需要再引入 remark 生态。
func TestFetchPluginMarket_RendersReadme(t *testing.T) {
	const reg = `{"version":1,"plugins":[
      {"id":"bark","name":"Bark","version":"0.0.1","readme":"# Bark\n\n推送到手机。\n","platforms":{}},
      {"id":"rsshub","name":"RSSHub","version":"0.0.1","platforms":{}}
    ]}`
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(reg))
	}))
	defer ts.Close()

	items, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.Contains(t, items[0].ReadmeHTML, "<h1>Bark</h1>")
	require.Contains(t, items[0].ReadmeHTML, "推送到手机。")
	// 没有 README 的插件留空，前端不渲染详情正文。
	require.Empty(t, items[1].ReadmeHTML)
}

func TestRenderReadme(t *testing.T) {
	require.Empty(t, renderReadme(""))
	require.Empty(t, renderReadme("   \n\t "))

	// 内联 HTML 一律丢弃（goldmark 默认不开 WithUnsafe，会替换成
	// "<!-- raw HTML omitted -->"）：README 来自远端仓库，不能当可执行标签用。
	got := renderReadme("<script>alert(1)</script>\n\n**粗体**")
	require.NotContains(t, got, "<script>")
	require.NotContains(t, got, "alert(1)")
	require.Contains(t, got, "<!-- raw HTML omitted -->")
	require.Contains(t, got, "<strong>粗体</strong>")
}
