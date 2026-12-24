package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/service"
)

type stubFavoriteService struct {
	service.FavoriteService
	syncAccount func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error)
}

func (s *stubFavoriteService) SyncAccount(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
	return s.syncAccount(ctx, source, accountID)
}

func TestFavoriteHandler_RefreshAccount(t *testing.T) {
	newServer := func(svc service.FavoriteService) *echo.Echo {
		e := echo.New()
		h := NewFavoriteHandler(svc)
		h.RegisterRoutes(e.Group("/api"))
		return e
	}

	t.Run("200 刷新成功返回结果", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				require.Equal(t, "bilibili", source)
				require.Equal(t, "pub_1", accountID)
				return service.FavoriteSyncResult{Source: source, Added: 2, Total: 2}, nil
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/pub_1/refresh", strings.NewReader(`{"source":"bilibili"}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusOK, rec.Code)
		require.Contains(t, rec.Body.String(), `"added":2`)
		require.Contains(t, rec.Body.String(), `"total":2`)
	})

	t.Run("400 请求体不是合法 JSON", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				t.Fatal("请求格式错误时不应调用 service")
				return service.FavoriteSyncResult{}, nil
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/pub_1/refresh", strings.NewReader(`{bad`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("400 空白账号 id", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				t.Fatal("空白账号 id 不应调用 service")
				return service.FavoriteSyncResult{}, nil
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/%20%20/refresh", strings.NewReader(`{"source":"bilibili"}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("404 账号不存在", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				return service.FavoriteSyncResult{}, service.ErrFavoriteAccountNotFound
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/ck_missing/refresh", strings.NewReader(`{"source":"bilibili"}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusNotFound, rec.Code)
	})

	t.Run("404 公开账号不存在", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				return service.FavoriteSyncResult{}, service.ErrFavoritePublicAccountNotFound
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/pub_missing/refresh", strings.NewReader(`{"source":"zhihu"}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusNotFound, rec.Code)
	})

	t.Run("502 适配器/外部错误透传", func(t *testing.T) {
		svc := &stubFavoriteService{
			syncAccount: func(ctx context.Context, source, accountID string) (service.FavoriteSyncResult, error) {
				return service.FavoriteSyncResult{}, errors.New("平台登录已过期")
			},
		}
		e := newServer(svc)
		req := httptest.NewRequest(http.MethodPost, "/api/favorites/accounts/ck_1/refresh", strings.NewReader(`{"source":"bilibili"}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()

		e.ServeHTTP(rec, req)

		require.Equal(t, http.StatusBadGateway, rec.Code)
		require.Contains(t, rec.Body.String(), "平台登录已过期")
	})
}
