package service_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

// K0 · F3「升级播种（grandfather）」黑盒测试。
//
// 口径：默认关只针对标记之后新装/新发现的插件；老库第一次跑 K0 时照抄 manifest 当时声明的
// 内容播种一次（source=migration），存量插件行为不回退。播种严格等于声明：能力词逐个照抄、
// 域名逐条照抄（manifest 自己声明的 "*" 也照抄，不归并、不补 manifest 里没有的能力），
// 幂等、可延后、只做一次。
//
// 「存量」以 DB plugins 表的行为准（K0 首跑时快照进 plugin_grant_state），与磁盘上有没有包无关：
// legacy 迁移会在启动过程中才把插件装下来，快照之后才出现的行一律算「新装」，默认全关。

// pluginNetRequester handler 用类型断言取的那两条能力（不往 PluginService 接口上挂）。
type pluginNetRequester interface {
	PluginNet(ctx context.Context, pluginID string, req service.PluginNetRequest) (service.PluginNetResponse, error)
	PluginNetAudit(pluginID string, limit int) []service.PluginNetAuditEntry
}

// legacySpec 一个装在磁盘上的外部插件声明。
type legacySpec struct {
	id          string
	permissions []string
	hosts       []string
	autostart   bool
}

type grantsFixture struct {
	dir      string
	bin      string
	reg      *plugin.Registry
	repo     *fakePluginRepo
	settings *settingsStub
	grants   repository.PluginGrantRepository
	host     *service.PluginHost
	svc      service.PluginService
}

func newGrantsFixture(t *testing.T) *grantsFixture {
	t.Helper()
	db := testutil.NewTestDB(t)
	t.Cleanup(func() { _ = db.Close() })
	return &grantsFixture{
		dir:      shortTempDir(t),
		bin:      pluginsrvBinary(t),
		reg:      plugin.NewRegistry(),
		repo:     newFakePluginRepo(),
		settings: newSettingsStub(),
		grants:   repository.NewPluginGrantRepository(db),
	}
}

// boot 起一套宿主 + service。重启 = 再 boot 一次：共用同一份「库」（repo / settings / grants / 磁盘目录）。
func (f *grantsFixture) boot(t *testing.T) {
	t.Helper()
	f.host = newTestHost(t, f.dir, f.reg, f.repo)
	f.svc = service.NewPluginService(f.reg, f.repo, f.settings,
		service.WithPluginHost(f.host),
		service.WithPluginGrantRepo(f.grants))
}

func (f *grantsFixture) install(t *testing.T, spec legacySpec) {
	t.Helper()
	dir := filepath.Join(f.dir, spec.id)
	require.NoError(t, os.MkdirAll(dir, 0o755))
	raw, err := os.ReadFile(f.bin)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, spec.id), raw, 0o755))
	manifest := map[string]any{
		"id": spec.id, "name": spec.id, "version": "0.0.1", "transport": "http",
		"entrypoint": "./" + spec.id, "autostart": spec.autostart,
	}
	if len(spec.permissions) > 0 {
		manifest["permissions"] = spec.permissions
	}
	if len(spec.hosts) > 0 {
		manifest["network"] = map[string]any{"hosts": spec.hosts}
	}
	body, err := json.Marshal(manifest)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "plugin.json"), body, 0o644))
}

// preExisting 模拟「升级前就装着」：K0 之前的宿主在第一次发现插件时就把它的启停位落库了，
// 所以老库里一定有这些行。必须在 boot 之前调用 —— 快照在构造函数里落下（见 snapshotLegacyPlugins）。
func (f *grantsFixture) preExisting(t *testing.T, ids ...string) {
	t.Helper()
	for _, id := range ids {
		require.NoError(t, f.repo.Upsert(context.Background(), id, false))
	}
}

// grantsSvc 授权与能力的可选接口（handler 也是这样用类型断言取的）。
func (f *grantsFixture) grantsSvc(t *testing.T) service.PluginGrantsService {
	t.Helper()
	svc, ok := f.svc.(service.PluginGrantsService)
	require.True(t, ok)
	return svc
}

