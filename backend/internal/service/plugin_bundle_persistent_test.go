package service_test

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

type bundlePersistentManager interface {
	ImportBundle(ctx context.Context, rawURL string) (service.MarketItem, error)
	RemoveImportedBundle(ctx context.Context, rawURL string) error
	AddInstalledBundle(ctx context.Context, id string) (service.MarketItem, error)
	RemoveInstalledBundle(ctx context.Context, id string, uninstallMembers bool) (service.BundleRemoveResult, error)
	InstallDefaultBundleMember(ctx context.Context, bundleID, pluginID, version string) ([]plugin.CatalogItem, error)
	EnsureDefaultBundle(ctx context.Context)
}

func findBundleMarketItem(items []service.MarketItem, id string) *service.MarketItem {
	for i := range items {
		if items[i].ID == id {
			return &items[i]
		}
	}
	return nil
}

type bundleMarketPluginDef struct {
	id      string
	name    string
	version string
	pkg     []byte
}

// bundleMarketFixture 可变的假市场源：测试中途可加插件 / 包，模拟市场更新与失败重试。
type bundleMarketFixture struct {
	mu      sync.Mutex
	plugins map[string]bundleMarketPluginDef
	bundles []map[string]any
	server  *httptest.Server
}

func newBundleMarketFixture(t *testing.T) *bundleMarketFixture {
	t.Helper()
	f := &bundleMarketFixture{plugins: map[string]bundleMarketPluginDef{}}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/pkg/") {
			key := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/pkg/"), ".zip")
			f.mu.Lock()
			def, ok := f.plugins[key]
			f.mu.Unlock()
			if !ok {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write(def.pkg)
			return
		}
		if r.URL.Path != "/registry.json" {
			http.NotFound(w, r)
			return
		}
		f.mu.Lock()
		entries := make([]map[string]any, 0, len(f.plugins))
		for key, def := range f.plugins {
			sum := sha256.Sum256(def.pkg)
			entries = append(entries, map[string]any{
				"id": def.id, "name": def.name, "description": def.name + " 描述", "version": def.version,
				"tier": "official",
				"platforms": map[string]any{
					platformKey(): map[string]any{
						"url":    f.server.URL + "/pkg/" + key + ".zip",
						"size":   len(def.pkg),
						"sha256": hex.EncodeToString(sum[:]),
					},
				},
			})
		}
		bundles := append([]map[string]any(nil), f.bundles...)
		f.mu.Unlock()
		body, err := json.Marshal(map[string]any{"version": 1, "plugins": entries, "bundles": bundles})
		require.NoError(t, err)
		_, _ = w.Write(body)
	}))
	t.Cleanup(f.server.Close)
	return f
}

var bundlePluginPkgCache sync.Map

func bundlePluginPackage(t *testing.T, id, version string, permissions, hosts []string) []byte {
	t.Helper()
	key := fmt.Sprintf("%s\x00%s\x00%s\x00%s", id, version, strings.Join(permissions, "\x01"), strings.Join(hosts, "\x01"))
	if cached, ok := bundlePluginPkgCache.Load(key); ok {
		return cached.([]byte)
	}
	bin, err := os.ReadFile(pluginsrvBinary(t))
	require.NoError(t, err)
	pkg := pluginZipWithManifest(t, id, version, bin, permissions, hosts)
	bundlePluginPkgCache.Store(key, pkg)
	return pkg
}

func (f *bundleMarketFixture) addPlugin(t *testing.T, id, version string, permissions, hosts []string) {
	t.Helper()
	pkg := bundlePluginPackage(t, id, version, permissions, hosts)
	f.mu.Lock()
	f.plugins[id] = bundleMarketPluginDef{id: id, name: id + " 插件", version: version, pkg: pkg}
	f.mu.Unlock()
}

func (f *bundleMarketFixture) removePlugin(id string) {
	f.mu.Lock()
	delete(f.plugins, id)
	f.mu.Unlock()
}

func (f *bundleMarketFixture) setBundles(bundles []map[string]any) {
	f.mu.Lock()
	f.bundles = bundles
	f.mu.Unlock()
}

func (f *bundleMarketFixture) addDefaultMembers(t *testing.T) {
	t.Helper()
	for _, id := range []string{"bilicomments", "youtubecomments", "zhihucomments", "rsshub", "githubavatar"} {
		f.addPlugin(t, id, "1.0.0", []string{"network"}, []string{"api.example.com"})
	}
}

