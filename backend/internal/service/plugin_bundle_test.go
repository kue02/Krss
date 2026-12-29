package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

// newBundleTestService 起一个带真设置仓储的最小插件服务：市场指向 marketURL。
func newBundleTestService(t *testing.T, marketURL string, client *http.Client) *pluginService {
	t.Helper()
	db := testutil.NewTestDB(t)
	return newBundleTestServiceOnDB(t, db, marketURL, client)
}

func newBundleTestServiceOnDB(t *testing.T, db *sql.DB, marketURL string, client *http.Client) *pluginService {
	t.Helper()
	registry := plugin.NewRegistry()
	svc := NewPluginService(
		registry,
		repository.NewPluginRepository(db),
		repository.NewSettingsRepository(db),
		WithPluginMarket(marketURL, client),
		WithPluginTopic("off"),
	)
	return svc.(*pluginService)
}

func TestFetchPluginMarket_ParsesBundles(t *testing.T) {
	const registryJSON = `{
  "version": 1,
  "generatedAt": "2026-12-28",
  "bundles": [
    {"id":"starter","name":"开箱即用","description":"常用插件组合","author":"Krss","icon":"package",
     "plugins":[{"id":"bark"},{"id":"rsshub","minVersion":"1.0.0"},{"id":"bark"}]},
    {"id":"bark","name":"撞插件 id 的包","plugins":[{"id":"rsshub"}]},
    {"id":"empty","name":"空包","plugins":[]},
    {"id":"bad-member","name":"坏成员","plugins":[{"id":"../escape"}]}
  ],
  "plugins": [
    {"id":"bark","name":"Bark 推送","description":"推送到手机","version":"1.1.0","platforms":{}},
    {"id":"rsshub","name":"RSSHub","description":"实例适配","version":"1.0.0","platforms":{}}
  ]
}`
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(registryJSON))
	}))
	defer ts.Close()

	items, err := FetchPluginMarket(context.Background(), ts.Client(), ts.URL)
	require.NoError(t, err)
	// 包排在插件前面；非法包（撞 id / 空 / 坏成员）被跳过，重复成员去重。
	require.Len(t, items, 3)
	starter := items[0]
	require.Equal(t, "starter", starter.ID)
	require.Equal(t, "bundle", starter.Kind)
	require.Equal(t, "official", starter.Tier)
	require.Equal(t, "开箱即用", starter.Name)
	require.Len(t, starter.Plugins, 2)
	require.Equal(t, BundleMember{ID: "bark"}, starter.Plugins[0])
	require.Equal(t, BundleMember{ID: "rsshub", MinVersion: "1.0.0"}, starter.Plugins[1])
	require.Empty(t, starter.Platforms)
	require.Equal(t, "bark", items[1].ID)
	require.Empty(t, items[1].Kind)
	require.Equal(t, "rsshub", items[2].ID)
}

func TestNormalizeBundleImportURL(t *testing.T) {
	raw, err := normalizeBundleImportURL("https://github.com/alice/krss-plugins/blob/main/bundles/starter.json")
	require.NoError(t, err)
	require.Equal(t, "https://raw.githubusercontent.com/alice/krss-plugins/main/bundles/starter.json", raw)

	same, err := normalizeBundleImportURL("https://raw.githubusercontent.com/alice/krss-plugins/main/bundles/starter.json#x")
	require.NoError(t, err)
	require.Equal(t, "https://raw.githubusercontent.com/alice/krss-plugins/main/bundles/starter.json", same)

	for _, bad := range []string{"", "ftp://example.com/a.json", "javascript:alert(1)", "not a url"} {
		_, err := normalizeBundleImportURL(bad)
		require.ErrorIs(t, err, ErrPluginBundleInvalid, bad)
	}
}