// enable 用户在插件页把插件打开（外部插件被发现时默认是关着的，等用户启用）。
func (f *grantsFixture) enable(t *testing.T, id string) {
	t.Helper()
	_, err := f.svc.SetEnabled(context.Background(), id, true)
	require.NoError(t, err)
	waitUntil(t, 5*time.Second, "插件进程就绪并注册："+id, func() bool {
		_, ok := f.reg.Meta(id)
		return ok
	})
}

// net 代抓一次 http://127.0.0.1/x。授权门在 SSRF 检查**之前**：
// 拿到 ErrPluginNetBlocked = 过了门（下一步才轮到私网地址被拒）；拿到授权类错误 = 被门挡住。
// 这样离线、确定性地就能判「门过没过」。
func (f *grantsFixture) net(t *testing.T, id string) error {
	t.Helper()
	requester, ok := f.svc.(pluginNetRequester)
	require.True(t, ok)
	_, err := requester.PluginNet(context.Background(), id, service.PluginNetRequest{URL: "http://127.0.0.1/x"})
	return err
}

func sourceKey(kind, value string) string { return kind + ":" + value }

func hasHost(hosts []string, want string) bool {
	for _, host := range hosts {
		if host == want {
			return true
		}
	}
	return false
}

// sevenLegacy 模拟升级前就装着的 7 个插件（与官方市场那 7 个包同量级），各自声明不同的能力与域名。
// 其中 legacy-bark 的实例地址由用户填（manifest 只能声明 "*"），照抄 "*" 才能保证行为零变化。
func sevenLegacy() []legacySpec {
	return []legacySpec{
		{id: "legacy-comments", permissions: []string{"entries:read", "network", "data"}, hosts: []string{"127.0.0.1", "api.example.org"}, autostart: true},
		{id: "legacy-bark", permissions: []string{"entries:read", "network"}, hosts: []string{"*"}},
		{id: "legacy-read", permissions: []string{"entries:read"}},
		{id: "legacy-feeds", permissions: []string{"feeds:read", "feeds:write"}},
		{id: "legacy-ui", permissions: []string{"ui:custom"}},
		{id: "legacy-export", permissions: []string{"export", "entries:full"}},
		{id: "legacy-filters", permissions: []string{"filters:read", "network"}, hosts: []string{"127.0.0.1", "127.0.0.2"}},
	}
}

// ① 未播种的库（模拟升级）→ 首次 Catalog 后 7 个存量插件能力齐备，行为与播种前一致。
func TestPluginGrants_升级播种后存量插件能力齐备(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	specs := sevenLegacy()
	for _, spec := range specs {
		f.install(t, spec)
		f.preExisting(t, spec.id)
	}
	f.boot(t)

	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	for _, spec := range specs {
		grants, err := f.grantsSvc(t).PluginGrants(ctx, spec.id)
		require.NoError(t, err, spec.id)
		require.True(t, grants.Seeded, spec.id)
		require.False(t, grants.Builtin, spec.id)
		// 播种范围严格等于 manifest 当时声明的：不多不少。
		require.ElementsMatch(t, spec.permissions, grants.Declared, spec.id)
		require.ElementsMatch(t, spec.permissions, grants.Granted, spec.id)
		require.ElementsMatch(t, spec.hosts, grants.HostsGranted, spec.id)
		for _, perm := range spec.permissions {
			require.Equal(t, repository.PluginGrantSourceMigration, grants.Sources[sourceKey(repository.PluginGrantKindCapability, perm)], spec.id)
		}
		for _, host := range spec.hosts {
			require.Equal(t, repository.PluginGrantSourceMigration, grants.Sources[sourceKey(repository.PluginGrantKindHost, host)], spec.id)
		}
		// 没声明通配的插件：不因为「同插件别的域名授权了」而被顺带放行（不归并成通配）；
		// 声明了 "*" 的存量插件照抄 "*"（它自己声明的，不算放大）。
		for _, host := range grants.HostsGranted {
			if !hasHost(spec.hosts, "*") {
				require.NotContains(t, host, "*", spec.id)
			}
		}
	}

	// 行为与播种前一致：代抓过了授权门（普通域名与通配各验一个）。
	f.enable(t, "legacy-comments")
	err = f.net(t, "legacy-comments")
	require.ErrorIs(t, err, service.ErrPluginNetBlocked)
	require.NotErrorIs(t, err, service.ErrPluginHostNotGranted)
	require.NotErrorIs(t, err, service.ErrPluginCapabilityNotGranted)
	f.enable(t, "legacy-bark")
	err = f.net(t, "legacy-bark")
	require.ErrorIs(t, err, service.ErrPluginNetBlocked)
	require.NotErrorIs(t, err, service.ErrPluginHostNotGranted)
}