type persistentBundleEnv struct {
	svc       service.PluginService
	mkt       marketInstaller
	reg       *plugin.Registry
	settings  *settingsStub
	grantRepo repository.PluginGrantRepository
	market    *bundleMarketFixture
	db        *sql.DB
	host      *service.PluginHost
	topicURL  string
	rawBase   string
}

func newPersistentBundleEnv(t *testing.T, market *bundleMarketFixture, configure func(*plugin.Registry)) *persistentBundleEnv {
	t.Helper()
	db := testutil.NewTestDB(t)
	pluginRepo := repository.NewPluginRepository(db)
	grantRepo := repository.NewPluginGrantRepository(db)
	settingsRepo := newSettingsStub()
	reg := plugin.NewRegistry()
	if configure != nil {
		configure(reg)
	}
	pluginsDir := shortTempDir(t)
	host := service.NewPluginHost(reg, pluginRepo, pluginsDir,
		service.WithPluginReadyTimeout(2*time.Second),
		service.WithPluginBackoff(10*time.Millisecond, 50*time.Millisecond),
		service.WithPluginStopGrace(50*time.Millisecond),
	)
	t.Cleanup(host.Stop)
	env := &persistentBundleEnv{reg: reg, settings: settingsRepo, grantRepo: grantRepo, market: market, db: db, host: host}
	env.rebuildService(t)
	return env
}

func (e *persistentBundleEnv) rebuildService(t *testing.T) {
	t.Helper()
	pluginRepo := repository.NewPluginRepository(e.db)
	opts := []service.PluginServiceOption{
		service.WithPluginHost(e.host),
		service.WithPluginMarket(e.market.server.URL+"/registry.json", e.market.server.Client()),
		service.WithPluginTopic("off"),
		service.WithPluginDataRepo(repository.NewPluginDataRepository(e.db)),
		service.WithPluginGrantRepo(e.grantRepo),
	}
	if e.topicURL != "" {
		opts = append(opts, service.WithPluginTopic(e.topicURL))
	}
	if e.rawBase != "" {
		opts = append(opts, service.WithPluginBundleRawBase(e.rawBase))
	}
	e.svc = service.NewPluginService(e.reg, pluginRepo, e.settings, opts...)
	e.mkt = asMarket(t, e.svc)
}

func (e *persistentBundleEnv) manager(t *testing.T) bundlePersistentManager {
	t.Helper()
	m, ok := e.svc.(bundlePersistentManager)
	require.True(t, ok, "插件服务应实现持久化插件包管理方法")
	return m
}

func TestDefaultBundle_NewInstanceAutoInstallsAndEnables(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	m := env.manager(t)

	m.EnsureDefaultBundle(ctx)

	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 5, "默认包 5 个成员都应装上")
	for _, it := range catalog {
		require.True(t, it.Enabled, "默认包成员应自动启用：%s", it.ID)
	}
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	def := findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.True(t, def.Default)
	require.True(t, def.BundleInstalled)
	require.False(t, def.Installing)
	require.Empty(t, def.Error)
	require.Len(t, def.Plugins, 5)

	grants, err := env.grantRepo.List(ctx, "bilicomments")
	require.NoError(t, err)
	require.NotEmpty(t, grants, "默认包自动启用应写入授权行")
	for _, g := range grants {
		require.Equal(t, "default-bundle", g.GrantedBy)
	}

	// 移除默认包（仅移除记录保留插件）：之后即使再次启动也不自动重装。
	res, err := m.RemoveInstalledBundle(ctx, service.BuiltinDefaultBundleID, false)
	require.NoError(t, err)
	require.Len(t, res.Plugins, 5, "仅移除插件包应保留已装插件")
	m.EnsureDefaultBundle(ctx)
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	def = findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.False(t, def.BundleInstalled, "用户移除默认包后不应自动重装")
}

func TestDefaultBundle_ExistingInstanceDoesNotAutoInstall(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	fx.addPlugin(t, "bark", "1.0.0", nil, nil)
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	_, err := env.mkt.InstallFromMarket(ctx, "bark", "")
	require.NoError(t, err)
	m := env.manager(t)

	m.EnsureDefaultBundle(ctx)
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	def := findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.False(t, def.BundleInstalled, "老实例升级不自动安装默认包")
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 1)

	// 处理标记已写：即使用户把已有插件卸光，再启动也不会误判成全新实例。
	_, err = env.svc.Uninstall(ctx, "bark")
	require.NoError(t, err)
	m.EnsureDefaultBundle(ctx)
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	def = findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.False(t, def.BundleInstalled)
}

