package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/plugin"
)

// 插件包的持久化集合模型：安装记录（清单快照 + 来源）与来源解耦，
// 已装记录在来源失效/移除后仍保留；内置默认包首启自动安装并自动启用。
const (
	// BuiltinDefaultBundleID 内置默认包「开箱即用」的稳定 id（带 builtin: 命名空间，避免撞上市场里的同 id 包）。
	BuiltinDefaultBundleID = "builtin:starter"
	// installedBundlesSettingKey 已安装插件包记录列表（JSON 数组）的 settings 键。
	installedBundlesSettingKey = "market.installed_bundles"
	// defaultBundleHandledSettingKey 默认包已处理标记：老实例升级、用户移除后不再自动重装。
	defaultBundleHandledSettingKey = "plugin.default_bundle.handled"
	// defaultBundleGrantedBy 自动启用写入授权行的 granted_by 留痕。
	defaultBundleGrantedBy = "default-bundle"
)

// installedBundleRecord 一条本地插件包安装记录：展示快照 + 来源 + 成员清单快照。
type installedBundleRecord struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Author      string         `json:"author,omitempty"`
	Icon        string         `json:"icon,omitempty"`
	Homepage    string         `json:"homepage,omitempty"`
	Tier        string         `json:"tier,omitempty"`
	Source      string         `json:"source,omitempty"`
	Default     bool           `json:"default,omitempty"`
	Members     []BundleMember `json:"members"`
	// AutoInstallPending 首启自动安装批次里尚未完成的成员 id；只有这里列出的成员会在下次启动重试，
	// 用户主动卸载已安装成功的成员不会因补快照而静默重装。
	AutoInstallPending []string `json:"autoInstallPending,omitempty"`
	InstalledAt        string   `json:"installedAt,omitempty"`
}

// BundleMemberFailure 卸载插件包时单个成员插件卸载失败的原因（不阻断其它成员）。
type BundleMemberFailure struct {
	ID    string `json:"id"`
	Name  string `json:"name,omitempty"`
	Error string `json:"error"`
}

// BundleRemoveResult 移除已安装插件包后的结果（仍保持已装状态的插件清单 + 成员卸载失败项）。
type BundleRemoveResult struct {
	Plugins []plugin.CatalogItem  `json:"plugins"`
	Failed  []BundleMemberFailure `json:"failed,omitempty"`
}

// builtinDefaultBundleManifest 内置默认包清单（随 Krss 版本内置；后续拆分翻译/收藏账号等插件后只需在这里补 id）。
func builtinDefaultBundleManifest() bundleManifest {
	return bundleManifest{
		SchemaVersion: 1,
		ID:            "starter",
		Name:          "开箱即用",
		Description:   "常用的评论、RSSHub 与 GitHub 头像插件一次装好，少走配置弯路。",
		Author:        "Krss",
		Icon:          "package",
		Homepage:      "https://github.com/kue02/krss-plugins",
		Plugins: []BundleMember{
			{ID: "bilicomments"},
			{ID: "youtubecomments"},
			{ID: "zhihucomments"},
			{ID: "rsshub"},
			{ID: "githubavatar"},
		},
	}
}

// builtinDefaultBundleItem 内置默认包的市场条目（未合并安装记录前）。
func builtinDefaultBundleItem() MarketItem {
	item := bundleMarketItem(builtinDefaultBundleManifest(), "official")
	item.ID = BuiltinDefaultBundleID
	item.Source = "builtin"
	item.Default = true
	return item
}

// copyBundleMembers 深拷贝成员切片，避免调用方改动共享快照。
func copyBundleMembers(members []BundleMember) []BundleMember {
	if len(members) == 0 {
		return []BundleMember{}
	}
	return append([]BundleMember(nil), members...)
}

