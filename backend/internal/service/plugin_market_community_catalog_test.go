package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func newCommunityCatalogTestService(
	t *testing.T,
	client *http.Client,
	baseURL, catalogURL string,
	seed bool,
	extra ...PluginServiceOption,
) *pluginService {
	t.Helper()
	db := testutil.NewTestDB(t)
	opts := []PluginServiceOption{
		WithPluginMarket(baseURL+"/registry.json", client),
		WithPluginTopic(baseURL + "/topic"),
		WithPluginRawBase(baseURL + "/raw"),
		WithPluginCommunityCatalog(catalogURL),
		WithPluginCommunitySeed(seed),
	}
	opts = append(opts, extra...)
	return NewPluginService(
		plugin.NewRegistry(),
		repository.NewPluginRepository(db),
		repository.NewSettingsRepository(db),
		opts...,
	).(*pluginService)
}

// 静态社区目录优先于 topic 搜索；轻量目录转成市场条目后 Source/Repo 由宿主重建，
// 安装定位时再按 Source 拉完整 registry 取平台包与校验信息。
func TestCommunityCatalog_PreferredOverTopicAndResolvesInstallOnDemand(t *testing.T) {
	var topicHits atomic.Int32
	platform := platformKey()
	otherPlatform := "linux-amd64"
	if platform == otherPlatform {
		otherPlatform = "windows-amd64"
	}
	var ts *httptest.Server
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`)
		case "/topic":
			topicHits.Add(1)
			http.Error(w, "topic should not be called when catalog succeeds", http.StatusInternalServerError)
		case "/community.json":
			_, _ = io.WriteString(w, `{
				"version":1,
				"generatedAt":"2027-01-02T00:00:00Z",
				"plugins":[
					{
						"id":"hello","name":"Hello","description":"社区插件","version":"2.0.0","author":"alice",
						"homepage":"https://github.com/alice/community","readmeUrl":"https://raw.githubusercontent.com/alice/community/main/README.md",
						"repo":"alice/community","branch":"main","permissions":["net.fetch"],"hosts":["api.example.com"],
						"sdkVersion":"0.1.8","minHostVersion":"1.5.0","platforms":["`+platform+`","`+otherPlatform+`"]
					},
					{"placeholder":true,"name":"没索引的仓","description":"仓库占位","repo":"bob/placeholder","branch":"main"},
					{"id":"evil","name":"Bad","repo":"../evil","branch":"main"}
				]
			}`)
		case "/raw/alice/community/main/registry.json":
			_, _ = fmt.Fprintf(w, `{"version":1,"plugins":[{"id":"hello","name":"Hello","description":"社区插件","version":"2.0.0","author":"alice","homepage":"https://github.com/alice/community","readmeUrl":"https://raw.githubusercontent.com/alice/community/main/README.md","permissions":["net.fetch"],"network":{"hosts":["api.example.com"]},"sdkVersion":"0.1.8","minHostVersion":"1.5.0","platforms":{"%s":{"url":"%s","sha256":"abc","size":12}}}]}`,
				platform, ts.URL+"/pkg.zip")
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	svc := newCommunityCatalogTestService(t, ts.Client(), ts.URL, ts.URL+"/community.json", false,
		WithPluginMarketCacheDir(t.TempDir()))
	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "official"))
	hello := findMarketItemByID(items, "hello")
	require.NotNil(t, hello)
	require.Equal(t, tierCommunity, hello.Tier)
	require.Equal(t, "alice/community", hello.Repo)
	require.Equal(t, ts.URL+"/raw/alice/community/main/registry.json", hello.Source)
	require.Equal(t, "2.0.0", hello.Version)
	require.Len(t, hello.Platforms, 2)
	require.Empty(t, hello.Platforms[platform].URL, "轻量目录不应携带下载地址，安装时再解析完整 registry")
	require.Equal(t, []string{"net.fetch"}, hello.Permissions)
	require.Equal(t, []string{"api.example.com"}, hello.Hosts)
	require.Equal(t, "0.1.8", hello.SDKVersion)
	require.Equal(t, "1.5.0", hello.MinHostVersion)
	placeholder := findMarketItemByID(items, "bob/placeholder")
	require.NotNil(t, placeholder)
	require.Equal(t, tierCommunity, placeholder.Tier)
	require.Empty(t, placeholder.Platforms)
	require.Equal(t, ts.URL+"/raw/bob/placeholder/main/README.md", placeholder.ReadmeURL)
	require.Nil(t, findMarketItemByID(items, "evil"))
	require.Equal(t, int32(0), topicHits.Load(), "静态目录成功时不应调用 GitHub Search")

	// 安装定位传入 Source：拉完整 registry 后应拿到平台包地址、sha256 与大小。
	target, err := svc.locateMarketTarget(context.Background(), "hello", "2.0.0", hello.Source)
	require.NoError(t, err)
	require.Equal(t, "hello", target.ID)
	require.Equal(t, tierCommunity, target.Tier)
	pf, ok := target.Platforms[platform]
	require.True(t, ok)
	require.Equal(t, ts.URL+"/pkg.zip", pf.URL)
	require.Equal(t, int64(12), pf.Size)

	// 未传 source 的旧调用方：市场条目只带平台名时同样按 Source 补拉完整 registry。
	legacy, err := svc.locateMarketTarget(context.Background(), "hello", "2.0.0", "")
	require.NoError(t, err)
	require.Equal(t, ts.URL+"/pkg.zip", legacy.Platforms[platform].URL)
}

// tsURLPlaceholder 在 handler 闭包里无法直接引用尚未赋值的 ts 变量，统一用相对路径拼出绝对地址。
func tsURLPlaceholder(ts *httptest.Server, path string) string {
	return strings.TrimRight(ts.URL, "/") + "/" + strings.TrimLeft(path, "/")
}

// 显式覆盖的静态目录地址属于管理员自建配置（允许本机/局域网），不再套用默认目录的公网 SSRF 守卫；
// 默认内置地址仍按不可信远端内容校验。
func TestCommunityCatalog_CustomOverrideSkipsPublicOnlyGuard(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/community.json" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"hello","name":"Hello","version":"1.0.0","repo":"alice/community","branch":"main","platforms":["`+platformKey()+`"]}]}`)
	}))
	defer ts.Close()
	svc := &pluginService{communityCatalog: ts.URL + "/community.json", communitySeed: false}
	items, degraded, err := svc.fetchCommunityItems(context.Background(), ts.Client(), "off", "", ts.URL+"/raw", true)
	require.NoError(t, err)
	require.False(t, degraded)
	require.NotNil(t, findMarketItemByID(items, "hello"))
}