func TestDefaultBundle_PartialInstallRetryOnNextStart(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	fx.removePlugin("zhihucomments") // 首启时官方包尚未上架 / 下载失败
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	m := env.manager(t)

	m.EnsureDefaultBundle(ctx)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 4)
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	def := findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.True(t, def.BundleInstalled, "失败也要保留安装记录")
	require.Len(t, def.Plugins, 5)

	// 市场恢复 + 重启后按安装记录快照重试：把缺的成员补上并自动启用。
	fx.addPlugin(t, "zhihucomments", "1.0.0", []string{"network"}, []string{"api.example.com"})
	env.rebuildService(t)
	env.manager(t).EnsureDefaultBundle(ctx)
	catalog, err = env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 5)
	for _, it := range catalog {
		require.True(t, it.Enabled)
	}
}

func TestDefaultBundle_UserUninstalledMemberIsNotReinstalledOnRestart(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	env.manager(t).EnsureDefaultBundle(ctx)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 5)

	// 用户主动卸载默认包里的一个成员（插件包记录仍在），重启后不得静默重装。
	_, err = env.svc.Uninstall(ctx, "zhihucomments")
	require.NoError(t, err)
	env.rebuildService(t)
	env.manager(t).EnsureDefaultBundle(ctx)
	catalog, err = env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 4)
	for _, it := range catalog {
		require.NotEqual(t, "zhihucomments", it.ID)
		require.True(t, it.Enabled)
	}
}

func TestDefaultBundle_PendingInstalledMemberRetriesAutoEnable(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "bilicomments", "1.0.0", []string{"network"}, []string{"api.example.com"})
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	_, err := env.mkt.InstallFromMarket(ctx, "bilicomments", "")
	require.NoError(t, err)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.False(t, catalog[0].Enabled, "市场安装默认停用")

	seed := []map[string]any{{
		"id": service.BuiltinDefaultBundleID, "name": "开箱即用", "tier": "official",
		"source": "builtin", "default": true,
		"members":            []map[string]any{{"id": "bilicomments"}},
		"autoInstallPending": []string{"bilicomments"},
		"installedAt":        "2026-01-01T00:00:00Z",
	}}
	raw, err := json.Marshal(seed)
	require.NoError(t, err)
	require.NoError(t, env.settings.Set(ctx, "market.installed_bundles", string(raw)))
	// 市场里把成员下架，证明补启用路径不需要重新下载安装。
	fx.removePlugin("bilicomments")
	env.rebuildService(t)
	env.manager(t).EnsureDefaultBundle(ctx)
	catalog, err = env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 1)
	require.True(t, catalog[0].Enabled, "已装未启用的待补装成员应在下次启动补启用")
}

func TestRemoveInstalledBundle_UninstallsMergedMembersBeyondSnapshot(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "bark", "1.0.0", nil, nil)
	fx.addPlugin(t, "bilicomments", "1.0.0", nil, nil)
	fx.setBundles([]map[string]any{{
		"id": "combo", "name": "组合",
		"plugins": []any{map[string]any{"id": "bark"}, map[string]any{"id": "bilicomments"}},
	}})
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	_, err := env.mkt.InstallFromMarket(ctx, "bark", "")
	require.NoError(t, err)
	_, err = env.mkt.InstallFromMarket(ctx, "bilicomments", "")
	require.NoError(t, err)
	// 本地快照只有 bark；市场合并成员里有 bilicomments（单独安装过），同时卸载应把两者都卸掉。
	require.NoError(t, env.settings.Set(ctx, "market.installed_bundles",
		`[{"id":"combo","name":"组合","tier":"official","members":[{"id":"bark"}]}]`))

	res, err := env.manager(t).RemoveInstalledBundle(ctx, "combo", true)
	require.NoError(t, err)
	require.Empty(t, res.Failed)
	require.Empty(t, res.Plugins, "合并成员里已装的外部插件都应被卸载")
}