// mergeBundleMembers 合并两份成员清单（primary 优先，id 去重；保留 primary 顺序，再拼 extra 独有成员）。
func mergeBundleMembers(primary, extra []BundleMember) []BundleMember {
	out := make([]BundleMember, 0, len(primary)+len(extra))
	seen := make(map[string]bool, len(primary)+len(extra))
	for _, m := range append(copyBundleMembers(primary), copyBundleMembers(extra)...) {
		if m.ID == "" || seen[m.ID] {
			continue
		}
		seen[m.ID] = true
		out = append(out, m)
	}
	return out
}

func installedBundleRecordFromItem(item MarketItem, installedAt string) installedBundleRecord {
	if installedAt == "" {
		installedAt = time.Now().UTC().Format(time.RFC3339)
	}
	return installedBundleRecord{
		ID:          item.ID,
		Name:        item.Name,
		Description: item.Description,
		Author:      item.Author,
		Icon:        item.Icon,
		Homepage:    item.Homepage,
		Tier:        item.Tier,
		Source:      item.Source,
		Default:     item.Default,
		Members:     copyBundleMembers(item.Plugins),
		InstalledAt: installedAt,
	}
}

// applyBundleRecord 把安装记录合到来源条目上：标记已有本地记录，并用快照补齐成员（来源新增成员保留在前）。
func applyBundleRecord(item *MarketItem, rec installedBundleRecord) {
	item.Plugins = mergeBundleMembers(item.Plugins, rec.Members)
	item.BundleInstalled = true
	if item.Imported && item.Source != "" {
		item.SourceRemovable = true
	}
}

// localBundleItem 来源失效/移除后仅剩本地快照的插件包条目：来源徽标「本地」，仍可在发现与已安装页查看管理。
func localBundleItem(rec installedBundleRecord, importedURLs map[string]bool) MarketItem {
	item := MarketItem{
		ID:              rec.ID,
		Kind:            "bundle",
		Name:            rec.Name,
		Description:     rec.Description,
		Author:          rec.Author,
		Icon:            rec.Icon,
		Homepage:        rec.Homepage,
		Tier:            "local",
		Default:         rec.Default,
		Plugins:         copyBundleMembers(rec.Members),
		Platforms:       map[string]MarketPlatform{},
		BundleInstalled: true,
	}
	if rec.Tier == "imported" && rec.Source != "" && importedURLs[rec.Source] {
		item.Source = rec.Source
		item.SourceRemovable = true
	}
	return item
}

// loadInstalledBundleRecords 读已安装插件包记录（不加锁，调用方保证串行或只读切片拷贝）。
func (s *pluginService) loadInstalledBundleRecords(ctx context.Context) []installedBundleRecord {
	if s.settings == nil {
		return nil
	}
	st, err := s.settings.Get(ctx, installedBundlesSettingKey)
	if err != nil || st == nil || strings.TrimSpace(st.Value) == "" {
		return nil
	}
	var records []installedBundleRecord
	if err := json.Unmarshal([]byte(st.Value), &records); err != nil {
		slog.Warn("plugin bundle: 已安装记录损坏，忽略", "err", err)
		return nil
	}
	out := make([]installedBundleRecord, 0, len(records))
	seen := make(map[string]bool, len(records))
	for _, rec := range records {
		rec.ID = strings.TrimSpace(rec.ID)
		if rec.ID == "" || seen[rec.ID] {
			continue
		}
		seen[rec.ID] = true
		rec.Members = copyBundleMembers(rec.Members)
		rec.Tier = strings.TrimSpace(rec.Tier)
		rec.Source = strings.TrimSpace(rec.Source)
		out = append(out, rec)
	}
	return out
}

func (s *pluginService) listInstalledBundleRecords(ctx context.Context) []installedBundleRecord {
	s.bundlesMu.Lock()
	defer s.bundlesMu.Unlock()
	return s.loadInstalledBundleRecords(ctx)
}