// ② 已播种的库 → 新装/新发现的插件默认全关，能力词与域名都要在插件页逐条启用。
func TestPluginGrants_播种后新装的插件默认全关(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-read", permissions: []string{"entries:read"}})
	f.preExisting(t, "legacy-read")
	f.boot(t)
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	// 标记之后才装进来的。
	f.install(t, legacySpec{id: "fresh", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}, autostart: true})
	_, err = f.svc.Catalog(ctx)
	require.NoError(t, err)

	grants, err := f.grantsSvc(t).PluginGrants(ctx, "fresh")
	require.NoError(t, err)
	require.True(t, grants.Seeded)
	require.ElementsMatch(t, []string{"entries:read", "network"}, grants.Declared)
	require.Empty(t, grants.Granted, "新装插件默认一个能力都不给")
	require.Empty(t, grants.HostsGranted, "新装插件默认一个域名都不给")
	require.Empty(t, grants.Sources)

	// 没授权：代抓被门挡住（能力词没授）。
	f.enable(t, "fresh")
	err = f.net(t, "fresh")
	require.ErrorIs(t, err, service.ErrPluginCapabilityNotGranted)

	// 只授能力词、不授域名：仍然被挡（逐域名授权）。
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"network"}, nil, "dev")
	require.NoError(t, err)
	err = f.net(t, "fresh")
	require.ErrorIs(t, err, service.ErrPluginHostNotGranted)

	// 声明之外的域名 / 能力词：不许放大（400）。
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"network"}, []string{"evil.example"}, "dev")
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"export"}, nil, "dev")
	require.ErrorIs(t, err, service.ErrInvalid)

	// 逐条启用之后：过门。
	grants, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"entries:read", "network"}, []string{"127.0.0.1"}, "dev")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"entries:read", "network"}, grants.Granted)
	require.Equal(t, []string{"127.0.0.1"}, grants.HostsGranted)
	require.Equal(t, repository.PluginGrantSourceUser, grants.Sources[sourceKey(repository.PluginGrantKindCapability, "network")])
	require.Equal(t, repository.PluginGrantSourceUser, grants.Sources[sourceKey(repository.PluginGrantKindHost, "127.0.0.1")])
	err = f.net(t, "fresh")
	require.ErrorIs(t, err, service.ErrPluginNetBlocked)
}

// ③ 用户关掉某存量插件的一个能力后重启 → 仍是关的（播种只做一次，不覆盖用户后来的改动）。
func TestPluginGrants_用户关掉能力后重启仍关着(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-comments", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}, autostart: true})
	f.preExisting(t, "legacy-comments")
	f.boot(t)
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	grants, err := f.grantsSvc(t).PluginGrants(ctx, "legacy-comments")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"entries:read", "network"}, grants.Granted)
	f.enable(t, "legacy-comments")

	// 用户在插件页关掉 network。
	grants, err = f.grantsSvc(t).SetPluginGrants(ctx, "legacy-comments", []string{"entries:read"}, []string{"127.0.0.1"}, "dev")
	require.NoError(t, err)
	require.Equal(t, []string{"entries:read"}, grants.Granted)
	require.Equal(t, []string{"127.0.0.1"}, grants.HostsGranted)
	require.NotContains(t, grants.Sources, sourceKey(repository.PluginGrantKindCapability, "network"))
	// 剩下的行记成 user：「用户明确管过」，将来才分得清从没管过和明确授过权。
	require.Equal(t, repository.PluginGrantSourceUser, grants.Sources[sourceKey(repository.PluginGrantKindCapability, "entries:read")])
	require.Equal(t, repository.PluginGrantSourceUser, grants.Sources[sourceKey(repository.PluginGrantKindHost, "127.0.0.1")])

	// 重启：新的宿主 + 新的 service，同一份库（启用位也在库里，所以进程会被重新拉起）。
	f.host.Stop()
	f.boot(t)
	_, err = f.svc.Catalog(ctx)
	require.NoError(t, err)
	waitUntil(t, 5*time.Second, "重启后插件进程就绪", func() bool {
		_, ok := f.reg.Meta("legacy-comments")
		return ok
	})

	grants, err = f.grantsSvc(t).PluginGrants(ctx, "legacy-comments")
	require.NoError(t, err)
	require.Equal(t, []string{"entries:read"}, grants.Granted, "重启不能把用户关掉的能力重新播种打开")
	require.Equal(t, []string{"127.0.0.1"}, grants.HostsGranted)
	require.NotContains(t, grants.Sources, sourceKey(repository.PluginGrantKindCapability, "network"))

	err = f.net(t, "legacy-comments")
	require.ErrorIs(t, err, service.ErrPluginCapabilityNotGranted)

	// 再重启一次也一样（幂等）。
	f.host.Stop()
	f.boot(t)
	_, err = f.svc.Catalog(ctx)
	require.NoError(t, err)
	grants, err = f.grantsSvc(t).PluginGrants(ctx, "legacy-comments")
	require.NoError(t, err)
	require.Equal(t, []string{"entries:read"}, grants.Granted)
	rows, err := f.grants.ListAll(ctx)
	require.NoError(t, err)
	require.Len(t, rows, 2, "重复启动不重复播种")
}