func TestPluginBundleImport_MarketAndRemove(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[
			{"id":"bark","name":"Bark 推送","description":"推送到手机","version":"1.1.0","platforms":{}},
			{"id":"rsshub","name":"RSSHub","description":"实例适配","version":"1.0.0","platforms":{}}
		]}`))
	}))
	defer registry.Close()
	var bundleCalls int
	bundle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bundleCalls++
		_, _ = w.Write([]byte(`{"schemaVersion":1,"id":"starter","name":"开箱即用","description":"常用插件组合",
			"author":"Alice","homepage":"https://example.com/starter",
			"plugins":[{"id":"bark"},{"id":"rsshub","minVersion":"1.0.0"}]}`))
	}))
	defer bundle.Close()

	db := testutil.NewTestDB(t)
	svc := newBundleTestServiceOnDB(t, db, registry.URL, registry.Client())
	ctx := context.Background()

	item, err := svc.ImportBundle(ctx, bundle.URL)
	require.NoError(t, err)
	wantID := importedBundleID(bundle.URL, "starter")
	require.Equal(t, wantID, item.ID)
	require.Equal(t, "bundle", item.Kind)
	require.Equal(t, "imported", item.Tier)
	require.True(t, item.Imported)
	require.Equal(t, bundle.URL, item.Source)
	require.Len(t, item.Plugins, 2)

	// 再导一次同一链接不重复。
	_, err = svc.ImportBundle(ctx, bundle.URL)
	require.NoError(t, err)
	require.Len(t, svc.importedBundleURLs(ctx), 1)

	items, err := svc.Market(ctx)
	require.NoError(t, err)
	require.NotEmpty(t, items)
	require.Equal(t, BuiltinDefaultBundleID, items[0].ID, "内置默认包固定排最前")
	ie := findMarketItem(items, wantID)
	require.NotNil(t, ie)
	require.True(t, ie.Imported)
	require.Equal(t, "bundle", ie.Kind)
	require.NotNil(t, findMarketItem(items, "bark"))

	// 重新构造服务（模拟重启）：导入链接从同一个库的设置里恢复，仍然在列表里。
	restarted := newBundleTestServiceOnDB(t, db, registry.URL, registry.Client())
	items, err = restarted.Market(ctx)
	require.NoError(t, err)
	require.NotNil(t, findMarketItem(items, wantID))

	require.NoError(t, svc.RemoveImportedBundle(ctx, bundle.URL))
	items, err = svc.Market(ctx)
	require.NoError(t, err)
	for _, it := range items {
		require.NotEqual(t, wantID, it.ID, "移除后导入包不应再出现")
	}
	require.Empty(t, svc.importedBundleURLs(ctx))
}

func TestPluginBundleImport_ValidationAndFailure(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[]}`))
	}))
	defer registry.Close()
	bundle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/empty.json":
			_, _ = w.Write([]byte(`{"id":"empty","name":"空包","plugins":[]}`))
		case "/bad.json":
			_, _ = w.Write([]byte(`{not json`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer bundle.Close()
	svc := newBundleTestService(t, registry.URL, registry.Client())
	ctx := context.Background()

	_, err := svc.ImportBundle(ctx, bundle.URL+"/empty.json")
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	_, err = svc.ImportBundle(ctx, bundle.URL+"/bad.json")
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	_, err = svc.ImportBundle(ctx, bundle.URL+"/missing.json")
	require.ErrorIs(t, err, ErrPluginBundleUnavailable)
	require.Empty(t, svc.importedBundleURLs(ctx), "失败的导入不应被记住")
}

func TestImportedBundle_MarksUnavailableWhenFetchFails(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[]}`))
	}))
	defer registry.Close()
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer dead.Close()
	svc := newBundleTestService(t, registry.URL, registry.Client())
	ctx := context.Background()
	// 直接写好一个会 404 的导入地址，模拟「上次能拉、这次挂了」。
	require.NoError(t, svc.saveImportedBundleURLs(ctx, []string{dead.URL + "/dead-bundle.json"}))

	items, err := svc.Market(ctx)
	require.NoError(t, err)
	require.Len(t, items, 2, "内置默认包 + 一个失败的导入占位")
	require.Equal(t, BuiltinDefaultBundleID, items[0].ID)
	require.True(t, items[1].Imported)
	require.NotEmpty(t, items[1].Error)
	require.True(t, strings.HasPrefix(items[1].ID, "imported:failed:"))
}

func TestFetchCommunityPlugins_BundleDiscovery(t *testing.T) {
	topic := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"items":[
			{"full_name":"alice/krss-bundle-demo","name":"krss-bundle-demo","description":"仓库描述",
			 "html_url":"https://github.com/alice/krss-bundle-demo","default_branch":"main"},
			{"full_name":"bob/krss-plugin-foo","name":"krss-plugin-foo","description":"社区插件",
			 "html_url":"https://github.com/bob/krss-plugin-foo","default_branch":"master"}
		]}`))
	}))
	defer topic.Close()
	raw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/alice/krss-bundle-demo/main/bundle.json" {
			_, _ = w.Write([]byte(`{"id":"starter","name":"社区开箱包","description":"组合包","plugins":[{"id":"bark"}]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer raw.Close()

	items, err := fetchCommunityPlugins(context.Background(), topic.Client(), topic.URL, "", raw.URL)
	require.NoError(t, err)
	require.Len(t, items, 2)

	bundle := items[0]
	require.Equal(t, "alice/krss-bundle-demo", bundle.ID)
	require.Equal(t, "bundle", bundle.Kind)
	require.Equal(t, "community", bundle.Tier)
	require.Equal(t, "社区开箱包", bundle.Name)
	require.Equal(t, "alice", bundle.Author, "作者缺省取仓库 owner")
	require.Equal(t, "https://github.com/alice/krss-bundle-demo", bundle.Homepage)
	require.Len(t, bundle.Plugins, 1)
	require.Equal(t, "bark", bundle.Plugins[0].ID)

	plain := items[1]
	require.Empty(t, plain.Kind)
	require.Equal(t, "bob/krss-plugin-foo", plain.ID)
	require.Equal(t, "community", plain.Tier)
}

func TestInstallFromMarket_BundleIsNotDirectlyInstallable(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := json.Marshal(map[string]any{
			"version": 1,
			"bundles": []any{map[string]any{"id": "starter", "name": "开箱即用", "plugins": []any{map[string]any{"id": "bark"}}}},
			"plugins": []any{map[string]any{"id": "bark", "name": "Bark", "version": "1.0.0", "platforms": map[string]any{}}},
		})
		_, _ = w.Write(body)
	}))
	defer registry.Close()
	svc := newBundleTestService(t, registry.URL, registry.Client())
	_, err := svc.InstallFromMarket(context.Background(), "starter", "")
	require.ErrorIs(t, err, ErrPluginMarketNotInstallable)
}

func TestSearchMarket_MatchesBundleByMemberPluginName(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := json.Marshal(map[string]any{
			"version": 1,
			"bundles": []any{map[string]any{
				"id": "starter", "name": "开箱即用", "description": "常用组合",
				"plugins": []any{map[string]any{"id": "zhihucomments"}},
			}},
			"plugins": []any{map[string]any{"id": "zhihucomments", "name": "知乎评论", "version": "0.0.1", "platforms": map[string]any{}}},
		})
		_, _ = w.Write(body)
	}))
	defer registry.Close()
	svc := newBundleTestService(t, registry.URL, registry.Client())
	items, err := svc.SearchMarket(context.Background(), "知乎评论")
	require.NoError(t, err)
	var sawBundle, sawPlugin bool
	for _, it := range items {
		switch it.ID {
		case "starter":
			sawBundle = it.Kind == "bundle"
		case "zhihucomments":
			sawPlugin = true
		}
	}
	require.True(t, sawBundle, "按成员插件名搜索应带出插件包")
	require.True(t, sawPlugin)
}

func TestNormalizeBundleManifest_AllowsCommunityMemberID(t *testing.T) {
	m, err := normalizeBundleManifest(bundleManifest{
		ID:      "combo",
		Name:    "社区组合",
		Plugins: []BundleMember{{ID: "alice/krss-plugin-foo"}},
	})
	require.NoError(t, err)
	require.Equal(t, "alice/krss-plugin-foo", m.Plugins[0].ID)

	for _, bad := range []string{"/leading", "a/b/c", "a/../b", "a/"} {
		_, err := normalizeBundleManifest(bundleManifest{
			ID:      "combo",
			Name:    "坏成员",
			Plugins: []BundleMember{{ID: bad}},
		})
		require.ErrorIs(t, err, ErrPluginBundleInvalid, bad)
	}
}

func TestImportBundle_RejectsRedirectToLoopbackAndCapsImportedList(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[]}`))
	}))
	defer registry.Close()
	// marketClient 为 nil 时才启用 SSRF 守卫（生产路径）。
	svc := newBundleTestService(t, registry.URL, nil)
	ctx := context.Background()

	_, err := svc.ImportBundle(ctx, "http://127.0.0.1:1/bundle.json")
	require.ErrorIs(t, err, ErrPluginBundleUnavailable)

	redirectReq, reqErr := http.NewRequest(http.MethodGet, "http://127.0.0.1/secret", nil)
	require.NoError(t, reqErr)
	require.Error(t, bundleRedirectGuard(redirectReq, []*http.Request{redirectReq}))

	tooMany := make([]*http.Request, 10)
	for i := range tooMany {
		tooMany[i] = redirectReq
	}
	require.Error(t, bundleRedirectGuard(redirectReq, tooMany))

	// 已保存 20 个导入链接时，第 21 个在发起网络请求前被拒绝。
	urls := make([]string, maxImportedBundles)
	for i := range urls {
		urls[i] = "https://example.com/bundle-" + strings.Repeat("x", i+1) + ".json"
	}
	require.NoError(t, svc.saveImportedBundleURLs(ctx, urls))
	require.Len(t, svc.importedBundleURLs(ctx), maxImportedBundles)
	_, err = svc.ImportBundle(ctx, "https://example.com/one-too-many.json")
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
}