func (s *pluginService) saveInstalledBundleRecords(ctx context.Context, records []installedBundleRecord) error {
	if s.settings == nil {
		return fmt.Errorf("%w: 当前部署不支持保存已安装插件包", ErrPluginBundleUnavailable)
	}
	if records == nil {
		records = []installedBundleRecord{}
	}
	body, err := json.Marshal(records)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPluginBundleUnavailable, err)
	}
	if err := s.settings.Set(ctx, installedBundlesSettingKey, string(body)); err != nil {
		return fmt.Errorf("%w: 保存已安装插件包失败: %v", ErrPluginBundleUnavailable, err)
	}
	return nil
}

// updateInstalledBundleRecords 串行读改写已安装记录；fn 返回错误时不落盘。
func (s *pluginService) updateInstalledBundleRecords(ctx context.Context, fn func(records *[]installedBundleRecord) error) error {
	s.bundlesMu.Lock()
	defer s.bundlesMu.Unlock()
	records := s.loadInstalledBundleRecords(ctx)
	if records == nil {
		records = []installedBundleRecord{}
	}
	if err := fn(&records); err != nil {
		return err
	}
	return s.saveInstalledBundleRecords(ctx, records)
}

func (s *pluginService) defaultBundleHandled(ctx context.Context) bool {
	if s.settings == nil {
		return false
	}
	st, err := s.settings.Get(ctx, defaultBundleHandledSettingKey)
	return err == nil && st != nil && strings.TrimSpace(st.Value) != ""
}

func (s *pluginService) markDefaultBundleHandled(ctx context.Context) {
	if s.settings == nil {
		return
	}
	if err := s.settings.Set(ctx, defaultBundleHandledSettingKey, "1"); err != nil {
		slog.Warn("plugin bundle: 记录默认包已处理标记失败", "err", err)
	}
}

func (s *pluginService) setBundleInstalling(id string, installing bool) {
	s.bundleStateMu.Lock()
	defer s.bundleStateMu.Unlock()
	if s.bundleInstalling == nil {
		s.bundleInstalling = map[string]bool{}
	}
	if installing {
		s.bundleInstalling[id] = true
	} else {
		delete(s.bundleInstalling, id)
	}
}

func (s *pluginService) isBundleInstalling(id string) bool {
	s.bundleStateMu.Lock()
	defer s.bundleStateMu.Unlock()
	return s.bundleInstalling[id]
}

func (s *pluginService) installedBundleURLSet(ctx context.Context) map[string]bool {
	urls := s.importedBundleURLs(ctx)
	out := make(map[string]bool, len(urls))
	for _, u := range urls {
		out[u] = true
	}
	return out
}

// findCommunityBundle 在 GitHub topic 社区发现结果里按稳定 id（owner/repo）找插件包；topic 关闭或失败返回 nil。
func (s *pluginService) findCommunityBundle(ctx context.Context, id string) *MarketItem {
	if topicURL := s.topicAPIURL(ctx); topicURL != "" {
		client := s.marketHTTPClient(ctx, 20*time.Second)
		base := s.bundleRawBase
		if base == "" {
			base = defaultBundleRawBase
		}
		items, err := s.loadCommunityPlugins(ctx, client, topicURL, s.githubToken(ctx), base)
		if err != nil {
			slog.Warn("plugin bundle: 社区包解析失败", "id", id, "err", err)
			return nil
		}
		for i := range items {
			if items[i].Kind == "bundle" && items[i].ID == id {
				copy := items[i]
				return &copy
			}
		}
	}
	return nil
}