// 静态目录失败时回退到 GitHub topic 搜索（保持既有发现链路可用）。
func TestCommunityCatalog_FailureFallsBackToTopicSearch(t *testing.T) {
	var topicHits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`)
		case "/community.json":
			http.Error(w, "broken catalog", http.StatusInternalServerError)
		case "/topic":
			topicHits.Add(1)
			_, _ = io.WriteString(w, topicRepoSearchJSON("alice/community"))
		case "/raw/alice/community/main/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"hello","name":"Hello","version":"1.0.0"}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	svc := newCommunityCatalogTestService(t, ts.Client(), ts.URL, ts.URL+"/community.json", false)
	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "hello"))
	require.Equal(t, int32(1), topicHits.Load())
}

// 静态目录与 topic 搜索都失败时回退内置社区仓库种子；种子拉取退化（500）时不用占位覆盖。
func TestCommunityCatalog_SeedFallbackWhenCatalogAndSearchFail(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`)
		case "/community.json", "/topic":
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
		case "/raw/kue02/krss-plugin-hello/main/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"hello-menu","name":"Hello","version":"1.0.0","platforms":{"linux-amd64":{"url":"https://example.test/a.zip","sha256":"x","size":1}}}]}`)
		case "/raw/cicdworker/krss-wxpusher/main/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"wxpusher","name":"WxPusher","version":"1.0.0","platforms":{"linux-amd64":{"url":"https://example.test/b.zip","sha256":"y","size":1}}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	svc := newCommunityCatalogTestService(t, ts.Client(), ts.URL, ts.URL+"/community.json", true)
	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "official"))
	require.NotNil(t, findMarketItemByID(items, "hello-menu"), "种子仓库的 registry 应能补回社区条目")
	require.NotNil(t, findMarketItemByID(items, "wxpusher"))

	// 种子仓库 raw 也失败：不返回仓库占位，不把失败写成成功缓存。
	var rawHits atomic.Int32
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`)
		case "/community.json", "/topic":
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
		default:
			rawHits.Add(1)
			http.Error(w, "raw unavailable", http.StatusInternalServerError)
		}
	}))
	defer bad.Close()
	svcBad := newCommunityCatalogTestService(t, bad.Client(), bad.URL, bad.URL+"/community.json", true)
	items, err = svcBad.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "official"))
	require.Nil(t, findMarketItemByID(items, "kue02/krss-plugin-hello"), "种子退化失败不能返回仓库占位条目")
	require.Greater(t, rawHits.Load(), int32(0))
	state := svcBad.communityMarketCacheStateFor(bad.URL+"/topic", bad.URL+"/raw")
	state.mu.Lock()
	loaded := state.loaded
	state.mu.Unlock()
	require.False(t, loaded, "种子退化失败不能把结果标成成功缓存")
}

// 社区插件包目录条目转换：仓库根 bundle.json 与 registry.json 内 bundle 的 id 口径保持一致。
func TestCommunityCatalog_BundleEntries(t *testing.T) {
	platform := platformKey()
	var ts *httptest.Server
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = io.WriteString(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`)
		case "/community.json":
			_, _ = fmt.Fprintf(w, `{
				"version":1,
				"plugins":[
					{
						"kind":"bundle","bundleScope":"repo","bundleId":"combo","name":"组合","description":"仓库根包",
						"repo":"alice/bundle","branch":"main",
						"plugins":[{"url":%q}]
					},
					{
						"kind":"bundle","bundleScope":"registry","bundleId":"combo","name":"注册表包",
						"repo":"bob/bundle","branch":"main",
						"plugins":[{"url":%q}]
					}
				]
			}`, tsURLPlaceholder(ts, "raw/alice/community/main/registry.json#hello"), tsURLPlaceholder(ts, "raw/alice/community/main/registry.json#hello"))
		case "/raw/alice/community/main/registry.json":
			_, _ = fmt.Fprintf(w, `{"version":1,"plugins":[{"id":"hello","name":"Hello","version":"1.0.0","platforms":{"%s":{"url":"https://example.test/a.zip","sha256":"z","size":1}}}]}`, platform)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	svc := newCommunityCatalogTestService(t, ts.Client(), ts.URL, ts.URL+"/community.json", false)
	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	repoBundle := findMarketItemByID(items, "alice/bundle")
	require.NotNil(t, repoBundle)
	require.Equal(t, "bundle", repoBundle.Kind)
	require.Equal(t, "combo", repoBundle.BundleID)
	require.Equal(t, ts.URL+"/raw/alice/bundle/main/bundle.json", repoBundle.Source)
	require.Len(t, repoBundle.Plugins, 1)
	require.NotNil(t, repoBundle.Plugins[0].Plugin)
	require.Equal(t, "hello", repoBundle.Plugins[0].Plugin.ID)
	regSource := ts.URL + "/raw/bob/bundle/main/registry.json"
	regBundle := findMarketItemByID(items, thirdPartyBundleID(regSource, "combo"))
	require.NotNil(t, regBundle)
	require.Equal(t, "bundle", regBundle.Kind)
	require.Equal(t, regSource, regBundle.Source)
}

