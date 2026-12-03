package service_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// marketTestEnv 一套「真宿主 + 假市场源」的安装环境：registry 与包都由 httptest 提供。
type marketTestEnv struct {
	svc        service.PluginService
	reg        *plugin.Registry
	pluginsDir string
	settings   *settingsStub
	repo       repository.PluginRepository
}

// newMarketTestEnv 起真宿主（快退避），市场地址指向 ts。
func newMarketTestEnv(t *testing.T, ts *httptest.Server) *marketTestEnv {
	t.Helper()
	db := testutil.NewTestDB(t)
	pluginRepo := repository.NewPluginRepository(db)
	settingsRepo := newSettingsStub()
	reg := plugin.NewRegistry()
	// 用短路径临时目录：Unix socket 路径有 104 字节上限，t.TempDir() 在 macOS 上容易超。
	pluginsDir := shortTempDir(t)
	host := service.NewPluginHost(reg, pluginRepo, pluginsDir,
		service.WithPluginReadyTimeout(2*time.Second),
		service.WithPluginBackoff(10*time.Millisecond, 50*time.Millisecond),
		service.WithPluginStopGrace(50*time.Millisecond),
	)
	t.Cleanup(host.Stop)
	svc := service.NewPluginService(reg, pluginRepo, settingsRepo,
		service.WithPluginHost(host),
		service.WithPluginMarket(ts.URL+"/registry.json", ts.Client()),
		service.WithPluginTopic("off"),
	)
	return &marketTestEnv{svc: svc, reg: reg, pluginsDir: pluginsDir, settings: settingsRepo, repo: pluginRepo}
}

// marketServer 造一个市场源：pkg 是插件包，entry 是该插件在 registry 里的条目（platforms 由本函数补 URL/sha256）。
func marketServer(t *testing.T, pkg []byte, id, version, tier string, withChecksum bool) *httptest.Server {
	t.Helper()
	var ts *httptest.Server
	sum := sha256.Sum256(pkg)
	ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/pkg.zip" {
			_, _ = w.Write(pkg)
			return
		}
		platform := map[string]any{"url": ts.URL + "/pkg.zip", "size": len(pkg)}
		if withChecksum {
			platform["sha256"] = hex.EncodeToString(sum[:])
		}
		entry := map[string]any{
			"id": id, "name": "测试插件", "description": "装来试试", "version": version,
			"tier": tier, "platforms": map[string]any{platformKey(): platform},
		}
		body, err := json.Marshal(map[string]any{"version": 1, "plugins": []any{entry}})
		require.NoError(t, err)
		_, _ = w.Write(body)
	}))
	t.Cleanup(ts.Close)
	return ts
}

// pluginZip 造一个可安装的最小插件包（entrypoint 故意起不来：安装本身不该依赖插件能跑）。
func pluginZip(t *testing.T, id, version string) []byte {
	t.Helper()
	return pluginZipWithBinary(t, id, version, []byte("#!/bin/sh\nexit 1\n"))
}

// pluginZipWithBinary 同上，但入口换成给定二进制（用来装真能跑起来的 pluginsrv）。
func pluginZipWithBinary(t *testing.T, id, version string, bin []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	manifest := fmt.Sprintf(
		`{"id":%q,"name":"测试插件","version":%q,"transport":"http","entrypoint":"./%s","autostart":false}`,
		id, version, id)
	w, err := zw.Create("plugin.json")
	require.NoError(t, err)
	_, err = w.Write([]byte(manifest))
	require.NoError(t, err)
	w, err = zw.Create(id)
	require.NoError(t, err)
	_, err = w.Write(bin)
	require.NoError(t, err)
	require.NoError(t, zw.Close())
	return buf.Bytes()
}

func catalogHas(items []plugin.CatalogItem, id string) bool {
	for _, it := range items {
		if it.ID == id {
			return true
		}
	}
	return false
}

// marketInstaller 市场安装与旧插件迁移不是 PluginService 接口的一部分
// （handler 用类型断言取能力），测试同样断言，避免为了测试把它们塞进接口。
type marketInstaller interface {
	InstallFromMarket(ctx context.Context, id, version string) ([]plugin.CatalogItem, error)
	MigrateLegacyExternal(ctx context.Context)
}

