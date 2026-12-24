package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/pkg/logger"
)

// K0 · F3：能力注册表 + 声明不等于授权。
//
// manifest 里的 permissions / network.hosts 只是**申请**；能不能用看 plugin_grants 表（迁移 51）：
//   - 能力词（kind=capability）：按宿主设施命名（entries:read / network / theme.write …），逐个授权；
//   - 域名（kind=host）：逐域名授权，不许把具体域名归并成通配。
//
// 「默认关」只针对标记之后新装/新发现的插件；老库第一次跑 K0 时由 ensurePluginGrantsSeeded
// 照抄 manifest 当时声明的内容播种一次（source=migration），保证存量插件行为不回退。

// pluginGrantsSeededKey 升级播种的标记键（settings 表）。写了它就不再播种：
// 重复启动不重复播种，更不会把用户后来在插件页关掉的能力重新打开。
const pluginGrantsSeededKey = "plugin.grants.seeded"

var (
	// ErrPluginCapabilityNotGranted 插件声明了这个能力，但用户没授权（403）。
	ErrPluginCapabilityNotGranted = errors.New("插件未获授权该能力")
	// ErrPluginHostNotGranted 插件声明了这个域名，但用户没授权（403）。
	ErrPluginHostNotGranted = errors.New("插件未获授权访问该域名")
	// ErrPluginCapabilityUnknown 插件没有注册这个能力（404）。
	ErrPluginCapabilityUnknown = errors.New("插件没有这个能力")
)

// PluginGrants 一个插件的「声明 vs 已授权」对照（插件页逐条开关的数据源）。
type PluginGrants struct {
	PluginID string `json:"pluginId"`
	// Builtin 内置插件随二进制分发，视为已授予其声明的全部能力（不做逐条授权）。
	Builtin bool `json:"builtin"`
	// Seeded 这个库是否已经做过升级播种（没做过 = 全新库 / 播种失败，全部按默认关）。
	Seeded bool `json:"seeded"`
	// Capabilities 宿主能力词表（可授予的词，按宿主设施命名）。
	Capabilities []string `json:"capabilities"`
	// Declared 插件 manifest 声明的能力词（申请）。
	Declared []string `json:"declared"`
	// Granted 已授权的能力词。
	Granted []string `json:"granted"`
	// HostsDeclared manifest network.hosts 声明的域名（申请）。
	HostsDeclared []string `json:"hostsDeclared"`
	// HostsGranted 已授权的域名。
	HostsGranted []string `json:"hostsGranted"`
	// Sources 每条授权的来源：key = "capability:<词>" / "host:<域名>"，值 = migration | user。
	Sources map[string]string `json:"sources"`
}

// PluginAreasResult 宿主渲染用的统一形状贡献（K0 · F1）。
type PluginAreasResult struct {
	// Areas 全部已启用插件的贡献（已按 area→order→id 排序；未授权能力的贡献已剔除）。
	Areas []plugin.AreaContribution `json:"areas"`
	// I18n 插件自带字典：pluginID → lang → key → 文案。
	I18n map[string]map[string]map[string]string `json:"i18n"`
	// Capabilities 宿主能力词表（与 PluginGrants.Capabilities 同一份）。
	Capabilities []string `json:"capabilities"`
}

// PluginGrantsService 授权与能力的可选能力（handler 用类型断言取，不往 PluginService 接口上加方法）。
type PluginGrantsService interface {
	PluginGrants(ctx context.Context, pluginID string) (PluginGrants, error)
	SetPluginGrants(ctx context.Context, pluginID string, capabilities, hosts []string, grantedBy string) (PluginGrants, error)
	InvokeCapability(ctx context.Context, pluginID, key string, payload json.RawMessage) (plugin.CapabilityResult, error)
	AreaContributions(ctx context.Context) PluginAreasResult
}

// WithPluginGrantRepo 接上插件授权仓储（迁移 51 的 plugin_grants 表）。
// 不接 = 退回「声明即放行」的旧行为（老测试、纯内置部署不受影响）。
func WithPluginGrantRepo(repo repository.PluginGrantRepository) PluginServiceOption {
	return func(s *pluginService) {
		s.grants = repo
	}
}