// 目录 JSON 校验：失效镜像 302 到首页返回的 200 HTML 不应中断社区发现，应继续后续候选。
func TestCommunityCatalog_SkipsHTMLMirrorResponse(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://html-mirror.test", "https://good-mirror.test"})
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		status := http.StatusOK
		body := `{"version":1,"plugins":[{"id":"hello","name":"Hello","version":"1.0.0","repo":"alice/community","branch":"main","platforms":["linux-amd64"]}]}`
		if strings.HasPrefix(req.URL.Host, "html-mirror.test") {
			body = "<html><body>proxy homepage</body></html>"
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	body, used, err := doWithGitHubMirrorsBytes(context.Background(), client,
		"https://raw.githubusercontent.com/kue02/krss-plugins/dist/community.json", nil, 8<<20,
		func(b []byte) error {
			var file communityCatalogFile
			if err := json.Unmarshal(b, &file); err != nil {
				return err
			}
			return nil
		})
	require.NoError(t, err)
	require.Equal(t, "https://good-mirror.test/https://raw.githubusercontent.com/kue02/krss-plugins/dist/community.json", used)
	require.Contains(t, string(body), `"plugins"`)
	require.Len(t, seen, 2, "HTML 镜像校验失败后应继续尝试下一个镜像")
}

// topic 搜索接口同样逐候选校验 JSON：HTML 镜像失败后继续下一个候选。
func TestFetchTopicRepos_SkipsHTMLMirrorResponse(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://html-mirror.test", "https://good-mirror.test"})
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		body := topicRepoSearchJSON("alice/community")
		if strings.HasPrefix(req.URL.Host, "html-mirror.test") {
			body = "<html>homepage</html>"
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	repos, err := fetchTopicRepos(context.Background(), client,
		"https://api.github.com/search/repositories?q=topic:krss-plugin", "", false)
	require.NoError(t, err)
	require.Len(t, repos, 1)
	require.Equal(t, "alice/community", repos[0].FullName)
}

// 社区仓库根 bundle.json 探测同样跳过失效镜像的 200 HTML，继续尝试后续候选。
func TestProbeCommunityBundle_SkipsHTMLMirrorResponse(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://html-mirror.test", "https://good-mirror.test"})
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		body := `{"id":"starter","name":"社区组合","plugins":[{"url":"https://example.test/registry.json#hello"}]}`
		if strings.HasPrefix(req.URL.Host, "html-mirror.test") {
			body = "<html><body>proxy homepage</body></html>"
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	repo := communityRepo{FullName: "alice/demo", Name: "demo", DefaultBranch: "main", HTMLURL: "https://github.com/alice/demo"}
	item, ok := probeCommunityBundle(context.Background(), client, "https://raw.githubusercontent.com/alice/demo/main/bundle.json", repo, false)
	require.True(t, ok)
	require.Equal(t, "alice/demo", item.ID)
	require.Len(t, item.Plugins, 1)
	require.Len(t, seen, 2, "HTML 镜像校验失败后应继续尝试下一个镜像")
	require.Contains(t, seen[1], "good-mirror.test")
}