func TestDefaultBundle_UpgradeSnapshotOnlyRetriesExistingMembers(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	// 模拟旧版本默认包只有两个成员的安装记录（新版本内置清单另外 3 个属于「新增成员」）。
	seed := []map[string]any{{
		"id": service.BuiltinDefaultBundleID, "name": "开箱即用", "tier": "official",
		"source": "builtin", "default": true,
		"members":            []map[string]any{{"id": "bilicomments"}, {"id": "githubavatar"}},
		"autoInstallPending": []string{"bilicomments", "githubavatar"},
		"installedAt":        "2026-01-01T00:00:00Z",
	}}
	raw, err := json.Marshal(seed)
	require.NoError(t, err)
	require.NoError(t, env.settings.Set(ctx, "market.installed_bundles", string(raw)))

	m := env.manager(t)
	m.EnsureDefaultBundle(ctx)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	ids := make([]string, 0, len(catalog))
	for _, it := range catalog {
		ids = append(ids, it.ID)
		require.True(t, it.Enabled)
	}
	require.ElementsMatch(t, []string{"bilicomments", "githubavatar"}, ids, "新版内置清单新增成员不应被启动任务静默安装")

	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	def := findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.Len(t, def.Plugins, 5, "详情应合并展示新版内置清单，供用户点补装")

	// 用户确认补装前先更新快照：AddInstalledBundle 把当前并入的新版内置成员写进快照。
	_, err = m.AddInstalledBundle(ctx, service.BuiltinDefaultBundleID)
	require.NoError(t, err)
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	def = findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.Len(t, def.Plugins, 5)
	require.True(t, def.BundleInstalled)
}

func TestDefaultBundleMemberInstall_AutoEnablesOnlyDefault(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addDefaultMembers(t)
	fx.addPlugin(t, "bark", "1.0.0", []string{"network"}, []string{"api.day.app"})
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	m := env.manager(t)

	_, err := m.InstallDefaultBundleMember(ctx, "community:other", "bilicomments", "")
	require.ErrorIs(t, err, service.ErrPluginBundleInvalid)
	_, err = m.InstallDefaultBundleMember(ctx, service.BuiltinDefaultBundleID, "bark", "")
	require.ErrorIs(t, err, service.ErrPluginBundleInvalid)

	// 单成员安装（默认包）自动启用，但不会创建插件包安装记录。
	_, err = m.InstallDefaultBundleMember(ctx, service.BuiltinDefaultBundleID, "bilicomments", "1.0.0")
	require.NoError(t, err)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 1)
	require.True(t, catalog[0].Enabled)
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	def := findBundleMarketItem(items, service.BuiltinDefaultBundleID)
	require.NotNil(t, def)
	require.False(t, def.BundleInstalled, "单独装成员不创建包记录")

	// 非默认包 / 普通安装仍保持新装停用。
	_, err = env.mkt.InstallFromMarket(ctx, "bark", "1.0.0")
	require.NoError(t, err)
	catalog, err = env.svc.Catalog(ctx)
	require.NoError(t, err)
	var bark plugin.CatalogItem
	for _, it := range catalog {
		if it.ID == "bark" {
			bark = it
		}
	}
	require.Equal(t, "bark", bark.ID)
	require.False(t, bark.Enabled, "普通插件新装仍默认停用")
}

func TestAddAndRemoveInstalledBundle(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "foo", "1.0.0", nil, nil)
	fx.addPlugin(t, "bar", "1.0.0", nil, nil)
	fx.setBundles([]map[string]any{{
		"id": "starter", "name": "测试组合", "description": "组合包",
		"plugins": []map[string]any{{"id": "foo"}, {"id": "bar"}},
	}})
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	m := env.manager(t)

	// 单独装了 foo，还未加入包记录：按钮应可「添加到已安装」。
	_, err := env.mkt.InstallFromMarket(ctx, "foo", "1.0.0")
	require.NoError(t, err)
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	bundle := findBundleMarketItem(items, "starter")
	require.NotNil(t, bundle)
	require.Equal(t, "bundle", bundle.Kind)
	require.False(t, bundle.BundleInstalled)

	added, err := m.AddInstalledBundle(ctx, "starter")
	require.NoError(t, err)
	require.True(t, added.BundleInstalled)
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	bundle = findBundleMarketItem(items, "starter")
	require.True(t, bundle.BundleInstalled)
	require.Len(t, bundle.Plugins, 2)
	catalog, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.Len(t, catalog, 1, "添加到已安装不应安装成员插件")

	// 仅移除插件包：记录消失，已装插件保留。
	res, err := m.RemoveInstalledBundle(ctx, "starter", false)
	require.NoError(t, err)
	require.Len(t, res.Plugins, 1)
	require.Empty(t, res.Failed)
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	bundle = findBundleMarketItem(items, "starter")
	require.NotNil(t, bundle)
	require.False(t, bundle.BundleInstalled)

	// 再次加入并同时卸载成员：foo 被卸，bar 未装跳过。
	_, err = m.AddInstalledBundle(ctx, "starter")
	require.NoError(t, err)
	res, err = m.RemoveInstalledBundle(ctx, "starter", true)
	require.NoError(t, err)
	require.Empty(t, res.Failed)
	require.Empty(t, res.Plugins)
	_, err = m.RemoveInstalledBundle(ctx, "starter", false)
	require.ErrorIs(t, err, service.ErrPluginBundleRecordNotFound)

	_, err = m.AddInstalledBundle(ctx, "no-such-bundle")
	require.ErrorIs(t, err, service.ErrPluginBundleNotFound)
}