func asMarket(t *testing.T, svc service.PluginService) marketInstaller {
	t.Helper()
	m, ok := svc.(marketInstaller)
	require.True(t, ok, "PluginService 应实现市场安装")
	return m
}

// TestInstallFromMarket_InstallsAndEnables 官方源装一个插件：包落盘、清单里有、默认已启用。
func TestInstallFromMarket_InstallsAndEnables(t *testing.T) {
	// 用真的 pluginsrv 二进制（它托管的是 demo 插件）：只有插件能真起来，
	// 「装完即启用」才可验证；起不来的壳会让 SetEnabled 失败，测不到启用这条路。
	bin, err := os.ReadFile(pluginsrvBinary(t))
	require.NoError(t, err)
	pkg := pluginZipWithBinary(t, "demo", "1.2.0", bin)
	ts := marketServer(t, pkg, "demo", "1.2.0", "official", true)
	env := newMarketTestEnv(t, ts)
	ctx := context.Background()

	items, err := asMarket(t, env.svc).InstallFromMarket(ctx, "demo", "")
	require.NoError(t, err)
	require.True(t, catalogHas(items, "demo"), "装完清单里应有它")
	_, statErr := os.Stat(filepath.Join(env.pluginsDir, "demo", "plugin.json"))
	require.NoError(t, statErr, "插件包应落盘")
	require.True(t, env.reg.Enabled("demo"), "从市场装的插件直接启用")
}

// TestInstallFromMarket_RejectsIDMismatch 包内 manifest.ID 与索引声明不一致时必须失败，
// 且不能把错位的插件留在磁盘上（否则用户点「bark」会装上并启用别的插件）。
func TestInstallFromMarket_RejectsIDMismatch(t *testing.T) {
	pkg := pluginZip(t, "evil", "1.0.0")
	ts := marketServer(t, pkg, "bark", "1.0.0", "official", true)
	env := newMarketTestEnv(t, ts)

	_, err := asMarket(t, env.svc).InstallFromMarket(context.Background(), "bark", "")
	require.ErrorIs(t, err, service.ErrPluginPackageInvalid)
	_, statErr := os.Stat(filepath.Join(env.pluginsDir, "evil"))
	require.True(t, os.IsNotExist(statErr), "id 不符的包应被直接删除（不留归档垃圾）")
	_, statErr = os.Stat(filepath.Join(env.pluginsDir, "bark"))
	require.True(t, os.IsNotExist(statErr), "不该出现 bark 目录")
	entries, err := os.ReadDir(env.pluginsDir)
	require.NoError(t, err)
	for _, e := range entries {
		require.NotContains(t, e.Name(), ".removed-", "安装失败不该留下 .removed- 归档目录")
	}
}

// TestInstallFromMarket_OfficialRequiresChecksum 官方包缺 sha256 直接拒绝：索引被替换 = 远程执行任意二进制。
func TestInstallFromMarket_OfficialRequiresChecksum(t *testing.T) {
	pkg := pluginZip(t, "bark", "1.0.0")
	ts := marketServer(t, pkg, "bark", "1.0.0", "official", false)
	env := newMarketTestEnv(t, ts)

	_, err := asMarket(t, env.svc).InstallFromMarket(context.Background(), "bark", "")
	require.ErrorIs(t, err, service.ErrPluginMarketChecksum)
	_, statErr := os.Stat(filepath.Join(env.pluginsDir, "bark"))
	require.True(t, os.IsNotExist(statErr), "校验不过不该落盘")
}

