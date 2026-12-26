package service_test

import (
	"context"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/service"
)

// originalSiteStub 测试用：实现 OriginalSiteRenderer 的最小插件。
type originalSiteStub struct {
	id     string
	match  func(u *url.URL) bool
	panics bool
	calls  *int
}

func (p *originalSiteStub) Meta() plugin.Meta { return plugin.Meta{ID: p.id, Builtin: true} }
func (p *originalSiteStub) Actions() []plugin.Action { return nil }
func (p *originalSiteStub) SettingsSections() []plugin.SettingsSection { return nil }
func (p *originalSiteStub) EntryProcessors() []plugin.EntryProcessor { return nil }
func (p *originalSiteStub) FetchClassifiers() []plugin.FetchClassifier { return nil }
func (p *originalSiteStub) ID() string                                  { return p.id }
func (p *originalSiteStub) MatchOriginalSite(_ context.Context, u *url.URL) bool {
	if p.calls != nil {
		*p.calls++
	}
	if p.panics {
		panic("boom")
	}
	return p.match != nil && p.match(u)
}
func (p *originalSiteStub) RenderOriginalSite(context.Context, *url.URL, []byte) (string, error) {
	return "", nil
}

func newOriginalSiteFixture(t *testing.T, plugins ...*originalSiteStub) service.PluginService {
	t.Helper()
	reg := plugin.NewRegistry()
	for _, p := range plugins {
		require.NoError(t, reg.Register(p))
	}
	return service.NewPluginService(reg, newFakePluginRepo(), newSettingsStub())
}

func matchOriginalSite(t *testing.T, svc service.PluginService, raw string) (string, bool) {
	t.Helper()
	m, ok := svc.(service.OriginalSiteMatcher)
	require.True(t, ok, "PluginService 必须实现 OriginalSiteMatcher")
	return m.OriginalSiteMatch(context.Background(), raw)
}

func TestOriginalSiteMatch_HitsMatchingPlugin(t *testing.T) {
	svc := newOriginalSiteFixture(t, &originalSiteStub{
		id: "wechatread",
		match: func(u *url.URL) bool {
			return u.Host == "mp.weixin.qq.com"
		},
	})

	pluginID, matched := matchOriginalSite(t, svc, "https://mp.weixin.qq.com/s/abc?__biz=xyz")
	require.True(t, matched)
	require.Equal(t, "wechatread", pluginID)
}

func TestOriginalSiteMatch_NoMatch(t *testing.T) {
	svc := newOriginalSiteFixture(t, &originalSiteStub{
		id: "other-read",
		match: func(u *url.URL) bool {
			return u.Host == "example.com"
		},
	})

	pluginID, matched := matchOriginalSite(t, svc, "https://news.example.org/article/1")
	require.False(t, matched)
	require.Empty(t, pluginID)
}

func TestOriginalSiteMatch_InvalidURL(t *testing.T) {
	svc := newOriginalSiteFixture(t, &originalSiteStub{
		id: "wechatread",
		match: func(u *url.URL) bool {
			return u.Host == "mp.weixin.qq.com"
		},
	})

	for _, raw := range []string{"", "   ", "not a url", "ftp://mp.weixin.qq.com/x", "https://", "mp.weixin.qq.com/abc"} {
		pluginID, matched := matchOriginalSite(t, svc, raw)
		require.False(t, matched, "输入 %q 应未命中", raw)
		require.Empty(t, pluginID)
	}
}

func TestOriginalSiteMatch_DisabledPluginSkipped(t *testing.T) {
	ctx := context.Background()
	p := &originalSiteStub{
		id: "off-read",
		match: func(u *url.URL) bool {
			return u.Host == "mp.weixin.qq.com"
		},
	}
	svc := newOriginalSiteFixture(t, p)
	_, err := svc.SetEnabled(ctx, "off-read", false)
	require.NoError(t, err)

	pluginID, matched := matchOriginalSite(t, svc, "https://mp.weixin.qq.com/s/abc")
	require.False(t, matched)
	require.Empty(t, pluginID)
}

func TestOriginalSiteMatch_RegistryOrderWins(t *testing.T) {
	var firstCalls, secondCalls int
	// 注册表按插件 id 排序：a-first 应排在 b-first 之前，首个命中即返回。
	svc := newOriginalSiteFixture(t,
		&originalSiteStub{id: "b-first", match: func(u *url.URL) bool { return true }, calls: &secondCalls},
		&originalSiteStub{id: "a-first", match: func(u *url.URL) bool { return true }, calls: &firstCalls},
	)

	pluginID, matched := matchOriginalSite(t, svc, "https://example.com/post/1")
	require.True(t, matched)
	require.Equal(t, "a-first", pluginID)
	require.Equal(t, 1, firstCalls)
	require.Zero(t, secondCalls)
}

func TestOriginalSiteMatch_PanicIsolated(t *testing.T) {
	svc := newOriginalSiteFixture(t,
		&originalSiteStub{id: "zzz-panicky", match: func(u *url.URL) bool { return true }, panics: true},
		&originalSiteStub{id: "a-rescue", match: func(u *url.URL) bool { return true }},
	)

	pluginID, matched := matchOriginalSite(t, svc, "https://example.com/post/1")
	require.True(t, matched)
	require.Equal(t, "a-rescue", pluginID)
}
