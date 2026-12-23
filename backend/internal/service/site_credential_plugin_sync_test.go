package service_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

type stubPluginHost struct {
	values map[string]string
	err    error
	calls  []string
}

func (h *stubPluginHost) GetSettings(_ context.Context, id string) (map[string]string, error) {
	h.calls = append(h.calls, id)
	if h.err != nil {
		return nil, h.err
	}
	return h.values, nil
}

type stubPluginWriter struct {
	calls []map[string]string
	ids   []string
	err   error
}

func (w *stubPluginWriter) PutSettings(_ context.Context, id string, values map[string]string) (service.PluginSettingsResult, error) {
	w.ids = append(w.ids, id)
	clone := make(map[string]string, len(values))
	for k, v := range values {
		clone[k] = v
	}
	w.calls = append(w.calls, clone)
	if w.err != nil {
		return service.PluginSettingsResult{}, w.err
	}
	return service.PluginSettingsResult{Values: values}, nil
}

func TestSiteCredential_PrefersPluginHostAndCaches(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	settingsRepo := repository.NewSettingsRepository(db)

	// DB 里有旧的统一键与旧插件键，但外部插件进程里的新 Cookie 才是唯一真源
	require.NoError(t, settingsRepo.Set(ctx, "site.zhihu.cookie", "z_c0=stale"))
	require.NoError(t, settingsRepo.Set(ctx, "plugin.zhihucomments.zhihu_cookie", "z_c0=db-old"))
	host := &stubPluginHost{values: map[string]string{"zhihu_cookie": " z_c0=from-plugin "}}
	cred := service.NewSiteCredentialService(settingsRepo,
		service.WithSiteCredentialPluginHost(host),
	)

	cookie := cred.GetCookie(ctx, "zhihu")
	require.Equal(t, "z_c0=from-plugin", cookie)
	require.Equal(t, []string{"zhihucomments"}, host.calls)

	// 读到的插件 Cookie 会缓存到 site.zhihu.cookie，插件停机时也能兜底
	cached, err := settingsRepo.Get(ctx, "site.zhihu.cookie")
	require.NoError(t, err)
	require.Equal(t, "z_c0=from-plugin", cached.Value)

	// 插件里显式清空（退出登录）→ 返回空，同时清掉缓存，不再回落到旧值
	host.values = map[string]string{"zhihu_cookie": ""}
	require.Empty(t, cred.GetCookie(ctx, "zhihu"))
	cached, err = settingsRepo.Get(ctx, "site.zhihu.cookie")
	require.NoError(t, err)
	require.Nil(t, cached)

	// 插件宿主不可用（未运行/未安装）→ 回退到 DB 旧键
	host.err = errors.New("plugin not running")
	require.Equal(t, "z_c0=db-old", cred.GetCookie(ctx, "zhihu"))

	// 不支持的站点直接空，不碰插件
	require.Empty(t, cred.GetCookie(ctx, "weibo"))
}

func TestSiteCredential_WriteAndDeleteMirrorToPlugin(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	settingsRepo := repository.NewSettingsRepository(db)
	writer := &stubPluginWriter{}
	cred := service.NewSiteCredentialService(settingsRepo,
		service.WithSiteCredentialPluginWriter(writer),
	)

	require.NoError(t, cred.SetCookie(ctx, "bilibili", " SESSDATA=abc; bili_jct=xyz "))
	require.Len(t, writer.calls, 1)
	require.Equal(t, []string{"bilicomments"}, writer.ids)
	require.Equal(t, "SESSDATA=abc; bili_jct=xyz", writer.calls[0]["bili_cookie"])

	site, err := settingsRepo.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=abc; bili_jct=xyz", site.Value)
	legacy, err := settingsRepo.Get(ctx, "plugin.bilicomments.bili_cookie")
	require.NoError(t, err)
	require.Equal(t, "SESSDATA=abc; bili_jct=xyz", legacy.Value)

	// 退出登录：DB 两处清空，并把空串回写插件
	require.NoError(t, cred.DeleteCookie(ctx, "bilibili"))
	require.Len(t, writer.calls, 2)
	require.Equal(t, "", writer.calls[1]["bili_cookie"])
	site, err = settingsRepo.Get(ctx, "site.bilibili.cookie")
	require.NoError(t, err)
	require.Nil(t, site)
	legacy, err = settingsRepo.Get(ctx, "plugin.bilicomments.bili_cookie")
	require.NoError(t, err)
	require.Nil(t, legacy)

	// 插件写入失败不阻塞系统级凭证保存（读路径仍可用统一键兜底）
	writer.err = errors.New("plugin down")
	require.NoError(t, cred.SetCookie(ctx, "zhihu", "z_c0=still-saved"))
	require.Equal(t, "z_c0=still-saved", cred.GetCookie(ctx, "zhihu"))
}