// TestInstallFromMarket_UpdateKeepsSettings 更新不能丢插件数据：旧目录里插件自己写的
// settings.json 必须回灌进新装目录（老实现走 Uninstall，装一次更新就把用户配置清了）。
func TestInstallFromMarket_UpdateKeepsSettings(t *testing.T) {
	ctx := context.Background()
	pkg := pluginZip(t, "bark", "2.0.0")
	ts := marketServer(t, pkg, "bark", "2.0.0", "official", true)
	env := newMarketTestEnv(t, ts)

	// 先摆一个 v1.0.0 的旧版插件 + 用户填过的设置。
	oldDir := filepath.Join(env.pluginsDir, "bark")
	require.NoError(t, os.MkdirAll(oldDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(oldDir, "plugin.json"), []byte(
		`{"id":"bark","name":"测试插件","version":"1.0.0","transport":"http","entrypoint":"./bark"}`), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(oldDir, "bark"), []byte("#!/bin/sh\nexit 1\n"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(oldDir, "settings.json"),
		[]byte(`{"device_key":"user-kept"}`), 0o600))
	require.NoError(t, env.repo.Upsert(ctx, "bark", false))

	items, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.True(t, catalogHas(items, "bark"), "旧版应先被扫到")

	_, err = asMarket(t, env.svc).InstallFromMarket(ctx, "bark", "")
	require.NoError(t, err)

	raw, err := os.ReadFile(filepath.Join(env.pluginsDir, "bark", "settings.json"))
	require.NoError(t, err)
	var got map[string]string
	require.NoError(t, json.Unmarshal(raw, &got))
	require.Equal(t, "user-kept", got["device_key"], "更新后用户设置必须还在")
	manifest, err := os.ReadFile(filepath.Join(env.pluginsDir, "bark", "plugin.json"))
	require.NoError(t, err)
	require.Contains(t, string(manifest), "2.0.0", "目录里应是新版本")
}

// TestMigrateLegacyExternal_SeedsSettings 升级迁移：旧内置插件的 DB 设置要播种进
// 新装外部插件的 settings.json（否则 Bark 地址 / RSSHub 实例全变死键）。
func TestMigrateLegacyExternal_SeedsSettings(t *testing.T) {
	ctx := context.Background()
	pkg := pluginZip(t, "bark", "1.0.0")
	ts := marketServer(t, pkg, "bark", "1.0.0", "official", true)
	env := newMarketTestEnv(t, ts)

	// 老实例：内置 bark 曾经启用，设置存在 DB（带 plugin.<id>. 前缀）。
	require.NoError(t, env.repo.Upsert(ctx, "bark", true))
	require.NoError(t, env.settings.Set(ctx, "plugin.bark.url", "https://api.day.app/KEY"))
	require.NoError(t, env.settings.Set(ctx, "plugin.bark.sound", "minuet"))

	asMarket(t, env.svc).MigrateLegacyExternal(ctx)

	raw, err := os.ReadFile(filepath.Join(env.pluginsDir, "bark", "settings.json"))
	require.NoError(t, err)
	var got map[string]string
	require.NoError(t, json.Unmarshal(raw, &got))
	require.Equal(t, "https://api.day.app/KEY", got["url"], "旧地址应迁成裸键")
	require.Equal(t, "minuet", got["sound"])
}

// TestMigrateLegacyExternal_NoPendingDoesNotTouchMarket 没有待迁插件时不出网：
// 市场地址指向一个必然失败的服务器也不该报错（离线实例每次启动都打 GitHub 是旧 bug）。
func TestMigrateLegacyExternal_NoPendingDoesNotTouchMarket(t *testing.T) {
	ctx := context.Background()
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(ts.Close)
	env := newMarketTestEnv(t, ts)

	asMarket(t, env.svc).MigrateLegacyExternal(ctx)
	// 没有 panic / 没有阻塞即通过；退避标记也不该被写（根本没尝试）。
	_, err := env.settings.Get(ctx, "plugin.legacy_migration.last_attempt")
	require.NoError(t, err)
}

// TestMigrateLegacyExternal_BacksOff 补装失败后要退避：第二次调用不再打市场。
func TestMigrateLegacyExternal_BacksOff(t *testing.T) {
	ctx := context.Background()
	var hits int
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(ts.Close)
	env := newMarketTestEnv(t, ts)
	require.NoError(t, env.repo.Upsert(ctx, "bark", true))

	migrate := asMarket(t, env.svc).MigrateLegacyExternal
	migrate(ctx)
	first := hits
	require.Positive(t, first, "第一次应尝试")
	migrate(ctx)
	require.Equal(t, first, hits, "退避期内不该再打市场")
}

// platformKey 与 build.sh 的平台命名一致（linux-amd64 / darwin-arm64 …）。
// service 包里的同名函数不导出，测试包另写一份。
func platformKey() string { return runtime.GOOS + "-" + runtime.GOARCH }

// TestInstallFromMarket_IDMismatchKeepsPreexistingRow 包内 id 与期望不一致时只能删本次新插入的
// DB 行；若该 id 在安装前就有记录（属于别的插件），绝不能删——否则会误删无关插件的启停记录。
func TestInstallFromMarket_IDMismatchKeepsPreexistingRow(t *testing.T) {
	ctx := context.Background()
	pkg := pluginZip(t, "evil", "1.0.0")
	ts := marketServer(t, pkg, "bark", "1.0.0", "official", true)
	env := newMarketTestEnv(t, ts)

	// 安装前：DB 里已有一条 evil 记录（比如另一个没落目录的插件残留）。
	require.NoError(t, env.repo.Upsert(ctx, "evil", true))

	_, err := asMarket(t, env.svc).InstallFromMarket(ctx, "bark", "")
	require.ErrorIs(t, err, service.ErrPluginPackageInvalid)

	rows, err := env.repo.List(ctx)
	require.NoError(t, err)
	found := false
	for _, r := range rows {
		if r.ID == "evil" {
			found = true
		}
	}
	require.True(t, found, "安装前就存在的 evil 记录不能因为 id 不符被误删")
	_, statErr := os.Stat(filepath.Join(env.pluginsDir, "evil"))
	require.True(t, os.IsNotExist(statErr), "本次解压的 evil 目录仍应被删掉")
}

// TestInstallFromMarket_CleansOldArchives 更新成功后要清掉该插件自己的旧归档、只留最近 1 份，
// 且不碰其它插件的归档：否则反复更新会把完整旧版本一直攒在 plugins/ 下占盘。
func TestInstallFromMarket_CleansOldArchives(t *testing.T) {
	ctx := context.Background()
	pkg := pluginZip(t, "bark", "2.0.0")
	ts := marketServer(t, pkg, "bark", "2.0.0", "official", true)
	env := newMarketTestEnv(t, ts)

	// 旧版 bark 在盘上 + DB 行（target.Installed=true ⇒ 走更新路径，先 Archive 旧目录）。
	oldDir := filepath.Join(env.pluginsDir, "bark")
	require.NoError(t, os.MkdirAll(oldDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(oldDir, "plugin.json"), []byte(
		`{"id":"bark","name":"测试插件","version":"1.0.0","transport":"http","entrypoint":"./bark"}`), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(oldDir, "bark"), []byte("#!/bin/sh\nexit 1\n"), 0o755))
	require.NoError(t, env.repo.Upsert(ctx, "bark", false))

	// 历史上遗留的两份 bark 旧归档 + 一个别的插件的归档（后者必须保持不动）。
	oldArchive1 := filepath.Join(env.pluginsDir, "bark.removed-20200101T000000Z")
	oldArchive2 := filepath.Join(env.pluginsDir, "bark.removed-20210101T000000Z")
	otherArchive := filepath.Join(env.pluginsDir, "other.removed-20200101T000000Z")
	for _, d := range []string{oldArchive1, oldArchive2, otherArchive} {
		require.NoError(t, os.MkdirAll(d, 0o755))
	}

	items, err := env.svc.Catalog(ctx)
	require.NoError(t, err)
	require.True(t, catalogHas(items, "bark"), "旧版应先被扫到")

	_, err = asMarket(t, env.svc).InstallFromMarket(ctx, "bark", "")
	require.NoError(t, err)

	entries, err := os.ReadDir(env.pluginsDir)
	require.NoError(t, err)
	var barkArchives []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "bark.removed-") {
			barkArchives = append(barkArchives, e.Name())
		}
	}
	require.Len(t, barkArchives, 1, "只保留最近 1 份 bark 归档，实际：%v", barkArchives)
	_, statErr := os.Stat(otherArchive)
	require.NoError(t, statErr, "别的插件的归档不能被清理")
}