// ④ 播种只授 manifest 声明的：没声明的能力词一个都不给（不放大）。
func TestPluginGrants_播种不补声明之外的能力(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-net", permissions: []string{"network"}, hosts: []string{"127.0.0.1"}})
	f.preExisting(t, "legacy-net")
	f.boot(t)
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	grants, err := f.grantsSvc(t).PluginGrants(ctx, "legacy-net")
	require.NoError(t, err)
	require.Equal(t, []string{"network"}, grants.Granted)
	require.Equal(t, []string{"127.0.0.1"}, grants.HostsGranted)
	require.Len(t, grants.Sources, 2)
	require.ElementsMatch(t, plugin.PermissionWords(), grants.Capabilities, "插件页要能逐条列出宿主能力词表")
}

// ⑤ 没接授权仓储（老测试 / 纯内置部署）：退回「声明即放行」，行为零变化。
func TestPluginGrants_没接授权仓储时声明即放行(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-net", permissions: []string{"network"}, hosts: []string{"127.0.0.1"}, autostart: true})
	f.host = newTestHost(t, f.dir, f.reg, f.repo)
	f.svc = service.NewPluginService(f.reg, f.repo, f.settings, service.WithPluginHost(f.host))
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	f.enable(t, "legacy-net")
	requester, ok := f.svc.(pluginNetRequester)
	require.True(t, ok)
	_, err = requester.PluginNet(ctx, "legacy-net", service.PluginNetRequest{URL: "http://127.0.0.1/x"})
	require.ErrorIs(t, err, service.ErrPluginNetBlocked)
}

// ⑥ 升级时目录里多出来的新插件（库里没有行）：和存量插件同一次启动被发现，也不播种。
// 它与「标记之后新装」是同一侧，默认全关 —— 示例插件「订阅源健康检查」在真机上就是这个情形。
func TestPluginGrants_升级同一次启动里新发现的插件不播种(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-read", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}})
	f.preExisting(t, "legacy-read")
	// 目录里有、库里没有：升级过程中刚丢进来的新插件。
	f.install(t, legacySpec{id: "fresh", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}, autostart: true})
	f.boot(t)
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	legacy, err := f.grantsSvc(t).PluginGrants(ctx, "legacy-read")
	require.NoError(t, err)
	require.True(t, legacy.Seeded)
	require.ElementsMatch(t, []string{"entries:read", "network"}, legacy.Granted, "存量插件照抄声明")
	require.Equal(t, []string{"127.0.0.1"}, legacy.HostsGranted)

	fresh, err := f.grantsSvc(t).PluginGrants(ctx, "fresh")
	require.NoError(t, err)
	require.True(t, fresh.Seeded, "标记键已经写了（这一批里它不算存量）")
	require.ElementsMatch(t, []string{"entries:read", "network"}, fresh.Declared, "声明照常列出来，等用户逐条启用")
	require.Empty(t, fresh.Granted, "同一次启动里新发现的插件不播种")
	require.Empty(t, fresh.HostsGranted)
	require.Empty(t, fresh.Sources)

	// 没授权就是没授权：代抓被门挡住（这是「未授权 → error 三态」的接口侧证据）。
	f.enable(t, "fresh")
	err = f.net(t, "fresh")
	require.ErrorIs(t, err, service.ErrPluginCapabilityNotGranted)
}

