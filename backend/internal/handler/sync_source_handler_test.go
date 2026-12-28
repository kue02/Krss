package handler_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/handler"
	"krss/backend/internal/service"
)

type fakeSyncSourceService struct {
	service.SyncSourceService
	status    service.SyncSourceStatus
	statusErr error
	started   bool
	syncErr   error
	policy    service.SyncSourceAddPolicy
	policyErr error
}

func (f *fakeSyncSourceService) Status(_ context.Context) (service.SyncSourceStatus, error) {
	return f.status, f.statusErr
}

func (f *fakeSyncSourceService) TriggerSync(_ context.Context) (bool, error) {
	return f.started, f.syncErr
}

func (f *fakeSyncSourceService) AddPolicy(_ context.Context) (service.SyncSourceAddPolicy, error) {
	return f.policy, f.policyErr
}

func TestSyncSourceHandler_Status(t *testing.T) {
	e := newTestEcho()
	svc := &fakeSyncSourceService{status: service.SyncSourceStatus{
		Configured:     true,
		PluginID:       "miniflux",
		ProviderID:     "default",
		Label:          "Miniflux",
		Enabled:        true,
		Syncing:        false,
		LastSyncAt:     "2026-12-28T00:00:00Z",
		LastAttemptAt:  "2026-12-28T00:00:00Z",
		LastError:      "",
		LastWarning:    "",
		PendingChanges: 3,
	}}
	req := newJSONRequest(http.MethodGet, "/api/sync-source/status", nil)
	c, rec := newTestContext(e, req)
	require.NoError(t, handler.NewSyncSourceHandler(svc).Status(c))

	var got service.SyncSourceStatus
	assertJSONResponse(t, rec, http.StatusOK, &got)
	require.True(t, got.Configured)
	require.Equal(t, "miniflux", got.PluginID)
	require.Equal(t, "default", got.ProviderID)
	require.Equal(t, "Miniflux", got.Label)
	require.True(t, got.Enabled)
	require.Equal(t, 3, got.PendingChanges)
	require.Equal(t, "2026-12-28T00:00:00Z", got.LastSyncAt)

	// 字段名是前端契约：JSON 必须包含全部字段（缺省值也要序列化出来）。
	require.Contains(t, rec.Body.String(), `"configured":true`)
	require.Contains(t, rec.Body.String(), `"pluginId":"miniflux"`)
	require.Contains(t, rec.Body.String(), `"pendingChanges":3`)
	require.Contains(t, rec.Body.String(), `"lastWarning":""`)
}

func TestSyncSourceHandler_Sync(t *testing.T) {
	h := func(started bool, syncErr error) *handler.SyncSourceHandler {
		return handler.NewSyncSourceHandler(&fakeSyncSourceService{started: started, syncErr: syncErr})
	}

	t.Run("started true", func(t *testing.T) {
		e := newTestEcho()
		req := newJSONRequest(http.MethodPost, "/api/sync-source/sync", nil)
		c, rec := newTestContext(e, req)
		require.NoError(t, h(true, nil).Sync(c))
		var body struct {
			Started bool `json:"started"`
		}
		assertJSONResponse(t, rec, http.StatusOK, &body)
		require.True(t, body.Started)
	})

	t.Run("already syncing started false", func(t *testing.T) {
		e := newTestEcho()
		req := newJSONRequest(http.MethodPost, "/api/sync-source/sync", nil)
		c, rec := newTestContext(e, req)
		require.NoError(t, h(false, nil).Sync(c))
		var body struct {
			Started bool `json:"started"`
		}
		assertJSONResponse(t, rec, http.StatusOK, &body)
		require.False(t, body.Started)
	})

	t.Run("not configured 400", func(t *testing.T) {
		e := newTestEcho()
		req := newJSONRequest(http.MethodPost, "/api/sync-source/sync", nil)
		c, rec := newTestContext(e, req)
		require.NoError(t, h(false, service.ErrSyncSourceNotConfigured).Sync(c))
		var body struct {
			Error string `json:"error"`
		}
		assertJSONResponse(t, rec, http.StatusBadRequest, &body)
		require.NotEmpty(t, body.Error)
	})

	for _, tc := range []struct {
		name string
		err  error
	}{
		{"disabled 409", service.ErrSyncSourceDisabled},
		{"not authorized 409", service.ErrSyncSourceNotAuthorized},
		{"missing capability 409", service.ErrSyncSourceCapabilityMissing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newTestEcho()
			req := newJSONRequest(http.MethodPost, "/api/sync-source/sync", nil)
			c, rec := newTestContext(e, req)
			require.NoError(t, h(false, tc.err).Sync(c))
			require.Equal(t, http.StatusConflict, rec.Code)
			require.Contains(t, rec.Body.String(), "error")
		})
	}
}