// pluginPermissionWords 宿主能力词表（可授予的词）。按宿主设施命名，不按插件功能命名。
// 词表与 SDK 同源（sdk/plugin.PermissionWords）：加词只在 SDK 加一行，宿主不另抄一份。
func pluginPermissionWords() []string {
	return plugin.PermissionWords()
}

// capabilityPermission 一个注册能力 key 需要哪个能力词。
// 词表与授权存储是通用机制；这里只是宿主对「自己注册的能力」定的门。
// 未知 key 一律要求「它自己就是一个合法的能力词」，否则拒绝（不默认放行）。
//
// key 先裁空白再认：与 area 门禁（areaPermitted / permissionsSatisfied）同一口径 —— 宿主归一化
// （sdk/plugin/area.go 的 validateAreaContribution）认带空白的词合法，授权链路
// （declaredPluginGrants / SetPluginGrants / effectivePermissions）存的又全是裁过的词，
// 这里不裁的话，登记成 " theme.write " 的能力会「授权页显示正常、area 贡献能渲染、
// 按 key 派发却永远被判没有这个能力」，且没有任何提示。
// 裁完是空串 / 仍不是能力词的 key 照旧返回 ("", false)（不放宽）；注册表按 key 精确匹配
// （HasCapability / DispatchCapability）不在本次改动范围内，派发仍用调用方给的原样 key。
func capabilityPermission(key string) (string, bool) {
	key = strings.TrimSpace(key)
	switch key {
	case plugin.CapabilityKeyEntryProcess, plugin.CapabilityKeyRenderDecorate:
		return plugin.PermissionEntriesRead, true
	}
	if plugin.IsValidPermission(key) {
		return key, true
	}
	return "", false
}

// declaredPluginGrants 一个插件在 manifest 里声明的申请（能力词 + 域名），照抄、不放大。
// 磁盘 manifest 是信任边界（与 registry 的 shell / 远端 meta 同一口径）：停用的插件也读得到。
func (s *pluginService) declaredPluginGrants(ctx context.Context, pluginID string) (permissions, hosts []string, builtin bool, ok bool) {
	if s.host != nil {
		for _, manifest := range s.host.DeclaredManifests() {
			if manifest.ID != pluginID {
				continue
			}
			perms := make([]string, 0, len(manifest.Permissions))
			for _, perm := range manifest.Permissions {
				if perm = strings.TrimSpace(perm); perm != "" {
					perms = append(perms, perm)
				}
			}
			hosts = []string(nil)
			if manifest.Network != nil {
				hosts = plugin.NormalizeHosts(manifest.Network.Hosts)
			}
			return perms, hosts, false, true
		}
	}
	meta, found := s.registry.Meta(pluginID)
	if !found {
		return nil, nil, false, false
	}
	perms := make([]string, 0, len(meta.Permissions))
	for _, perm := range meta.Permissions {
		if perm = strings.TrimSpace(perm); perm != "" {
			perms = append(perms, perm)
		}
	}
	hosts = []string(nil)
	if meta.Network != nil {
		hosts = plugin.NormalizeHosts(meta.Network.Hosts)
	}
	return perms, hosts, meta.Builtin, true
}

// grantRows 某个插件当前已授权的行（按 kind 分组）。仓储没接时返回 nil。
func (s *pluginService) grantRows(ctx context.Context, pluginID string) (capabilities, hosts []string, sources map[string]string, err error) {
	sources = map[string]string{}
	if s.grants == nil {
		return nil, nil, sources, nil
	}
	rows, err := s.grants.List(ctx, pluginID)
	if err != nil {
		return nil, nil, sources, err
	}
	for _, row := range rows {
		switch row.Kind {
		case repository.PluginGrantKindCapability:
			capabilities = append(capabilities, row.Value)
			sources["capability:"+row.Value] = row.Source
		case repository.PluginGrantKindHost:
			hosts = append(hosts, row.Value)
			sources["host:"+row.Value] = row.Source
		}
	}
	sort.Strings(capabilities)
	sort.Strings(hosts)
	return capabilities, hosts, sources, nil
}