// AddInstalledBundle 把一个插件包加入「已安装」：只写本地安装记录与当前成员快照，不安装任何插件。
// 所有成员早已单独装齐但还没有记录时，「添加到已安装」走这里；安装全部 / 补装也会先调它。
func (s *pluginService) AddInstalledBundle(ctx context.Context, id string) (MarketItem, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return MarketItem{}, fmt.Errorf("%w: 缺少插件包 id", ErrPluginBundleInvalid)
	}
	items, err := s.Market(ctx)
	if err != nil {
		return MarketItem{}, err
	}
	var target *MarketItem
	for i := range items {
		if items[i].Kind == "bundle" && items[i].ID == id {
			copy := items[i]
			target = &copy
			break
		}
	}
	// 社区包只出现在搜索发现结果里，不在常规市场清单中；已安装后常规清单里是本地快照，
	// 补装时也要回社区源拿最新成员清单（拿不到才退回本地快照）。
	if target == nil || target.Tier == "local" {
		if community := s.findCommunityBundle(ctx, id); community != nil {
			if target != nil && target.BundleInstalled {
				applyBundleRecord(community, installedBundleRecord{
					ID: target.ID, Members: target.Plugins, Name: target.Name,
				})
				community.BundleInstalled = true
			}
			target = community
		}
	}
	if target == nil {
		return MarketItem{}, ErrPluginBundleNotFound
	}
	if target.Error != "" || len(target.Plugins) == 0 {
		return MarketItem{}, fmt.Errorf("%w: 插件包内容尚未加载，无法添加到已安装", ErrPluginBundleInvalid)
	}
	if err := s.updateInstalledBundleRecords(ctx, func(records *[]installedBundleRecord) error {
		for i := range *records {
			if (*records)[i].ID == id {
				merged := installedBundleRecordFromItem(*target, (*records)[i].InstalledAt)
				merged.Members = mergeBundleMembers(target.Plugins, (*records)[i].Members)
				merged.AutoInstallPending = append([]string(nil), (*records)[i].AutoInstallPending...)
				(*records)[i] = merged
				return nil
			}
		}
		*records = append(*records, installedBundleRecordFromItem(*target, ""))
		return nil
	}); err != nil {
		return MarketItem{}, err
	}
	out := *target
	out.BundleInstalled = true
	return out, nil
}

// RemoveInstalledBundle 移除本地安装记录；uninstallMembers=true 时按现有卸载流程逐个卸载包内已装成员，
// 单成员失败不阻断其它成员，失败项保留为已装并返回原因。默认包移除会写处理标记，之后不再自动重装。
func (s *pluginService) RemoveInstalledBundle(ctx context.Context, id string, uninstallMembers bool) (BundleRemoveResult, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return BundleRemoveResult{}, fmt.Errorf("%w: 缺少插件包 id", ErrPluginBundleInvalid)
	}
	// 卸载成员前尽力取一次合并后的成员清单（内置新版清单 / 来源新增成员 + 本地快照），
	// 弹窗里按当前合并成员展示的计数才能和实际卸载一致；市场不可用时退回记录快照。
	uninstallMemberIDs := map[string]bool{}
	if uninstallMembers {
		if items, err := s.Market(ctx); err == nil {
			for i := range items {
				if items[i].Kind == "bundle" && items[i].ID == id {
					for _, member := range items[i].Plugins {
						uninstallMemberIDs[member.ID] = true
					}
					break
				}
			}
		}
	}
	var removed installedBundleRecord
	found := false
	if err := s.updateInstalledBundleRecords(ctx, func(records *[]installedBundleRecord) error {
		for i := range *records {
			if (*records)[i].ID == id {
				removed = (*records)[i]
				found = true
				*records = append((*records)[:i], (*records)[i+1:]...)
				return nil
			}
		}
		return ErrPluginBundleRecordNotFound
	}); err != nil {
		return BundleRemoveResult{}, err
	}
	if !found {
		return BundleRemoveResult{}, ErrPluginBundleRecordNotFound
	}
	if removed.Default || removed.ID == BuiltinDefaultBundleID {
		s.markDefaultBundleHandled(ctx)
	}
	result := BundleRemoveResult{}
	if uninstallMembers {
		names := map[string]string{}
		installed := map[string]bool{}
		if catalog, err := s.Catalog(ctx); err == nil {
			for _, it := range catalog {
				// 只处理已装的外部（http）插件；内置插件不可卸载，与弹窗计数口径一致。
				if it.Transport != plugin.TransportHTTP {
					continue
				}
				installed[it.ID] = true
				names[it.ID] = it.Name
			}
		}
		ids := make([]string, 0, len(uninstallMemberIDs)+len(removed.Members))
		seenID := map[string]bool{}
		for _, member := range removed.Members {
			if !seenID[member.ID] {
				seenID[member.ID] = true
				ids = append(ids, member.ID)
			}
		}
		extraIDs := make([]string, 0, len(uninstallMemberIDs))
		for memberID := range uninstallMemberIDs {
			if !seenID[memberID] {
				extraIDs = append(extraIDs, memberID)
			}
		}
		sort.Strings(extraIDs)
		ids = append(ids, extraIDs...)
		for _, memberID := range ids {
			if !installed[memberID] {
				continue
			}
			if _, err := s.Uninstall(ctx, memberID); err != nil {
				if errors.Is(err, ErrPluginNotFound) {
					delete(installed, memberID)
					continue
				}
				name := names[memberID]
				if name == "" {
					name = memberID
				}
				result.Failed = append(result.Failed, BundleMemberFailure{
					ID:    memberID,
					Name:  name,
					Error: err.Error(),
				})
				continue
			}
			delete(installed, memberID)
		}
	}
	catalog, err := s.Catalog(ctx)
	if err != nil {
		return result, err
	}
	if catalog == nil {
		catalog = []plugin.CatalogItem{}
	}
	result.Plugins = catalog
	return result, nil
}

