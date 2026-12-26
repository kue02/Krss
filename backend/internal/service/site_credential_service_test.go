package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/service"
)

// TestSiteCredentialService_CookieReadWrite 站点凭证：写主账号 Cookie、读回配置与账号列表。
func TestSiteCredentialService_CookieReadWrite(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	require.NoError(t, svc.SetCookie(ctx, "bilibili", "SESSDATA=plain"))

	// 落库键是 site.<site>.cookie，跨插件共享。
	stored, err := stub.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.NotNil(t, stored)
	require.Equal(t, "SESSDATA=plain", stored.Value)

	got, err := svc.Get(ctx, "bilibili")
	require.NoError(t, err)
	require.True(t, got.Configured)
	require.Equal(t, "SESSDATA=plain", got.Cookie)
	require.Equal(t, "SESSDATA=plain", svc.GetCookie(ctx, "bilibili"))
	require.Len(t, got.Accounts, 1)
	require.True(t, got.Accounts[0].Primary)
}

// TestSiteCredentialService_AddCookieMultiAccount 同一站点多账号：去重 + 主账号切换。
func TestSiteCredentialService_AddCookieMultiAccount(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	first, err := svc.AddCookie(ctx, "zhihu", "主号", "ZHIHU=old")
	require.NoError(t, err)
	require.True(t, first.Primary)

	second, err := svc.AddCookie(ctx, "zhihu", "小号", "ZHIHU=new")
	require.NoError(t, err)
	require.True(t, second.Primary)
	require.NotEqual(t, first.ID, second.ID)

	// 同值再加只去重，不重复创建账号。
	again, err := svc.AddCookie(ctx, "zhihu", "", "ZHIHU=new")
	require.NoError(t, err)
	require.Equal(t, second.ID, again.ID)

	require.Equal(t, "ZHIHU=new", svc.GetCookie(ctx, "zhihu"))
	require.Equal(t, []string{"ZHIHU=new", "ZHIHU=old"}, svc.GetCookies(ctx, "zhihu"))

	// 删主账号：顺延到下一个账号。
	require.NoError(t, svc.DeleteCookieAccount(ctx, "zhihu", second.ID))
	require.Equal(t, "ZHIHU=old", svc.GetCookie(ctx, "zhihu"))
}

// TestSiteCredentialService_ClearAndUnsupported 空串 = 清空整站；不支持的站点/站点名直接拒。
func TestSiteCredentialService_ClearAndUnsupported(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	require.NoError(t, svc.SetCookie(ctx, "bilibili", "SESSDATA=a"))
	require.NoError(t, svc.SetCookie(ctx, "bilibili", ""))
	require.Equal(t, "", svc.GetCookie(ctx, "bilibili"))

	require.ErrorIs(t, svc.SetCookie(ctx, "bili.bili", "x"), service.ErrUnsupportedCredentialSite)
	_, err := svc.Get(ctx, "a.b")
	require.ErrorIs(t, err, service.ErrUnsupportedCredentialSite)
}

// TestPluginCredentials_OnlyDeclaredSites 插件只拿到自己 manifest.credentialSites 声明过的站点。
func TestPluginCredentials_OnlyDeclaredSites(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	require.NoError(t, stub.Set(ctx, "site.bilibili.cookie", "SESSDATA=secret"))
	require.NoError(t, stub.Set(ctx, "site.zhihu.cookie", "ZHIHU=secret"))

	reg := plugin.NewRegistry()
	declared := fakePluginWithAction{meta: plugin.Meta{
		ID: "comments", Name: "comments", Builtin: true,
		CredentialSites: []string{"bilibili"},
	}, action: fakeAction{id: "noop"}}
	require.NoError(t, reg.Register(declared))
	undeclared := fakePluginWithAction{meta: plugin.Meta{ID: "plain", Name: "plain", Builtin: true}, action: fakeAction{id: "noop"}}
	require.NoError(t, reg.Register(undeclared))

	svc := service.NewPluginService(reg, newFakePluginRepo(), stub,
		service.WithSiteCredentials(service.NewSiteCredentialService(stub)))
	provider, ok := svc.(interface {
		PluginCredentials(context.Context, string) (map[string]map[string]string, error)
		PutPluginCredentials(context.Context, string, string, map[string]string) (map[string]map[string]string, error)
	})
	require.True(t, ok, "真 pluginService 必须实现站点凭证读写")

	got, err := provider.PluginCredentials(ctx, "comments")
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Contains(t, got, "bilibili", "只回声明过的站点")
	require.NotContains(t, got, "zhihu", "未声明的站点绝不外吐")
	require.Equal(t, "SESSDATA=secret", got["bilibili"]["cookie"], "端点回真值，插件要直接用")

	empty, err := provider.PluginCredentials(ctx, "plain")
	require.NoError(t, err)
	require.Empty(t, empty, "未声明 credentialSites ⇒ 空")

	_, err = provider.PluginCredentials(ctx, "missing")
	require.ErrorIs(t, err, service.ErrPluginNotFound)

	// 写：只允许声明过的站点；未声明 403 语义的错误。
	out, err := provider.PutPluginCredentials(ctx, "comments", "bilibili", map[string]string{"cookie": "SESSDATA=new"})
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=new", out["bilibili"]["cookie"], "写后返回真值")
	raw, err := stub.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=new", raw.Value)

	_, err = provider.PutPluginCredentials(ctx, "comments", "zhihu", map[string]string{"cookie": "x"})
	require.ErrorIs(t, err, service.ErrPluginCredentialSiteUndeclared, "未声明站点写也拒绝")
	_, err = provider.PutPluginCredentials(ctx, "plain", "bilibili", map[string]string{"cookie": "x"})
	require.ErrorIs(t, err, service.ErrPluginCredentialSiteUndeclared)
}

// TestCatalog_CarriesTierAndSource 已安装清单也带来源（契约 v2）：内置=builtin，外部按记录反推。
func TestCatalog_CarriesTierAndSource(t *testing.T) {
	ctx := context.Background()
	reg := plugin.NewRegistry()
	require.NoError(t, reg.Register(fakePluginWithAction{meta: plugin.Meta{ID: "builtin-x", Name: "内置", Builtin: true}, action: fakeAction{id: "noop"}}))
	require.NoError(t, reg.Register(fakePluginWithAction{meta: plugin.Meta{ID: "ext-x", Name: "外部"}, action: fakeAction{id: "noop"}}))
	stub := newSettingsStub()
	require.NoError(t, stub.Set(ctx, "plugin.ext-x.source", "https://third/r.json"))

	svc := service.NewPluginService(reg, newFakePluginRepo(), stub)
	items, err := svc.Catalog(ctx)
	require.NoError(t, err)
	byID := map[string]plugin.CatalogItem{}
	for _, it := range items {
		byID[it.ID] = it
	}
	require.Equal(t, "builtin", byID["builtin-x"].Tier)
	require.Equal(t, "thirdparty", byID["ext-x"].Tier)
	require.Equal(t, "https://third/r.json", byID["ext-x"].Source)
}
