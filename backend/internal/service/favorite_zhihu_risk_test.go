package service_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

func TestFavoriteService_ZhihuRiskControlCooldown(t *testing.T) {
	db := testutil.NewTestDB(t)
	ctx := context.Background()
	favRepo := repository.NewFavoriteRepository(db)
	settingsRepo := repository.NewSettingsRepository(db)
	credService := service.NewSiteCredentialService(settingsRepo)
	_, err := credService.AddCookie(ctx, model.FavoriteSourceZhihu, "专治拉黑dog", "z_c0=test-cookie")
	require.NoError(t, err)

	riskCalls := 0
	riskServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		riskCalls++
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, `{"error":{"code":40352,"message":"系统监测到您的网络环境存在异常，请完成验证","need_login":false}}`)
	}))
	defer riskServer.Close()

	adapter := &stubFavoriteAdapter{
		id: model.FavoriteSourceZhihu,
		fetchItems: []model.Favorite{{
			SourceItemID: "a1",
			Title:        "知乎回答",
			URL:          "https://www.zhihu.com/question/1/answer/2",
			SavedAt:      time.Unix(1700000000, 0).UTC(),
		}},
	}
	readability := &stubFavoriteReadability{content: "<article>不应该走 HTML 抓取</article>"}
	favService := service.NewFavoriteService(favRepo, settingsRepo, credService, nil).
		WithAdapter(adapter).
		WithZhihuContentBaseURL(riskServer.URL).
		WithReadability(readability)

	results, err := favService.Sync(ctx, model.FavoriteSourceZhihu)
	require.NoError(t, err)
	require.Empty(t, results[0].Error)
	require.Equal(t, 1, results[0].Added)
	require.Len(t, adapter.cookies, 1)

	list, err := favService.List(ctx, repository.FavoriteListParams{Source: model.FavoriteSourceZhihu})
	require.NoError(t, err)
	require.Len(t, list.Items, 1)
	articleID := list.Items[0].ID

	// 首次遇到 40352：明确报风控（不是登录过期），不抓 HTML，并写入 10 分钟冷却。
	_, err = favService.ResolveContent(ctx, articleID)
	require.ErrorIs(t, err, service.ErrFavoriteRiskControl)
	require.Contains(t, err.Error(), "40352")
	require.NotContains(t, err.Error(), "未登录")
	require.Equal(t, 1, riskCalls)
	require.Zero(t, readability.calls, "知乎正文失败后不应再抓 zhuanlan/www HTML")

	// 冷却期内再次打开：直接返回冷却提示，不再请求知乎。
	_, err = favService.ResolveContent(ctx, articleID)
	require.ErrorIs(t, err, service.ErrFavoriteRiskControl)
	require.Contains(t, err.Error(), "已暂停请求")
	require.Equal(t, 1, riskCalls)
	require.Zero(t, readability.calls)

	// 冷却期内同步：同样跳过直连适配器，错误文案用账号昵称而非「Cookie 账号 1」。
	results, err = favService.Sync(ctx, model.FavoriteSourceZhihu)
	require.NoError(t, err)
	require.NotEmpty(t, results[0].Error)
	require.Contains(t, results[0].Error, "专治拉黑dog")
	require.NotContains(t, results[0].Error, "Cookie 账号")
	require.Len(t, adapter.cookies, 1)

	// 旧版本落盘的「Cookie 账号 1」错误（且把 403 误报成登录过期）在 Status 里直接清掉，等下次同步重算。
	require.NoError(t, settingsRepo.Set(ctx, "favorites.sync.zhihu", `{"lastError":"Cookie 账号 1：未登录或登录已过期"}`))
	statuses, err := favService.Status(ctx)
	require.NoError(t, err)
	found := false
	for _, st := range statuses {
		if st.Source == model.FavoriteSourceZhihu {
			found = true
			require.Empty(t, st.LastError)
			require.NotContains(t, st.LastError, "Cookie 账号")
		}
	}
	require.True(t, found)
}
