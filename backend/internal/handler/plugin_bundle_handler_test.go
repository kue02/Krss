package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/handler"
	"krss/backend/internal/service"
)

// bundleSettingsStub 最小内存设置仓储：插件包导入列表存在 settings 里，handler 测试不接真库。
type bundleSettingsStub struct{ values map[string]string }

func (s *bundleSettingsStub) Get(_ context.Context, key string) (*model.Setting, error) {
	v, ok := s.values[key]
	if !ok {
		return nil, nil
	}
	return &model.Setting{Key: key, Value: v}, nil
}
func (s *bundleSettingsStub) Set(_ context.Context, key, value string) error {
	s.values[key] = value
	return nil
}
func (s *bundleSettingsStub) SetMany(_ context.Context, values map[string]string) error {
	for k, v := range values {
		s.values[k] = v
	}
	return nil
}
func (s *bundleSettingsStub) GetByPrefix(_ context.Context, prefix string) ([]model.Setting, error) {
	var out []model.Setting
	for k, v := range s.values {
		if strings.HasPrefix(k, prefix) {
			out = append(out, model.Setting{Key: k, Value: v})
		}
	}
	return out, nil
}
func (s *bundleSettingsStub) Delete(_ context.Context, key string) error {
	delete(s.values, key)
	return nil
}
func (s *bundleSettingsStub) DeleteByPrefix(_ context.Context, prefix string) (int64, error) {
	var n int64
	for k := range s.values {
		if strings.HasPrefix(k, prefix) {
			delete(s.values, k)
			n++
		}
	}
	return n, nil
}

func newBundleHandlerServer(t *testing.T) *echo.Echo {
	t.Helper()
	registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"version":1,"plugins":[
			{"id":"bark","name":"Bark 推送","description":"推送到手机","version":"1.1.0","platforms":{}}
		]}`))
	}))
	t.Cleanup(registry.Close)
	svc := service.NewPluginService(
		plugin.NewRegistry(),
		&fakePluginRepo{},
		&bundleSettingsStub{values: map[string]string{}},
		service.WithPluginMarket(registry.URL, registry.Client()),
		service.WithPluginTopic("off"),
	)
	e := echo.New()
	handler.NewPluginHandler(svc).RegisterRoutes(e.Group("/api"))
	return e
}

func TestPluginBundleHandler_ImportAndRemove(t *testing.T) {
	bundle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"id":"starter","name":"开箱即用","description":"常用组合","plugins":[{"id":"bark"}]}`))
	}))
	defer bundle.Close()
	e := newBundleHandlerServer(t)

	rec := doPOSTJSON(t, e, "/api/plugins/market/bundles/import", `{"url":"`+bundle.URL+`"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var resp struct {
		Bundle service.MarketItem `json:"bundle"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, "imported:starter", resp.Bundle.ID)
	require.Equal(t, "bundle", resp.Bundle.Kind)
	require.True(t, resp.Bundle.Imported)

	// 导入后进入市场清单。
	rec = doGET(t, e, "/api/plugins/market")
	require.Equal(t, http.StatusOK, rec.Code)
	var market struct {
		Plugins []service.MarketItem `json:"plugins"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &market))
	require.NotEmpty(t, market.Plugins)
	require.Equal(t, "imported:starter", market.Plugins[0].ID)

	// 移除导入：204，清单里不再有它。
	req := httptest.NewRequest(http.MethodDelete, "/api/plugins/market/bundles/imported?url="+url.QueryEscape(bundle.URL), nil)
	delRec := httptest.NewRecorder()
	e.ServeHTTP(delRec, req)
	require.Equal(t, http.StatusNoContent, delRec.Code)
	rec = doGET(t, e, "/api/plugins/market")
	require.Equal(t, http.StatusOK, rec.Code)
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &market))
	for _, it := range market.Plugins {
		require.NotEqual(t, "imported:starter", it.ID)
	}
}

func TestPluginBundleHandler_ImportBadRequest(t *testing.T) {
	e := newBundleHandlerServer(t)
	rec := doPOSTJSON(t, e, "/api/plugins/market/bundles/import", `{"url":"ftp://example.com/a.json"}`)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	rec = doPOSTJSON(t, e, "/api/plugins/market/bundles/import", `{}`)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "缺少插件包链接")
	rec = doPOSTJSON(t, e, "/api/plugins/market/bundles/import", `{not json`)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "请求格式不正确")
}