func (s *pluginService) defaultBundleAllowsMember(pluginID string) bool {
	for _, m := range builtinDefaultBundleManifest().Plugins {
		if m.ID == pluginID {
			return true
		}
	}
	return false
}

// InstallDefaultBundleMember 安装 / 更新官方内置默认包的一个成员，并按默认包口径自动授权 + 启用。
// 只有内置默认包成员允许走这条路径；社区包 / 导入包仍走普通安装接口（新装默认停用、启用前确认权限）。
func (s *pluginService) InstallDefaultBundleMember(ctx context.Context, bundleID, pluginID, version string) ([]plugin.CatalogItem, error) {
	bundleID = strings.TrimSpace(bundleID)
	pluginID = strings.TrimSpace(pluginID)
	if bundleID != BuiltinDefaultBundleID {
		return nil, fmt.Errorf("%w: 只有官方默认插件包会自动启用成员", ErrPluginBundleInvalid)
	}
	if pluginID == "" || !s.defaultBundleAllowsMember(pluginID) {
		return nil, fmt.Errorf("%w: 该插件不属于默认插件包", ErrPluginBundleInvalid)
	}
	if _, err := s.InstallFromMarket(ctx, pluginID, strings.TrimSpace(version)); err != nil {
		return nil, err
	}
	skipped, err := s.autoEnableDefaultBundleMember(ctx, pluginID)
	if err != nil {
		return nil, err
	}
	if skipped {
		return nil, fmt.Errorf("%w: 插件授权已被手动撤销", ErrPluginBundleAutoEnableFailed)
	}
	catalog, err := s.Catalog(ctx)
	if err != nil {
		return nil, err
	}
	return catalog, nil
}

// autoEnableDefaultBundleMember 按默认包口径写入声明授权并启用成员；skipped=true 表示
// 用户此前手动撤销过插件授权，不强行覆盖也不应继续重试启用。
func (s *pluginService) autoEnableDefaultBundleMember(ctx context.Context, pluginID string) (bool, error) {
	skipped, err := s.grantDeclaredPluginGrants(ctx, pluginID, defaultBundleGrantedBy)
	if err != nil {
		return false, fmt.Errorf("%w: 写入授权失败: %v", ErrPluginBundleAutoEnableFailed, err)
	}
	if skipped {
		return true, fmt.Errorf("%w: 插件授权已被手动撤销", ErrPluginBundleAutoEnableFailed)
	}
	if _, err := s.SetEnabled(ctx, pluginID, true); err != nil {
		return false, fmt.Errorf("%w: %v", ErrPluginBundleAutoEnableFailed, err)
	}
	return false, nil
}