func TestRemoveInstalledBundle_UninstallsMembersAndReportsFailure(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "foo", "1.0.0", nil, nil)
	fx.setBundles([]map[string]any{{
		"id": "with-builtin", "name": "含内置成员", "plugins": []map[string]any{{"id": "foo"}},
	}})
	env := newPersistentBundleEnv(t, fx, func(reg *plugin.Registry) {
		require.NoError(t, reg.Register(fakePluginWithAction{
			meta:   plugin.Meta{ID: "core", Name: "内置核心", Builtin: true},
			action: fakeAction{id: "log"},
		}))
	})
	ctx := context.Background()
	m := env.manager(t)
	_, err := env.mkt.InstallFromMarket(ctx, "foo", "1.0.0")
	require.NoError(t, err)
	// 直接种一条含「不可卸载内置插件 + 可卸载外部成员」的记录，验证单个失败不阻断其余成员。
	seed := []map[string]any{{
		"id": "with-builtin", "name": "含内置成员", "tier": "official",
		"members":     []map[string]any{{"id": "core"}, {"id": "foo"}},
		"installedAt": "2026-01-01T00:00:00Z",
	}}
	raw, err := json.Marshal(seed)
	require.NoError(t, err)
	require.NoError(t, env.settings.Set(ctx, "market.installed_bundles", string(raw)))

	res, err := m.RemoveInstalledBundle(ctx, "with-builtin", true)
	require.NoError(t, err)
	require.Len(t, res.Failed, 1, "内置插件卸载失败应作为失败项返回")
	require.Equal(t, "core", res.Failed[0].ID)
	require.NotEmpty(t, res.Failed[0].Error)
	var hasCore, hasFoo bool
	for _, it := range res.Plugins {
		if it.ID == "core" {
			hasCore = true
		}
		if it.ID == "foo" {
			hasFoo = true
		}
	}
	require.True(t, hasCore)
	require.False(t, hasFoo, "单个成员卸载失败不应阻断其它成员")
}