// effectivePermissions 该插件**现在能用**的能力词集合 = 声明 ∩ 已授权。
//   - 内置插件：随二进制分发的可信代码，视为已授予其声明的全部能力；
//   - 没接授权仓储：退回「声明即放行」的旧行为；
//   - 其余：逐条查 plugin_grants。
func (s *pluginService) effectivePermissions(ctx context.Context, meta plugin.Meta) map[string]bool {
	out := make(map[string]bool, len(meta.Permissions))
	if meta.Builtin {
		// 内置插件编译在宿主里，本来就是同一份信任域 ⇒ 不裁剪（既有语义，测试「内置插件不裁剪」）。
		// K0 实测：宿主零内置插件（backend/internal/plugin 0 文件），这条只是兼容口径。
		for _, perm := range pluginPermissionWords() {
			out[perm] = true
		}
		return out
	}
	if s.grants == nil {
		for _, perm := range meta.Permissions {
			out[strings.TrimSpace(perm)] = true
		}
		return out
	}
	granted, _, _, err := s.grantRows(ctx, meta.ID)
	if err != nil {
		// 读不到授权就按「没授权」处理：宁可少给数据，不越权。
		logger.Warn("plugin grants read failed",
			"module", "service", "action", "effective_permissions", "resource", "plugin",
			"result", "denied", "plugin_id", meta.ID, "error", err)
		return out
	}
	allowed := make(map[string]bool, len(granted))
	for _, perm := range granted {
		allowed[perm] = true
	}
	for _, perm := range meta.Permissions {
		perm = strings.TrimSpace(perm)
		if allowed[perm] {
			out[perm] = true
		}
	}
	return out
}

// permissionAllowed 分层的权限判断：entries:full 天然蕴含 entries:read。
func permissionAllowed(effective map[string]bool, perm string) bool {
	if effective[perm] {
		return true
	}
	return perm == permEntriesRead && effective[permEntriesFull]
}

// permissionsSatisfied 动作级要求的能力词是否逐条都已授权（声明 ≠ 授权）。
func (s *pluginService) permissionsSatisfied(ctx context.Context, meta plugin.Meta, required []string) bool {
	if len(required) == 0 {
		return true
	}
	return permissionsSatisfiedBy(s.effectivePermissions(ctx, meta), required)
}

// permissionsSatisfiedBy permissionsSatisfied 的纯函数变体：按调用方已经算好的 effective 判。
// 聚合接口（Contributions）里一个插件有多条贡献，逐条各查一次授权仓储是白花的 —— 调用方按插件 id
// 缓存一次 effective 再逐条用它判（签名与语义都不变，见 permissionsSatisfied）。
func permissionsSatisfiedBy(effective map[string]bool, required []string) bool {
	for _, perm := range required {
		if !permissionAllowed(effective, strings.TrimSpace(perm)) {
			return false
		}
	}
	return true
}

