package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/service"
)

// TestSiteCredentialService_MaskedReadWrite 站点凭证：写明文、读掩码、GetRaw 拿明文。
func TestSiteCredentialService_MaskedReadWrite(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	require.NoError(t, svc.Set(ctx, service.SiteBilibili, map[string]string{"cookie": "SESSDATA=plain"}))

	// 落库键是 site.<site>.<field>，跨插件共享。
	stored, err := stub.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.NotNil(t, stored)
	require.Equal(t, "SESSDATA=plain", stored.Value)

	// Get 只回掩码，绝不回显明文。
	masked, err := svc.Get(ctx, service.SiteBilibili)
	require.NoError(t, err)
	require.Equal(t, service.PluginMaskedValue, masked["cookie"])
	require.NotContains(t, masked, "SESSDATA")

	// GetRaw 后端内部可用，拿的是明文。
	raw, err := svc.GetRaw(ctx, service.SiteBilibili)
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=plain", raw["cookie"])
}

// TestSiteCredentialService_SetMaskedKeepsOldAndEmptyDeletes 掩码=不改，空值=删键。
func TestSiteCredentialService_SetMaskedKeepsOldAndEmptyDeletes(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	require.NoError(t, svc.Set(ctx, service.SiteZhihu, map[string]string{"cookie": "ZHIHU=old"}))
	// 回传掩码 = 用户没改，保留原值。
	require.NoError(t, svc.Set(ctx, service.SiteZhihu, map[string]string{"cookie": service.PluginMaskedValue}))
	raw, err := svc.GetRaw(ctx, service.SiteZhihu)
	require.NoError(t, err)
	require.Equal(t, "ZHIHU=old", raw["cookie"])

	// 空值 = 删除该字段。
	require.NoError(t, svc.Set(ctx, service.SiteZhihu, map[string]string{"cookie": "   "}))
	raw, err = svc.GetRaw(ctx, service.SiteZhihu)
	require.NoError(t, err)
	require.NotContains(t, raw, "cookie")
}

// TestSiteCredentialService_Delete 清空整站凭证。
func TestSiteCredentialService_Delete(t *testing.T) {
	ctx := context.Background()
	stub := newSettingsStub()
	svc := service.NewSiteCredentialService(stub)

	require.NoError(t, svc.Set(ctx, service.SiteBilibili, map[string]string{"cookie": "a", "token": "b"}))
	require.NoError(t, svc.Delete(ctx, service.SiteBilibili))
	raw, err := svc.GetRaw(ctx, service.SiteBilibili)
	require.NoError(t, err)
	require.Empty(t, raw)
}

// TestSiteCredentialService_InvalidName 站点/字段名里的 "." 会串键空间，必须拒。
func TestSiteCredentialService_InvalidName(t *testing.T) {
	ctx := context.Background()
	svc := service.NewSiteCredentialService(newSettingsStub())

	require.Error(t, svc.Set(ctx, "bili.bili", map[string]string{"cookie": "x"}))
	require.Error(t, svc.Set(ctx, service.SiteBilibili, map[string]string{"co.okie": "x"}))
	_, err := svc.Get(ctx, "a.b")
	require.Error(t, err)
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
		CredentialSites: []string{service.SiteBilibili},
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
	require.Contains(t, got, service.SiteBilibili, "只回声明过的站点")
	require.NotContains(t, got, service.SiteZhihu, "未声明的站点绝不外吐")
	require.Equal(t, "SESSDATA=secret", got[service.SiteBilibili]["cookie"], "端点回真值，插件要直接用")

	empty, err := provider.PluginCredentials(ctx, "plain")
	require.NoError(t, err)
	require.Empty(t, empty, "未声明 credentialSites ⇒ 空")

	_, err = provider.PluginCredentials(ctx, "missing")
	require.ErrorIs(t, err, service.ErrPluginNotFound)

	// 写：只允许声明过的站点；未声明 403 语义的错误。
	out, err := provider.PutPluginCredentials(ctx, "comments", service.SiteBilibili, map[string]string{"cookie": "SESSDATA=new"})
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=new", out[service.SiteBilibili]["cookie"], "写后返回真值")
	raw, err := stub.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=new", raw.Value)

	_, err = provider.PutPluginCredentials(ctx, "comments", service.SiteZhihu, map[string]string{"cookie": "x"})
	require.ErrorIs(t, err, service.ErrPluginCredentialSiteUndeclared, "未声明站点写也拒绝")
	_, err = provider.PutPluginCredentials(ctx, "plain", service.SiteBilibili, map[string]string{"cookie": "x"})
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