func TestImportedBundleRecordSurvivesSourceRemovalAndFailure(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "bark", "1.0.0", nil, nil)
	fx.addPlugin(t, "bilicomments", "1.0.0", nil, nil)
	var fail bool
	bundleSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"schemaVersion":1,"id":"combo","name":"导入组合","description":"说明","plugins":[{"id":"bark"},{"id":"bilicomments"}]}`))
	}))
	defer bundleSrv.Close()
	bundleURL := bundleSrv.URL + "/bundle.json"

	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	m := env.manager(t)
	item, err := m.ImportBundle(ctx, bundleURL)
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(item.ID, "imported:"), item.ID)
	require.True(t, strings.HasSuffix(item.ID, ":combo"), item.ID)
	itemID := item.ID
	require.True(t, item.SourceRemovable)

	_, err = m.AddInstalledBundle(ctx, item.ID)
	require.NoError(t, err)

	// 来源拉取失败但本地有安装记录：发现/已安装页仍以本地快照展示（可管理，且来源链接还可移除）。
	fail = true
	env.rebuildService(t) // 模拟重启：同一 DB / 设置 / 宿主重建服务，清掉导入解析的内存缓存。
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	got := findBundleMarketItem(items, itemID)
	require.NotNil(t, got)
	require.True(t, got.BundleInstalled)
	require.Equal(t, "local", got.Tier)
	require.Empty(t, got.Error, "有安装记录时来源失败不应变成加载失败占位")
	require.True(t, got.SourceRemovable, "导入链接还在时应仍可移除来源")
	require.Len(t, got.Plugins, 2)

	// 移除来源：来源链接消失，记录与本地快照保留，但不再显示移除来源。
	require.NoError(t, env.manager(t).RemoveImportedBundle(ctx, bundleURL))
	items, err = env.mkt.Market(ctx)
	require.NoError(t, err)
	got = findBundleMarketItem(items, itemID)
	require.NotNil(t, got, "移除来源后已安装记录仍应保留在列表里")
	require.True(t, got.BundleInstalled)
	require.Equal(t, "local", got.Tier)
	require.Empty(t, got.Source)
	require.False(t, got.SourceRemovable)
}

func TestMarket_DegradesToLocalBundlesWhenRegistryUnavailable(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "bark", "1.0.0", nil, nil)
	env := newPersistentBundleEnv(t, fx, nil)
	ctx := context.Background()
	require.NoError(t, env.settings.Set(ctx, "market.installed_bundles", `[{"id":"imported:old","name":"旧组合","tier":"official","source":"https://example.com/old.json","members":[{"id":"bark"}]}]`))

	fx.server.Close()
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	got := findBundleMarketItem(items, "imported:old")
	require.NotNil(t, got)
	require.Equal(t, "local", got.Tier)
	require.True(t, got.BundleInstalled)
	require.Len(t, got.Plugins, 1)

	// 没有任何本地记录的新实例：市场不可用仍应报错，保持原有错误语义。
	fx2 := newBundleMarketFixture(t)
	fx2.server.Close()
	env2 := newPersistentBundleEnv(t, fx2, nil)
	_, err = env2.mkt.Market(ctx)
	require.Error(t, err)
}

func TestSearchMarket_CommunityBundleInstallRecordAndSnapshotUpgrade(t *testing.T) {
	fx := newBundleMarketFixture(t)
	fx.addPlugin(t, "bark", "1.0.0", nil, nil)
	fx.addPlugin(t, "rsshub", "1.0.0", nil, nil)
	var rawMu sync.Mutex
	rawBody := `{"id":"starter","name":"社区组合","description":"社区发现的组合","author":"alice","plugins":[{"id":"bark"}]}`
	rawSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/community-raw/alice/demo/main/bundle.json" {
			rawMu.Lock()
			body := rawBody
			rawMu.Unlock()
			_, _ = w.Write([]byte(body))
			return
		}
		http.NotFound(w, r)
	}))
	defer rawSrv.Close()
	topic := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"items":[{"full_name":"alice/demo","name":"demo","description":"repo","html_url":"https://github.com/alice/demo","default_branch":"main"}]}`))
	}))
	defer topic.Close()

	env := newPersistentBundleEnv(t, fx, nil)
	env.topicURL = topic.URL + "/topics/krss-plugin"
	env.rawBase = rawSrv.URL + "/community-raw"
	env.rebuildService(t)
	ctx := context.Background()
	m := env.manager(t)

	results, err := env.mkt.SearchMarket(ctx, "社区组合")
	require.NoError(t, err)
	bundle := findBundleMarketItem(results, "alice/demo")
	require.NotNil(t, bundle)
	require.Equal(t, "bundle", bundle.Kind)
	require.Equal(t, "community", bundle.Tier)
	require.False(t, bundle.BundleInstalled)

	_, err = m.AddInstalledBundle(ctx, "alice/demo")
	require.NoError(t, err)
	results, err = env.mkt.SearchMarket(ctx, "社区组合")
	require.NoError(t, err)
	bundle = findBundleMarketItem(results, "alice/demo")
	require.NotNil(t, bundle)
	require.True(t, bundle.BundleInstalled, "安装社区包后搜索应带出已安装标记")
	require.Equal(t, "community", bundle.Tier)

	// 常规市场清单里也能看到已装社区包（本地快照），来源失败/不搜索时不会消失。
	items, err := env.mkt.Market(ctx)
	require.NoError(t, err)
	fallback := findBundleMarketItem(items, "alice/demo")
	require.NotNil(t, fallback)
	require.True(t, fallback.BundleInstalled)
	require.Equal(t, "local", fallback.Tier)

	// 社区源更新清单新增 rsshub + 重启清缓存：补装前 AddInstalledBundle 应刷新快照合并出 2 个成员。
	rawMu.Lock()
	rawBody = `{"id":"starter","name":"社区组合","description":"社区发现的组合","author":"alice","plugins":[{"id":"bark"},{"id":"rsshub"}]}`
	rawMu.Unlock()
	env.rebuildService(t)
	added, err := env.manager(t).AddInstalledBundle(ctx, "alice/demo")
	require.NoError(t, err)
	require.True(t, added.BundleInstalled)
	require.Len(t, added.Plugins, 2, "补装前应合入社区源新增成员")
	require.Equal(t, "rsshub", added.Plugins[1].ID)
}
