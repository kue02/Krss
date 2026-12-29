package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/service"
)

func secretSettingsSchema(key string) *plugin.SettingsSchema {
	return &plugin.SettingsSchema{Groups: []plugin.SchemaGroup{{
		ID: "general", Title: "General",
		Fields: []plugin.SchemaField{{Key: key, Type: "password", Secret: true}},
	}}}
}

// TestUnifiedCredentials_DerivedSiteAndAutoPool 固定域名插件从 network.hosts 推导站点，
// 保存 secret 设置后自动入池，并把插件选择绑定到新账号；凭证库只暴露掩码字段。
func TestUnifiedCredentials_DerivedSiteAndAutoPool(t *testing.T) {
	ctx := context.Background()
	f := newPluginCredentialFixture(t, plugin.Meta{
		ID: "deepl", Name: "DeepL", Builtin: true,
		Permissions: []string{plugin.PermissionCredentials},
		Network:     &plugin.NetworkConfig{Hosts: []string{"api-free.deepl.com", "api.deepl.com"}},
		Settings:    secretSettingsSchema("api_key"),
	})
	creds := f.creds

	_, err := f.svc.PutSettings(ctx, "deepl", map[string]string{"api_key": "sk-deepl-1"})
	require.NoError(t, err)

	fields := creds.GetFields(ctx, "deepl.com")
	require.Equal(t, "sk-deepl-1", fields["api_key"])

	provider := f.svc.(interface {
		PluginCredentials(context.Context, string) (map[string]map[string]string, error)
	})
	got, err := provider.PluginCredentials(ctx, "deepl")
	require.NoError(t, err)
	require.Equal(t, "sk-deepl-1", got["deepl.com"]["api_key"])

	lib, err := creds.ListCredentialLibrary(ctx)
	require.NoError(t, err)
	var found bool
	for _, site := range lib.Sites {
		if site.Site != "deepl.com" {
			continue
		}
		found = true
		require.Len(t, site.Accounts, 1)
		require.Equal(t, service.PluginMaskedValue, site.Accounts[0].Fields["api_key"])
		require.NotContains(t, site.Accounts[0].Fields["api_key"], "sk-deepl")
	}
	require.True(t, found)
}

// TestUnifiedCredentials_AutoPoolRequiresDeclaredPermission 没有声明 credentials 权限的插件
// 保存敏感设置时不能自动进入共享凭证库。
func TestUnifiedCredentials_AutoPoolRequiresDeclaredPermission(t *testing.T) {
	ctx := context.Background()
	f := newPluginCredentialFixture(t, plugin.Meta{
		ID: "deepl", Name: "DeepL", Builtin: true,
		Network:  &plugin.NetworkConfig{Hosts: []string{"api.deepl.com"}},
		Settings: secretSettingsSchema("api_key"),
	})
	_, err := f.svc.PutSettings(ctx, "deepl", map[string]string{"api_key": "sk-no-perm"})
	require.NoError(t, err)
	require.Empty(t, f.creds.GetFields(ctx, "deepl.com")["api_key"])
}

