package service

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/kue02/krss/sdk/plugin"
)

const pluginCredentialSelectionKeyPrefix = "credential.plugin_selection."

// requireCredentialAccess 插件使用站点凭证库的能力门：
//   - 内置插件随宿主分发，视为已获全部能力；
//   - 外部插件必须先在 manifest.permissions 申请 credentials，并在 plugin_grants 里被用户授权。
func (s *pluginService) requireCredentialAccess(ctx context.Context, meta plugin.Meta) error {
	if meta.Builtin {
		return nil
	}
	if !plugin.DeclaresPermission(meta, plugin.PermissionCredentials) {
		return ErrPluginCredentialPermissionUndeclared
	}
	if s.grants != nil && !permissionsSatisfiedBy(s.effectivePermissions(ctx, meta), []string{plugin.PermissionCredentials}) {
		return fmt.Errorf("%w: %s", ErrPluginCapabilityNotGranted, plugin.PermissionCredentials)
	}
	return nil
}

// PluginCredentialAccessGranted 判断某插件当前是否可用站点凭证库（供内嵌登录验证等宿主内部路径复用）。
func (s *pluginService) PluginCredentialAccessGranted(ctx context.Context, pluginID string) error {
	meta, err := s.pluginMeta(ctx, pluginID)
	if err != nil {
		return err
	}
	return s.requireCredentialAccess(ctx, meta)
}

// pluginCredentialSelection 读取某插件按站点记住的账号选择（site → accountID）。
func (s *pluginService) pluginCredentialSelection(ctx context.Context, pluginID string) map[string]string {
	out := map[string]string{}
	if s.settings == nil {
		return out
	}
	setting, err := s.settings.Get(ctx, pluginCredentialSelectionKeyPrefix+pluginID)
	if err != nil || setting == nil || strings.TrimSpace(setting.Value) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(setting.Value), &out); err != nil || out == nil {
		return map[string]string{}
	}
	return out
}

func (s *pluginService) savePluginCredentialSelection(ctx context.Context, pluginID string, selection map[string]string) error {
	if s.settings == nil {
		return ErrPluginCredentialStoreUnavailable
	}
	clean := make(map[string]string, len(selection))
	for site, accountID := range selection {
		site = strings.TrimSpace(site)
		accountID = strings.TrimSpace(accountID)
		if site != "" && accountID != "" {
			clean[site] = accountID
		}
	}
	key := pluginCredentialSelectionKeyPrefix + pluginID
	if len(clean) == 0 {
		return s.settings.Delete(ctx, key)
	}
	data, err := json.Marshal(clean)
	if err != nil {
		return err
	}
	return s.settings.Set(ctx, key, string(data))
}

// PluginCredentialAccounts 返回插件声明站点的已保存账号（不含 cookie）与当前选择。
func (s *pluginService) PluginCredentialAccounts(ctx context.Context, pluginID string) (map[string][]CredentialLibraryAccount, map[string]string, error) {
	meta, err := s.pluginMeta(ctx, pluginID)
	if err != nil {
		return nil, nil, err
	}
	if err := s.requireCredentialAccess(ctx, meta); err != nil {
		return nil, nil, err
	}
	creds := s.siteCredentials()
	accountsBySite := map[string][]CredentialLibraryAccount{}
	selectionOut := map[string]string{}
	selection := s.pluginCredentialSelection(ctx, pluginID)
	for _, site := range meta.CredentialSites {
		site = strings.TrimSpace(site)
		if site == "" {
			continue
		}
		items := []CredentialLibraryAccount{}
		if creds != nil {
			for _, account := range creds.ListAccounts(ctx, site) {
				items = append(items, CredentialLibraryAccount{
					Site:    account.Site,
					ID:      account.ID,
					Label:   account.Label,
					Name:    account.Name,
					Avatar:  account.Avatar,
					Source:  account.Source,
					Primary: account.Primary,
				})
				if selection[site] == account.ID {
					selectionOut[site] = account.ID
				}
			}
		}
		accountsBySite[site] = items
	}
	return accountsBySite, selectionOut, nil
}

// SetPluginCredentialAccount 为插件某站点选择要使用的已保存账号；accountID 为空 = 用站点默认账号。
// 只保存选择，不改共享凭证库里的默认账号。
func (s *pluginService) SetPluginCredentialAccount(ctx context.Context, pluginID, site, accountID string) (map[string]map[string]string, error) {
	meta, err := s.pluginMeta(ctx, pluginID)
	if err != nil {
		return nil, err
	}
	if err := s.requireCredentialAccess(ctx, meta); err != nil {
		return nil, err
	}
	site = strings.TrimSpace(site)
	accountID = strings.TrimSpace(accountID)
	if !credentialSiteDeclared(meta.CredentialSites, site) {
		return nil, ErrPluginCredentialSiteUndeclared
	}
	creds := s.siteCredentials()
	if creds == nil {
		return nil, ErrPluginCredentialStoreUnavailable
	}
	selection := s.pluginCredentialSelection(ctx, pluginID)
	if accountID == "" {
		delete(selection, site)
	} else {
		found := false
		for _, account := range creds.ListAccounts(ctx, site) {
			if account.ID == accountID {
				found = true
				break
			}
		}
		if !found {
			return nil, ErrPluginCredentialAccountNotFound
		}
		selection[site] = accountID
	}
	if err := s.savePluginCredentialSelection(ctx, pluginID, selection); err != nil {
		return nil, err
	}
	return s.siteCredentialValues(ctx, meta)
}

// applyPluginSelection 按插件选择的账号覆盖站点字段里的 cookie；账号被删时静默退回默认账号。
func applyPluginSelection(ctx context.Context, fields map[string]string, site, accountID string, creds SiteCredentialService) map[string]string {
	if fields == nil {
		fields = map[string]string{}
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" || creds == nil {
		return fields
	}
	for _, account := range creds.ListAccounts(ctx, site) {
		if account.ID == accountID {
			fields["cookie"] = account.Cookie
			return fields
		}
	}
	return fields
}

// sortedCredentialSites 稳定排序插件声明的站点，便于响应一致。
func sortedCredentialSites(sites []string) []string {
	out := make([]string, 0, len(sites))
	for _, site := range sites {
		if site = strings.TrimSpace(site); site != "" {
			out = append(out, site)
		}
	}
	sort.Strings(out)
	return out
}