// grantedPermissionWords 把宿主注入给前端的权限词裁成「声明 ∩ 已授权」的规范词：
// 裁空白、丢空串、按声明顺序去重、蕴含按 permissionAllowed 判（entries:full ⇒ entries:read）；
// 一个词都不剩时返回 nil（不写进 JSON）。
//
// 前端 bridge（frontend/src/plugins/bridge.ts）用 new Set(permissions) 精确匹配：
// 带空白的原样词或没授权的词会让沙箱面板静默 permission denied / 越权。
// Views / AreaContributions / Contributions 三条下发路径共用这一份口径，不再各抄一遍。
func grantedPermissionWords(effective map[string]bool, permissions []string) []string {
	kept := make([]string, 0, len(permissions))
	seen := make(map[string]bool, len(permissions))
	for _, perm := range permissions {
		word := strings.TrimSpace(perm)
		if word == "" || seen[word] || !permissionAllowed(effective, word) {
			continue
		}
		seen[word] = true
		kept = append(kept, word)
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// findAreaContribution 统一形状的区域贡献里有没有声明这个动作（K0 · F1）。
// surface = area；命中顺序：入口动作 → 数据源查询动作 → 行内动作。
// 返回该贡献与「这次调用所需的能力词」（入口/查询 = 贡献级；行内 = 贡献级 ∪ 行内动作级）。
// 能力词按声明顺序去重：贡献级与行内动作级常声明同一个词，不去重的话未授权报错里
// 会把它列两遍（门禁语义不变 —— 重复项本来就逐条校验，去重后仍是逐条校验）。
func findAreaContribution(items []plugin.AreaContribution, surface plugin.Surface, actionID string) (plugin.AreaContribution, []string, bool) {
	for _, item := range items {
		if string(item.Area) != string(surface) {
			continue
		}
		if item.Action != "" && item.Action == actionID {
			return item, dedupePermissions(item.RequirePermissions), true
		}
		if item.Query == nil {
			continue
		}
		if item.Query.Action != "" && item.Query.Action == actionID {
			return item, dedupePermissions(item.RequirePermissions), true
		}
		for _, row := range item.Query.Actions {
			if row.ID == "" || row.ID != actionID {
				continue
			}
			required := dedupePermissions(append(append([]string(nil), item.RequirePermissions...), row.RequirePermissions...))
			return item, required, true
		}
	}
	return plugin.AreaContribution{}, nil, false
}

// dedupePermissions 按声明顺序去重（不改词本身：门禁与报错都用原词）。
func dedupePermissions(perms []string) []string {
	seen := make(map[string]struct{}, len(perms))
	out := make([]string, 0, len(perms))
	for _, perm := range perms {
		if _, ok := seen[perm]; ok {
			continue
		}
		seen[perm] = struct{}{}
		out = append(out, perm)
	}
	return out
}

// hostGranted 这个域名现在能不能代抓：既要落在 manifest 声明里，也要被用户逐域名授过权。
// 存量插件若 manifest 自己声明的就是 "*"（实例地址由用户填的插件，如 Bark、自建 RSSHub），
// 播种会照抄这条 "*" ⇒ 行为零变化；标记之后新装的插件不给一键放行通配，只能逐域名授权。
func (s *pluginService) hostGranted(ctx context.Context, pluginID, host string, declared []string) bool {
	if !hostAllowed(host, declared) {
		return false
	}
	_, granted, _, err := s.grantRows(ctx, pluginID)
	if err != nil {
		logger.Warn("plugin host grants read failed",
			"module", "service", "action", "granted_hosts", "resource", "plugin",
			"result", "denied", "plugin_id", pluginID, "error", err)
		return false
	}
	return hostAllowed(host, granted)
}

// snapshotLegacyPlugins K0 首跑时把库里**此刻已有的插件行**记成「存量」（落 plugin_grant_state）。
//
// 「存量」以 DB plugins 表的行为准：与磁盘上有没有包无关，也与进程内同步顺序无关。
// 快照在构造函数里落下（任何同步之前），所以同一次启动里才被发现 / 才装进来的插件不在里面
// —— 它们和「标记之后新装」是同一侧，默认全关。返回 false = 这次没能落下快照（调用方别播种）。
func (s *pluginService) snapshotLegacyPlugins(ctx context.Context) bool {
	if s.grants == nil || s.settings == nil || s.plugins == nil {
		return false
	}
	marker, err := s.settings.Get(ctx, pluginGrantsSeededKey)
	if err != nil {
		logger.Warn("plugin grants seed marker read failed",
			"module", "service", "action", "seed", "resource", "plugin", "result", "degraded", "error", err)
		return false
	}
	if marker != nil {
		return true
	}
	states, err := s.plugins.List(ctx)
	if err != nil {
		// 读不出存量清单：宁可这次不播种、也不写标记键（否则存量插件永远拿不到授权）。
		logger.Warn("plugin grants legacy snapshot skipped: plugin rows unavailable",
			"module", "service", "action", "seed", "resource", "plugin", "result", "degraded", "error", err)
		return false
	}
	ids := make([]string, 0, len(states))
	for _, st := range states {
		ids = append(ids, st.ID)
	}
	if err := s.grants.MarkLegacy(ctx, ids); err != nil {
		logger.Warn("plugin grants legacy snapshot failed",
			"module", "service", "action", "seed", "resource", "plugin", "result", "failed", "error", err)
		return false
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if err := s.settings.Set(ctx, pluginGrantsSeededKey, now); err != nil {
		logger.Warn("plugin grants seed marker write failed",
			"module", "service", "action", "seed", "resource", "plugin", "result", "failed", "error", err)
		return false
	}
	logger.Info("plugin grants legacy snapshot",
		"module", "service", "action", "seed", "resource", "plugin", "result", "ok", "plugins", len(ids))
	return true
}

// seedRowsFor 一个插件 manifest 声明的申请 → 播种行。严格照抄：能力词逐个照抄、域名逐条照抄
// （含 manifest 自己声明的 "*"，那是存量行为，不放大也不缩小），不补 manifest 里没有的能力。
func seedRowsFor(manifest pluginManifest, now string) []repository.PluginGrant {
	rows := make([]repository.PluginGrant, 0, len(manifest.Permissions)+4)
	for _, perm := range manifest.Permissions {
		if perm = strings.TrimSpace(perm); perm == "" {
			continue
		}
		rows = append(rows, repository.PluginGrant{
			PluginID: manifest.ID, Kind: repository.PluginGrantKindCapability, Value: perm,
			Source: repository.PluginGrantSourceMigration, GrantedAt: now, GrantedBy: "system",
		})
	}
	if manifest.Network == nil {
		return rows
	}
	for _, host := range plugin.NormalizeHosts(manifest.Network.Hosts) {
		rows = append(rows, repository.PluginGrant{
			PluginID: manifest.ID, Kind: repository.PluginGrantKindHost, Value: host,
			Source: repository.PluginGrantSourceMigration, GrantedAt: now, GrantedBy: "system",
		})
	}
	return rows
}

// ensurePluginGrantsSeeded 升级播种（grandfather）：让存量插件升级后行为不回退。
//
// 幂等、可延后、不覆盖用户后来的改动：
//   - 存量的判定见 snapshotLegacyPlugins（DB 行 + 首跑快照，落库）；
//   - 存量插件的包可能还没落盘（legacy 迁移会在启动过程中才把它装下来），所以先挂起，
//     manifest 出现后的下一次检查再照抄声明播种；
//   - 用户在插件页保存过一次（哪怕保存成空集）就记 user_saved_at，永不再播种；
//   - 标记之后新装 / 新发现的插件一律默认全关，必须在插件页逐条启用。
func (s *pluginService) ensurePluginGrantsSeeded(ctx context.Context) {
	if s.grants == nil || s.settings == nil {
		return
	}
	if s.grantsChecked.Load() {
		return
	}
	if !s.snapshotLegacyPlugins(ctx) {
		return
	}
	pending, err := s.grants.PendingLegacy(ctx)
	if err != nil {
		logger.Warn("plugin grants pending read failed",
			"module", "service", "action", "seed", "resource", "plugin", "result", "degraded", "error", err)
		return
	}
	if len(pending) == 0 {
		s.grantsChecked.Store(true)
		return
	}
	if s.host == nil {
		// 没有外部插件宿主：没有 manifest 可照抄，保持挂起。
		return
	}
	// 挂起的存量插件要等包落盘，限频重试，别让每次调用都扫盘。
	if last := s.grantsLastTry.Load(); last != 0 && time.Since(time.Unix(0, last)) < 500*time.Millisecond {
		return
	}
	s.grantsLastTry.Store(time.Now().UnixNano())
	manifests := make(map[string]pluginManifest)
	for _, manifest := range s.host.DeclaredManifests() {
		manifests[manifest.ID] = manifest
	}
	now := time.Now().UTC().Format(time.RFC3339)
	seededPlugins := 0
	for _, id := range pending {
		manifest, ok := manifests[id]
		if !ok {
			// 包还没落盘：继续挂起。内置插件不走逐条授权（随二进制分发的可信代码），记成已处理。
			if meta, found := s.registry.Meta(id); found && meta.Builtin {
				if err := s.grants.MarkSeeded(ctx, id, now); err != nil {
					logger.Warn("plugin grants mark seeded failed",
						"module", "service", "action", "seed", "resource", "plugin", "result", "failed",
						"plugin_id", id, "error", err)
					return
				}
			}
			continue
		}
		if _, err := s.grants.InsertIfAbsent(ctx, seedRowsFor(manifest, now)); err != nil {
			logger.Warn("plugin grants seed failed",
				"module", "service", "action", "seed", "resource", "plugin", "result", "failed",
				"plugin_id", id, "error", err)
			return
		}
		if err := s.grants.MarkSeeded(ctx, id, now); err != nil {
			logger.Warn("plugin grants mark seeded failed",
				"module", "service", "action", "seed", "resource", "plugin", "result", "failed",
				"plugin_id", id, "error", err)
			return
		}
		seededPlugins++
	}
	logger.Info("plugin grants seeded",
		"module", "service", "action", "seed", "resource", "plugin", "result", "ok",
		"plugins", seededPlugins, "pending", len(pending)-seededPlugins)
}

func (s *pluginService) ensureGrantsReady(ctx context.Context) {
	if s.plugins != nil {
		if err := s.ensureBuiltin(ctx); err != nil {
			logger.Warn("plugin grants ensure builtin failed",
				"module", "service", "action", "ensure", "resource", "plugin", "result", "degraded", "error", err)
		}
	}
	s.ensureExternal(ctx)
	s.ensurePluginGrantsSeeded(ctx)
}

// PluginGrants 一个插件的「声明 vs 已授权」对照。
func (s *pluginService) PluginGrants(ctx context.Context, pluginID string) (PluginGrants, error) {
	s.ensureGrantsReady(ctx)
	declared, declaredHosts, builtin, ok := s.declaredPluginGrants(ctx, pluginID)
	if !ok {
		return PluginGrants{}, ErrPluginNotFound
	}
	granted, grantedHosts, sources, err := s.grantRows(ctx, pluginID)
	if err != nil {
		return PluginGrants{}, err
	}
	seeded := false
	if s.settings != nil {
		marker, err := s.settings.Get(ctx, pluginGrantsSeededKey)
		if err != nil {
			return PluginGrants{}, err
		}
		seeded = marker != nil
	}
	return PluginGrants{
		PluginID:      pluginID,
		Builtin:       builtin,
		Seeded:        seeded,
		Capabilities:  pluginPermissionWords(),
		Declared:      declared,
		Granted:       granted,
		HostsDeclared: declaredHosts,
		HostsGranted:  grantedHosts,
		Sources:       sources,
	}, nil
}

// SetPluginGrants 把一个插件的授权同步成用户给的那一份（逐条开/关）。
// 只能授予 manifest 声明过的内容：请求里出现声明之外的词或域名一律 400，绝不放大。
func (s *pluginService) SetPluginGrants(ctx context.Context, pluginID string, capabilities, hosts []string, grantedBy string) (PluginGrants, error) {
	if s.grants == nil {
		return PluginGrants{}, ErrPluginHostOpsUnavailable
	}
	s.ensureGrantsReady(ctx)
	declared, declaredHosts, builtin, ok := s.declaredPluginGrants(ctx, pluginID)
	if !ok {
		return PluginGrants{}, ErrPluginNotFound
	}
	if builtin {
		return PluginGrants{}, fmt.Errorf("%w: 内置插件不做逐条授权", ErrInvalid)
	}
	declaredSet := make(map[string]bool, len(declared))
	for _, perm := range declared {
		declaredSet[perm] = true
	}
	declaredHostSet := make(map[string]bool, len(declaredHosts))
	for _, host := range declaredHosts {
		declaredHostSet[host] = true
	}
	// 声明了 "*" 的插件：只能逐个具体域名授权，不给一键放行通配；
	// 唯一例外是**已经**授过的 "*"（存量插件播种来的），保存时原样留着不算新放行。
	wildcardDeclared := declaredHostSet["*"]
	_, grantedHosts, _, err := s.grantRows(ctx, pluginID)
	if err != nil {
		return PluginGrants{}, err
	}
	wildcardGranted := false
	for _, host := range grantedHosts {
		if host == "*" {
			wildcardGranted = true
		}
	}
	now := time.Now().UTC().Format(time.RFC3339)
	by := strings.TrimSpace(grantedBy)
	if by == "" {
		by = "user"
	}
	rows := make([]repository.PluginGrant, 0, len(capabilities)+len(hosts))
	seen := make(map[string]bool, len(capabilities)+len(hosts))
	for _, perm := range capabilities {
		perm = strings.TrimSpace(perm)
		if perm == "" {
			continue
		}
		if !declaredSet[perm] {
			return PluginGrants{}, fmt.Errorf("%w: 能力 %s 不是该插件声明的内容", ErrInvalid, perm)
		}
		key := repository.PluginGrantKindCapability + ":" + perm
		if seen[key] {
			continue
		}
		seen[key] = true
		rows = append(rows, repository.PluginGrant{
			PluginID: pluginID, Kind: repository.PluginGrantKindCapability, Value: perm,
			Source: repository.PluginGrantSourceUser, GrantedAt: now, GrantedBy: by,
		})
	}
	for _, host := range hosts {
		host = strings.ToLower(strings.TrimSpace(host))
		if host == "" {
			continue
		}
		wildcardHost := strings.Contains(host, "*")
		keepSeededWildcard := host == "*" && wildcardGranted
		if wildcardHost && !keepSeededWildcard {
			return PluginGrants{}, fmt.Errorf("%w: 通配域名不能一键授权，请逐个域名授权", ErrInvalid)
		}
		if !declaredHostSet[host] && !wildcardDeclared {
			return PluginGrants{}, fmt.Errorf("%w: 域名 %s 不是该插件声明的内容", ErrInvalid, host)
		}
		key := repository.PluginGrantKindHost + ":" + host
		if seen[key] {
			continue
		}
		seen[key] = true
		rows = append(rows, repository.PluginGrant{
			PluginID: pluginID, Kind: repository.PluginGrantKindHost, Value: host,
			Source: repository.PluginGrantSourceUser, GrantedAt: now, GrantedBy: by,
		})
	}
	if err := s.grants.Sync(ctx, pluginID, rows); err != nil {
		return PluginGrants{}, err
	}
	// 用户保存过一次就记下来：哪怕保存成空集，也永不再播种。
	if err := s.grants.MarkUserSaved(ctx, pluginID, now); err != nil {
		return PluginGrants{}, err
	}
	return s.PluginGrants(ctx, pluginID)
}

// InvokeCapability 宿主按 key 派发一个插件主动注册的能力（K0 · F3）。
// 跨进程走 RPC 方法白名单（sdk/plugin/remote.go 的 capability 通道），对象不直传：载荷是 JSON。
func (s *pluginService) InvokeCapability(ctx context.Context, pluginID, key string, payload json.RawMessage) (plugin.CapabilityResult, error) {
	meta, ok := s.registry.Meta(pluginID)
	if !ok {
		return plugin.CapabilityResult{}, ErrPluginNotFound
	}
	if !s.registry.Enabled(pluginID) {
		return plugin.CapabilityResult{}, ErrPluginDisabled
	}
	if !s.registry.HasCapability(pluginID, key) {
		return plugin.CapabilityResult{}, ErrPluginCapabilityUnknown
	}
	required, known := capabilityPermission(key)
	if !known {
		return plugin.CapabilityResult{}, ErrPluginCapabilityUnknown
	}
	if !meta.Builtin && s.grants != nil {
		if !permissionAllowed(s.effectivePermissions(ctx, meta), required) {
			return plugin.CapabilityResult{}, fmt.Errorf("%w: %s（需要 %s）", ErrPluginCapabilityNotGranted, key, required)
		}
	}
	result, err := s.registry.DispatchCapability(ctx, pluginID, key, payload)
	if err != nil {
		if errors.Is(err, plugin.ErrCapabilityUnknown) {
			return plugin.CapabilityResult{}, ErrPluginCapabilityUnknown
		}
		if errors.Is(err, plugin.ErrTransport) {
			return plugin.CapabilityResult{}, fmt.Errorf("%w: %s", ErrPluginUnreachable, err.Error())
		}
		return plugin.CapabilityResult{}, err
	}
	return result, nil
}

// AreaContributions 宿主渲染用的统一形状贡献（K0 · F1）+ 插件自带字典。
// 没授权所需能力的贡献不渲染（声明 ≠ 授权）；插件停用 ⇒ 一条都不在这里（零残留）。
func (s *pluginService) AreaContributions(ctx context.Context) PluginAreasResult {
	s.ensureGrantsReady(ctx)
	items := s.registry.AllAreaContributions()
	out := make([]plugin.AreaContribution, 0, len(items))
	// 一次聚合里每个插件只查一次授权仓储：effectivePermissions 每调一次就是一次 s.grants.List，
	// 逐条贡献各算一次（门禁一次 + 裁词一次）等于把同一个插件的授权读 N 遍。
	effectives := make(map[string]map[string]bool, len(items))
	for _, item := range items {
		meta, ok := s.registry.Meta(item.Plugin)
		if !ok {
			continue
		}
		if meta.Builtin {
			// 内置插件随二进制分发：贡献原样下发（注册表已归一化）。
			// 不能拿 builtin 的 effective 去裁：它只有词表里的词，声明了内部权限
			// （sdk/plugin/ui.go 的 PermissionSettings，故意不在词表里）的内置插件会被误裁掉，
			// 沙箱面板静默 permission denied。
			out = append(out, item)
			continue
		}
		effective, cached := effectives[meta.ID]
		if !cached {
			effective = s.effectivePermissions(ctx, meta)
			effectives[meta.ID] = effective
		}
		if s.grants != nil && !areaPermittedBy(effective, item) {
			continue
		}
		// 注入给前端的权限词必须是「声明 ∩ 已授权」的规范词（见 grantedPermissionWords）。
		item.Permissions = grantedPermissionWords(effective, item.Permissions)
		out = append(out, item)
	}
	return PluginAreasResult{
		Areas:        out,
		I18n:         s.registry.AllI18n(),
		Capabilities: pluginPermissionWords(),
	}
}

// areaPermitted 一个区域贡献所需的全部能力是否都已授权（入口 + 行内动作逐条算）。
// 能力词先裁空白再比（与 permissionsSatisfied 同一口径）：宿主归一化（sdk/plugin/area.go 的
// validateAreaContribution）认带空白的词合法，授权链路（declaredPluginGrants / SetPluginGrants /
// effectivePermissions）存的又全是裁过的词 —— 这里不裁的话，manifest 里写了 " theme.write "
// 的贡献会「授权页显示正常、用户勾了也永远不渲染」，且没有任何提示。
// 裁完是空串的词仍然按「没授权」处理（permissionAllowed 对空词返回 false），不放宽。
func (s *pluginService) areaPermitted(ctx context.Context, meta plugin.Meta, item plugin.AreaContribution) bool {
	return areaPermittedBy(s.effectivePermissions(ctx, meta), item)
}

// areaPermittedBy areaPermitted 的纯函数变体：按调用方已经算好的 effective 判
// （聚合接口按插件 id 缓存一次 effective，见 AreaContributions）。
func areaPermittedBy(effective map[string]bool, item plugin.AreaContribution) bool {
	for _, perm := range item.RequirePermissions {
		if !permissionAllowed(effective, strings.TrimSpace(perm)) {
			return false
		}
	}
	if item.Query != nil {
		for _, action := range item.Query.Actions {
			for _, perm := range action.RequirePermissions {
				if !permissionAllowed(effective, strings.TrimSpace(perm)) {
					return false
				}
			}
		}
	}
	return true
}

// authorizePluginNet 出网授权门（K0 · F2）：能力词 network + 逐域名授权，两道都要过。
// 没接授权仓储 / 内置插件 = 沿用 manifest 声明即放行。
func (s *pluginService) authorizePluginNet(ctx context.Context, pluginID, host string) error {
	meta, ok := s.registry.Meta(pluginID)
	if !ok {
		return ErrPluginNotFound
	}
	if meta.Builtin || s.grants == nil {
		return nil
	}
	if !permissionAllowed(s.effectivePermissions(ctx, meta), plugin.PermissionNetwork) {
		return fmt.Errorf("%w: network", ErrPluginCapabilityNotGranted)
	}
	declared := []string(nil)
	if meta.Network != nil {
		declared = plugin.NormalizeHosts(meta.Network.Hosts)
	}
	if !s.hostGranted(ctx, pluginID, host, declared) {
		return fmt.Errorf("%w: %s", ErrPluginHostNotGranted, host)
	}
	return nil
}