// hasExternalInstalledPlugins 判断数据库里是否已经有外部插件记录（内置插件不算老实例依据）。
func (s *pluginService) hasExternalInstalledPlugins(ctx context.Context) (bool, error) {
	if s.plugins == nil {
		return false, nil
	}
	states, err := s.plugins.List(ctx)
	if err != nil {
		return false, err
	}
	builtin := make(map[string]bool)
	for _, meta := range s.registry.Plugins() {
		if meta.Builtin {
			builtin[meta.ID] = true
		}
	}
	for _, st := range states {
		if !builtin[st.ID] {
			return true, nil
		}
	}
	return false, nil
}

func (s *pluginService) setDefaultBundlePending(ctx context.Context, pending []string) {
	if err := s.updateInstalledBundleRecords(ctx, func(records *[]installedBundleRecord) error {
		for i := range *records {
			if (*records)[i].ID == BuiltinDefaultBundleID {
				if len(pending) == 0 {
					(*records)[i].AutoInstallPending = nil
				} else {
					(*records)[i].AutoInstallPending = append([]string(nil), pending...)
				}
				return nil
			}
		}
		return nil
	}); err != nil {
		slog.Warn("plugin bundle: 保存默认包待补装列表失败", "err", err)
	}
}

func bundleMemberVersionSatisfied(cur plugin.CatalogItem, m BundleMember) bool {
	if m.MinVersion == "" {
		return true
	}
	return cur.Version != "" && compareVersions(cur.Version, m.MinVersion) >= 0
}