func TestSyncSourceHandler_AddPolicy(t *testing.T) {
	e := newTestEcho()
	svc := &fakeSyncSourceService{policy: service.SyncSourceAddPolicy{
		Active:         true,
		PluginID:       "src-a",
		PluginName:     "Source A",
		AllowNested:    false,
		FeedOperations: []string{"create", "update"},
	}}
	req := newJSONRequest(http.MethodGet, "/api/sync-source/add-policy", nil)
	c, rec := newTestContext(e, req)
	require.NoError(t, handler.NewSyncSourceHandler(svc).AddPolicy(c))

	var got service.SyncSourceAddPolicy
	assertJSONResponse(t, rec, http.StatusOK, &got)
	require.True(t, got.Active)
	require.Equal(t, "src-a", got.PluginID)
	require.False(t, got.AllowNested)
	require.Equal(t, []string{"create", "update"}, got.FeedOperations)

	// 冲突错误 → 409，code 前缀 sync_source_。
	errSvc := &fakeSyncSourceService{policyErr: &service.SyncSourceError{Code: "conflict", Message: "多个同步源同时开启"}}
	req2 := newJSONRequest(http.MethodGet, "/api/sync-source/add-policy", nil)
	c2, rec2 := newTestContext(e, req2)
	require.NoError(t, handler.NewSyncSourceHandler(errSvc).AddPolicy(c2))
	require.Equal(t, http.StatusConflict, rec2.Code)
	require.Contains(t, rec2.Body.String(), `"code":"sync_source_conflict"`)
	require.Contains(t, rec2.Body.String(), "多个同步源同时开启")
}

func TestSyncSourceHandler_SyncSourceErrorStatusMapping(t *testing.T) {
	cases := []struct {
		code    string
		status  int
		message string
	}{
		{"invalid", http.StatusBadRequest, "参数不合法：标题不能为空"},
		{"not_configured", http.StatusBadRequest, "请先填写同步源服务器地址与 Token"},
		{"unsupported", http.StatusBadRequest, "插件不支持该操作"},
		{"conflict", http.StatusConflict, "订阅地址已存在"},
		{"unauthorized", http.StatusConflict, "未获同步源授权"},
		{"disabled", http.StatusConflict, "同步源插件已停用"},
		{"not_found", http.StatusNotFound, "远端订阅不存在"},
		{"upstream", http.StatusBadGateway, "上游 HTTP 500"},
		{"unknown_code", http.StatusBadGateway, "未知错误兜底 502"},
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			e := newTestEcho()
			svc := &fakeSyncSourceService{policyErr: &service.SyncSourceError{Code: tc.code, Message: tc.message}}
			req := newJSONRequest(http.MethodGet, "/api/sync-source/add-policy", nil)
			c, rec := newTestContext(e, req)
			require.NoError(t, handler.NewSyncSourceHandler(svc).AddPolicy(c))
			require.Equal(t, tc.status, rec.Code)
			// Message 原样透出；Code 带 sync_source_ 前缀。
			require.Contains(t, rec.Body.String(), `"error":"`+tc.message+`"`)
			require.Contains(t, rec.Body.String(), `"code":"sync_source_`+tc.code+`"`)
		})
	}
}
