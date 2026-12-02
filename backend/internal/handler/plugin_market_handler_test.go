package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/handler"
	"krss/backend/internal/repository"
	"krss/backend/internal/service"
)

// fakePluginRepo 最小 PluginRepository：市场清单只需要 List（无记录即可）。
type fakePluginRepo struct{ states []repository.PluginState }

func (f *fakePluginRepo) List(context.Context) ([]repository.PluginState, error) {
	return f.states, nil
}
func (f *fakePluginRepo) Upsert(context.Context, string, bool) error { return nil }
func (f *fakePluginRepo) Delete(context.Context, string) error       { return nil }

const handlerRegistryJSON = `{"version":1,"plugins":[
 {"id":"bark","name":"Bark 推送","description":"推送到手机","version":"1.1.0",
  "platforms":{"darwin-arm64":{"url":"https://example.com/bark.zip","sha256":"abc"}}},
 {"id":"rsshub","name":"RSSHub","description":"实例适配","version":"1.0.0","platforms":{}}
]}`

func newMarketServer(t *testing.T) *echo.Echo {
	t.Helper()
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(handlerRegistryJSON))
	}))
	t.Cleanup(ts.Close)
	registry := plugin.NewRegistry()
	svc := service.NewPluginService(registry, &fakePluginRepo{}, nil, service.WithPluginMarket(ts.URL, ts.Client()), service.WithPluginTopic("off"))
	e := echo.New()
	handler.NewPluginHandler(svc).RegisterRoutes(e.Group("/api"))
	return e
}

func doGET(t *testing.T, e *echo.Echo, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestPluginMarketHandler_List(t *testing.T) {
	e := newMarketServer(t)
	rec := doGET(t, e, "/api/plugins/market")
	require.Equal(t, http.StatusOK, rec.Code)
	var body struct {
		Plugins []service.MarketItem `json:"plugins"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Plugins, 2)
	require.Equal(t, "bark", body.Plugins[0].ID)
	require.False(t, body.Plugins[0].Installed)
}

func TestPluginMarketHandler_Search(t *testing.T) {
	e := newMarketServer(t)
	rec := doGET(t, e, "/api/plugins/market/search?q=bark")
	require.Equal(t, http.StatusOK, rec.Code)
	var body struct {
		Plugins []service.MarketItem `json:"plugins"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Plugins, 1)
	require.Equal(t, "bark", body.Plugins[0].ID)
}