// EnsureDefaultBundle 启动时调用（后台）：全新实例自动写入默认包安装记录并安装 + 启用缺失成员；
// 已有实例只写处理标记不自动装；失败/断网的默认包记录保留待补装列表，下次启动只重试这批成员；
// 已安装成功的成员被用户单独卸载后不在待补装列表，不会静默重装；
// 用户移除默认包后（有处理标记且无记录）不再自动重装；新版本新增成员不在快照/待补装内，不静默安装。
func (s *pluginService) EnsureDefaultBundle(ctx context.Context) {
	s.defaultBundleMu.Lock()
	defer s.defaultBundleMu.Unlock()
	if s.settings == nil {
		return
	}
	records := s.listInstalledBundleRecords(ctx)
	var rec *installedBundleRecord
	for i := range records {
		if records[i].ID == BuiltinDefaultBundleID {
			cp := records[i]
			rec = &cp
			break
		}
	}
	handled := s.defaultBundleHandled(ctx)
	if rec == nil {
		if handled {
			return
		}
		hasExternal, err := s.hasExternalInstalledPlugins(ctx)
		if err != nil {
			slog.Warn("plugin bundle: 默认包首启检查失败", "err", err)
			return
		}
		if hasExternal {
			s.markDefaultBundleHandled(ctx)
			return
		}
		created := installedBundleRecordFromItem(builtinDefaultBundleItem(), "")
		for _, m := range builtinDefaultBundleManifest().Plugins {
			created.AutoInstallPending = append(created.AutoInstallPending, m.ID)
		}
		if err := s.updateInstalledBundleRecords(ctx, func(list *[]installedBundleRecord) error {
			*list = append(*list, created)
			return nil
		}); err != nil {
			slog.Warn("plugin bundle: 写入默认包安装记录失败", "err", err)
			return
		}
		rec = &created
		s.markDefaultBundleHandled(ctx)
	} else if !handled {
		s.markDefaultBundleHandled(ctx)
	}

	manifestByID := make(map[string]BundleMember, len(builtinDefaultBundleManifest().Plugins))
	orderedManifestIDs := make([]string, 0, len(builtinDefaultBundleManifest().Plugins))
	for _, m := range builtinDefaultBundleManifest().Plugins {
		manifestByID[m.ID] = m
		orderedManifestIDs = append(orderedManifestIDs, m.ID)
	}
	pendingSet := make(map[string]bool)
	for _, id := range rec.AutoInstallPending {
		if _, ok := manifestByID[id]; ok {
			pendingSet[id] = true
		}
	}
	pending := make([]string, 0, len(pendingSet))
	for _, id := range orderedManifestIDs {
		if pendingSet[id] {
			pending = append(pending, id)
		}
	}
	if len(pending) == 0 {
		if len(rec.AutoInstallPending) > 0 {
			s.setDefaultBundlePending(ctx, nil)
		}
		return
	}

	catalog, err := s.Catalog(ctx)
	if err != nil {
		slog.Warn("plugin bundle: 默认包读取已装插件失败", "err", err)
		return
	}
	installed := make(map[string]plugin.CatalogItem, len(catalog))
	for _, it := range catalog {
		installed[it.ID] = it
	}
	remainingSet := make(map[string]bool)
	installTargets := make([]string, 0, len(pending))
	for _, id := range pending {
		member := manifestByID[id]
		cur, ok := installed[id]
		if ok && bundleMemberVersionSatisfied(cur, member) {
			if cur.Enabled {
				continue
			}
			skipped, enableErr := s.autoEnableDefaultBundleMember(ctx, id)
			if enableErr == nil || skipped {
				if enableErr != nil {
					slog.Warn("plugin bundle: 默认包成员授权已手动撤销，不再自动启用", "plugin", id)
				}
				continue
			}
			slog.Warn("plugin bundle: 默认包成员自动启用失败，保留待补装", "plugin", id, "err", enableErr)
			remainingSet[id] = true
			continue
		}
		installTargets = append(installTargets, id)
	}

	if len(installTargets) > 0 {
		s.setBundleInstalling(BuiltinDefaultBundleID, true)
		defer s.setBundleInstalling(BuiltinDefaultBundleID, false)
		items, err := s.Market(ctx)
		if err != nil {
			slog.Warn("plugin bundle: 默认包补装失败（市场不可用）", "err", err)
			for _, id := range installTargets {
				remainingSet[id] = true
			}
		} else {
			marketPlugins := make(map[string]MarketItem)
			for _, it := range items {
				if it.Kind == "bundle" {
					continue
				}
				if _, ok := marketPlugins[it.ID]; !ok {
					marketPlugins[it.ID] = it
				}
			}
			for _, id := range installTargets {
				member := manifestByID[id]
				cur, ok := installed[id]
				if ok && bundleMemberVersionSatisfied(cur, member) && cur.Enabled {
					continue
				}
				target, found := marketPlugins[id]
				if !found || len(target.Platforms) == 0 {
					remainingSet[id] = true
					continue
				}
				if member.MinVersion != "" && compareVersions(target.Version, member.MinVersion) < 0 {
					remainingSet[id] = true
					continue
				}
				next, ierr := s.InstallDefaultBundleMember(ctx, BuiltinDefaultBundleID, id, "")
				if ierr != nil {
					slog.Warn("plugin bundle: 默认包成员安装失败，保留待补装", "plugin", id, "err", ierr)
					remainingSet[id] = true
					continue
				}
				for _, it := range next {
					installed[it.ID] = it
				}
			}
		}
	}

	remaining := make([]string, 0, len(remainingSet))
	for _, id := range orderedManifestIDs {
		if remainingSet[id] {
			remaining = append(remaining, id)
		}
	}
	s.setDefaultBundlePending(ctx, remaining)
}