func TestImportedBundleItems_FetchesInParallel(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[]}`))
	}))
	defer registry.Close()
	started := make(chan string, 2)
	release := make(chan struct{})
	var once sync.Once
	releaseAll := func() { once.Do(func() { close(release) }) }
	defer releaseAll()
	makeBundleServer := func(id string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			started <- id
			<-release
			_, _ = w.Write([]byte(`{"id":"` + id + `","name":"` + id + `","plugins":[{"id":"bark"}]}`))
		}))
	}
	first := makeBundleServer("one")
	defer first.Close()
	second := makeBundleServer("two")
	defer second.Close()

	svc := newBundleTestService(t, registry.URL, registry.Client())
	ctx := context.Background()
	require.NoError(t, svc.saveImportedBundleURLs(ctx, []string{first.URL + "/bundle.json", second.URL + "/bundle.json"}))

	go func() {
		for i := 0; i < 2; i++ {
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				return
			}
		}
		releaseAll()
	}()
	done := make(chan struct{})
	var items []MarketItem
	var err error
	go func() {
		items, err = svc.Market(ctx)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		releaseAll()
		t.Fatal("导入包串行拉取，两个请求未并发到达")
	}
	require.NoError(t, err)
	require.Len(t, items, 3, "内置默认包 + 两个导入包")
}

func findMarketItem(items []MarketItem, id string) *MarketItem {
	for i := range items {
		if items[i].ID == id {
			return &items[i]
		}
	}
	return nil
}

func TestImportBundle_SameManifestIDDifferentURLsAreNamespaced(t *testing.T) {
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[]}`))
	}))
	defer registry.Close()
	makeBundle := func() *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"id":"combo","name":"同 id 包","plugins":[{"id":"bark"}]}`))
		}))
	}
	one := makeBundle()
	defer one.Close()
	two := makeBundle()
	defer two.Close()
	svc := newBundleTestService(t, registry.URL, registry.Client())
	ctx := context.Background()
	first, err := svc.ImportBundle(ctx, one.URL+"/bundle.json")
	require.NoError(t, err)
	second, err := svc.ImportBundle(ctx, two.URL+"/bundle.json")
	require.NoError(t, err)
	require.NotEqual(t, first.ID, second.ID, "不同导入链接的同 id 清单不应互相覆盖")
	items, err := svc.Market(ctx)
	require.NoError(t, err)
	require.NotNil(t, findMarketItem(items, first.ID))
	require.NotNil(t, findMarketItem(items, second.ID))
}

func TestFetchPluginMarkets_NamespacesThirdPartyBundleIDs(t *testing.T) {
	newMarket := func() *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"version":1,"bundles":[{"id":"combo","name":"组合","plugins":[{"id":"bark"}]}],"plugins":[]}`))
		}))
	}
	official := newMarket()
	defer official.Close()
	third := newMarket()
	defer third.Close()
	items, err := FetchPluginMarkets(context.Background(), official.Client(), []string{official.URL, third.URL})
	require.NoError(t, err)
	var bundles []MarketItem
	for _, it := range items {
		if it.Kind == "bundle" {
			bundles = append(bundles, it)
		}
	}
	require.Len(t, bundles, 2, "不同市场源的同 id 插件包都应保留")
	require.Equal(t, "official", bundles[0].Tier)
	require.Equal(t, "combo", bundles[0].ID)
	require.Equal(t, "community", bundles[1].Tier, "非官方源统一归 community")
	require.True(t, strings.HasPrefix(bundles[1].ID, "thirdparty:"), bundles[1].ID)
	require.True(t, strings.HasSuffix(bundles[1].ID, ":combo"), bundles[1].ID)
}

func TestProbeCommunityBundle_GuardRejectsLoopback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"id":"starter","name":"社区包","plugins":[{"id":"bark"}]}`))
	}))
	defer srv.Close()
	_, ok := probeCommunityBundle(context.Background(), srv.Client(), srv.URL+"/bundle.json", communityRepo{FullName: "alice/demo"}, true)
	require.False(t, ok, "生产路径的社区 bundle.json 探测应拒绝回环地址")
}