// TestUnifiedCredentials_SelfHostedURLAcrossSubdomains 自托管插件通过 credentialSiteFrom 设置项
// 推导站点（保留端口），不同实例之间不共享账号。
func TestUnifiedCredentials_SelfHostedURLAcrossSubdomains(t *testing.T) {
	ctx := context.Background()
	f := newPluginCredentialFixture(t, plugin.Meta{
		ID: "miniflux", Name: "Miniflux", Builtin: true,
		Permissions:        []string{plugin.PermissionCredentials},
		Network:            &plugin.NetworkConfig{Hosts: []string{"*"}},
		CredentialSiteFrom: "serverUrl",
		Settings:           secretSettingsSchema("apiToken"),
	})
	_, err := f.svc.PutSettings(ctx, "miniflux", map[string]string{
		"serverUrl": "http://127.0.0.1:8080/", "apiToken": "mfx-token",
	})
	require.NoError(t, err)
	require.Equal(t, "mfx-token", f.creds.GetFields(ctx, "127.0.0.1:8080")["apiToken"])
	require.Empty(t, f.creds.GetFields(ctx, "127.0.0.1")["apiToken"])

	_, err = f.svc.PutSettings(ctx, "miniflux", map[string]string{
		"serverUrl": "https://reader.example.org/", "apiToken": "mfx-token-2",
	})
	require.NoError(t, err)
	require.Equal(t, "mfx-token-2", f.creds.GetFields(ctx, "reader.example.org")["apiToken"])
	require.Empty(t, f.creds.GetFields(ctx, "example.org")["apiToken"], "自托管实例不能被折叠成注册域")

	// 同注册域下的另一个实例必须独立存账号，不串读。
	readerAccount, err := f.creds.SaveAccountFields(ctx, "reader.example.org", "我的阅读器", "user", map[string]string{
		"apiToken": "mfx-reader-main", "extra": "reader-only",
	}, true)
	require.NoError(t, err)
	otherAccount, err := f.creds.SaveAccountFields(ctx, "other.example.org", "另一个实例", "user", map[string]string{
		"apiToken": "mfx-token-3", "extra": "other-only",
	}, true)
	require.NoError(t, err)
	require.NotEqual(t, readerAccount.ID, otherAccount.ID)
	readerFields := f.creds.GetFields(ctx, "reader.example.org")
	otherFields := f.creds.GetFields(ctx, "other.example.org")
	require.Equal(t, "reader-only", readerFields["extra"])
	require.Equal(t, "other-only", otherFields["extra"])
	require.NotContains(t, readerFields["extra"], "other")
	require.NotContains(t, otherFields["extra"], "reader")

	// 插件设置页返回的站点键与凭证库站点键一致；纯站点字符串也应能选中自托管实例账号。
	provider := f.svc.(interface {
		PluginCredentialAccounts(context.Context, string) (map[string][]service.CredentialLibraryAccount, map[string]string, error)
		SetPluginCredentialAccount(context.Context, string, string, string) (map[string]map[string]string, error)
	})
	selected, err := provider.SetPluginCredentialAccount(ctx, "miniflux", "reader.example.org", readerAccount.ID)
	require.NoError(t, err)
	require.Equal(t, "mfx-reader-main", selected["reader.example.org"]["apiToken"])
	accounts, _, err := provider.PluginCredentialAccounts(ctx, "miniflux")
	require.NoError(t, err)
	require.NotEmpty(t, accounts["reader.example.org"])
}

// TestUnifiedCredentials_MultiFieldAccountsAndPrimaryIsolation 同站点多账号任意字段；插件单独
// 选择账号后，站点默认账号切换不会反向覆盖该插件的设置。
func TestUnifiedCredentials_MultiFieldAccountsAndPrimaryIsolation(t *testing.T) {
	ctx := context.Background()
	f := newPluginCredentialFixture(t, plugin.Meta{
		ID: "deepl", Name: "DeepL", Builtin: true,
		Permissions: []string{plugin.PermissionCredentials},
		Network:     &plugin.NetworkConfig{Hosts: []string{"api.deepl.com"}},
		Settings:    secretSettingsSchema("api_key"),
	})
	creds := f.creds
	primary, err := creds.SaveAccountFields(ctx, "deepl.com", "主账号", "user", map[string]string{
		"api_key": "sk-primary", "team_token": "team-1",
	}, true)
	require.NoError(t, err)
	require.NotEmpty(t, primary.ID)

	_, err = f.svc.PutSettings(ctx, "deepl", map[string]string{"api_key": "sk-plugin"})
	require.NoError(t, err)

	// 凭证库里切默认账号（主账号改 key）：已单独选账号的插件保持原值。
	_, err = creds.UpdateAccountFields(ctx, "deepl.com", primary.ID, map[string]string{"api_key": "sk-primary-new", "team_token": ""})
	require.NoError(t, err)
	var updated *service.FavoriteCookieAccount
	for _, account := range creds.ListAccounts(ctx, "deepl.com") {
		if account.ID == primary.ID {
			a := account
			updated = &a
		}
	}
	require.NotNil(t, updated)
	require.Equal(t, "sk-primary-new", updated.Fields["api_key"])
	require.NotContains(t, updated.Fields, "team_token")

	sync := f.svc.(interface {
		SyncPluginSettingsFromSiteCredentials(context.Context, string)
	})
	sync.SyncPluginSettingsFromSiteCredentials(ctx, "https://api.deepl.com/")
	raw, ok := f.svc.PluginSetting(ctx, "deepl", "api_key")
	require.True(t, ok)
	require.Equal(t, "sk-plugin", raw, "插件单独选择的账号不应被默认账号覆盖")

	// 删掉插件所选账号后，回退站点默认账号并回写。
	_, err = f.svc.PutSettings(ctx, "deepl", map[string]string{"api_key": ""})
	require.NoError(t, err)
	lib, err := creds.ListCredentialLibrary(ctx)
	require.NoError(t, err)
	require.NotEmpty(t, lib.Sites)
}