// ⑦ 存量插件的包晚于首次检查才落盘（legacy 迁移在启动过程中才把它装下来）→ 下一次检查补播种；
// 用户在插件页保存过一次（哪怕保存成空集）→ 永不再播种。
func TestPluginGrants_存量插件的包晚落盘时补播种(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.preExisting(t, "late-landing", "user-handled")
	f.boot(t)

	// 第一次检查：库里是存量行，但包还没落盘 —— 一个都播不了，继续挂起。
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)
	rows, err := f.grants.ListAll(ctx)
	require.NoError(t, err)
	require.Empty(t, rows, "manifest 还没出现，无从照抄")

	// 用户先在插件页把 user-handled 的授权保存成空集（一条都不给）。
	f.install(t, legacySpec{id: "user-handled", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}})
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "user-handled", nil, nil, "dev")
	require.NoError(t, err)

	// 包落盘了。
	f.install(t, legacySpec{id: "late-landing", permissions: []string{"entries:read", "network"}, hosts: []string{"127.0.0.1"}, autostart: true})
	time.Sleep(600 * time.Millisecond) // 挂起重试有限频（500ms）
	_, err = f.svc.Catalog(ctx)
	require.NoError(t, err)

	late, err := f.grantsSvc(t).PluginGrants(ctx, "late-landing")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"entries:read", "network"}, late.Granted, "包落盘后的下一次检查补播种")
	require.Equal(t, []string{"127.0.0.1"}, late.HostsGranted)
	require.Equal(t, repository.PluginGrantSourceMigration, late.Sources[sourceKey(repository.PluginGrantKindCapability, "network")])

	handled, err := f.grantsSvc(t).PluginGrants(ctx, "user-handled")
	require.NoError(t, err)
	require.Empty(t, handled.Granted, "用户保存过（哪怕空集）就永不再播种")
	require.Empty(t, handled.HostsGranted)
}

// ⑧ 通配域名的口径：存量插件声明的 "*" 播种后原样保留（保存时带着它不算新放行）；
// 标记之后新装的插件声明 "*" 也不给一键放行通配，只能逐个具体域名授权。
func TestPluginGrants_通配域名不许一键放行(t *testing.T) {
	ctx := context.Background()
	f := newGrantsFixture(t)
	f.install(t, legacySpec{id: "legacy-bark", permissions: []string{"network"}, hosts: []string{"*"}})
	f.preExisting(t, "legacy-bark")
	f.boot(t)
	_, err := f.svc.Catalog(ctx)
	require.NoError(t, err)

	// 存量：播种了 "*"，用户在插件页保存时原样留着不算新放行。
	grants, err := f.grantsSvc(t).SetPluginGrants(ctx, "legacy-bark", []string{"network"}, []string{"*"}, "dev")
	require.NoError(t, err)
	require.Equal(t, []string{"*"}, grants.HostsGranted)

	// 新装：同样声明 "*"，但一条都没授。
	f.install(t, legacySpec{id: "fresh", permissions: []string{"network"}, hosts: []string{"*"}, autostart: true})
	_, err = f.svc.Catalog(ctx)
	require.NoError(t, err)
	grants, err = f.grantsSvc(t).PluginGrants(ctx, "fresh")
	require.NoError(t, err)
	require.Empty(t, grants.HostsGranted)

	// 一键放行通配：400。
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"network"}, []string{"*"}, "dev")
	require.ErrorIs(t, err, service.ErrInvalid)
	_, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"network"}, []string{"*.example.org"}, "dev")
	require.ErrorIs(t, err, service.ErrInvalid)

	// 逐个具体域名：可以。
	grants, err = f.grantsSvc(t).SetPluginGrants(ctx, "fresh", []string{"network"}, []string{"api.example.org"}, "dev")
	require.NoError(t, err)
	require.Equal(t, []string{"api.example.org"}, grants.HostsGranted)
	f.enable(t, "fresh")
	err = f.net(t, "fresh")
	require.ErrorIs(t, err, service.ErrPluginHostNotGranted, "授了 api.example.org 不等于放行 127.0.0.1")
}
