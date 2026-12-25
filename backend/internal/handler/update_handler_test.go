package handler_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/handler"
	"krss/backend/internal/service"
)

// stubUpdateService 是一个最小的 service.UpdateService 实现，供 handler 测试用。
type stubUpdateService struct {
	info *service.UpdateInfo
	err  error

	channelSet    string
	errSetChannel error

	applyVersion string
	errApply     error

	status    *service.UpdateStatus
	statusErr error

	errRollback error
}

func (s *stubUpdateService) Check(ctx context.Context) (*service.UpdateInfo, error) {
	return s.info, s.err
}

func (s *stubUpdateService) SetChannel(ctx context.Context, channel string) error {
	s.channelSet = channel
	return s.errSetChannel
}

func (s *stubUpdateService) Apply(ctx context.Context, version string) error {
	s.applyVersion = version
	return s.errApply
}

func (s *stubUpdateService) Status(ctx context.Context) (*service.UpdateStatus, error) {
	return s.status, s.statusErr
}

func (s *stubUpdateService) Rollback(ctx context.Context) error {
	return s.errRollback
}

func TestUpdateHandler_Check_Success(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{info: &service.UpdateInfo{
		CurrentVersion: "1.4.0",
		LatestVersion:  "v1.5.0",
		HasUpdate:      true,
		ReleaseURL:     "https://github.com/kue02/krss/releases/tag/v1.5.0",
		Assets:         []service.UpdateAsset{},
	}}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodGet, "/update/check", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	var got service.UpdateInfo
	parseJSONResponse(t, rec, &got)
	require.True(t, got.HasUpdate)
	require.Equal(t, "v1.5.0", got.LatestVersion)
}

func TestUpdateHandler_Check_FailureMapsTo502(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{err: fmt.Errorf("%w: github status 500", service.ErrUpdateCheckFailed)}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodGet, "/update/check", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusBadGateway, rec.Code)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "update check failed", body["error"])
}

func TestUpdateHandler_Check_RateLimitedMapsTo429(t *testing.T) {
	// 限流要回 429 而不是 502：前端据此提示「稍后再试」，
	// 而不是「连不上 GitHub」——后者会让人一直点重试、每次都真打一次 GitHub。
	e := newTestEcho()
	svc := &stubUpdateService{err: fmt.Errorf("%w: github status 403", service.ErrUpdateRateLimited)}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodGet, "/update/check", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusTooManyRequests, rec.Code)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "update check rate limited", body["error"])
}

func TestUpdateHandler_Check_ReleaseNotFoundMapsTo404(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{err: fmt.Errorf("%w: owner/repo", service.ErrUpdateReleaseNotFound)}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodGet, "/update/check", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusNotFound, rec.Code)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "update release not found", body["error"])
}

func TestUpdateHandler_SetChannel_Success(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodPut, "/update/channel", map[string]string{"channel": "dev"})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "dev", svc.channelSet)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "dev", body["channel"])
}

func TestUpdateHandler_SetChannel_InvalidMapsTo400(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{errSetChannel: fmt.Errorf("%w: invalid update channel", service.ErrInvalid)}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodPut, "/update/channel", map[string]string{"channel": "beta"})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusBadRequest, rec.Code)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "invalid request", body["error"])
}

func TestUpdateHandler_Apply_SuccessAndBody(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodPost, "/update/apply", map[string]string{"version": "1.4.6"})
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusAccepted, rec.Code)
	require.Equal(t, "1.4.6", svc.applyVersion)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "started", body["status"])

	// 不带请求体也可以（省略 version = 当前通道最新）
	req = newJSONRequest(http.MethodPost, "/update/apply", nil)
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusAccepted, rec.Code)
	require.Empty(t, svc.applyVersion)
}

func TestUpdateHandler_Apply_ErrorMappings(t *testing.T) {
	cases := []struct {
		name     string
		err      error
		wantCode int
		wantErr  string
	}{
		{"not managed", service.ErrUpdateNotManaged, http.StatusConflict, "update not managed"},
		{"in progress", service.ErrUpdateInProgress, http.StatusConflict, "update in progress"},
		{"blocked schema", fmt.Errorf("%w: schema_too_new", service.ErrUpdateBlocked), http.StatusConflict, "update blocked: schema_too_new"},
		{"check failed", fmt.Errorf("%w: boom", service.ErrUpdateCheckFailed), http.StatusBadGateway, "update check failed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newTestEcho()
			svc := &stubUpdateService{errApply: tc.err}
			handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

			req := newJSONRequest(http.MethodPost, "/update/apply", map[string]string{})
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)

			require.Equal(t, tc.wantCode, rec.Code)
			var body map[string]string
			parseJSONResponse(t, rec, &body)
			require.Equal(t, tc.wantErr, body["error"])
		})
	}
}

func TestUpdateHandler_Status(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{status: &service.UpdateStatus{
		State:         "downloading",
		Progress:      42,
		TargetVersion: "1.4.7-dev.9+abc1234",
		LastResult:    &service.UpdateResult{Result: "rolled_back", From: "1.4.6", To: "1.4.7"},
	}}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodGet, "/update/status", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	var got service.UpdateStatus
	parseJSONResponse(t, rec, &got)
	require.Equal(t, "downloading", got.State)
	require.Equal(t, 42, got.Progress)
	require.Equal(t, "1.4.7-dev.9+abc1234", got.TargetVersion)
	require.NotNil(t, got.LastResult)
	require.Equal(t, "rolled_back", got.LastResult.Result)
}

func TestUpdateHandler_Rollback(t *testing.T) {
	e := newTestEcho()
	svc := &stubUpdateService{}
	handler.NewUpdateHandler(svc).RegisterRoutes(e.Group(""))

	req := newJSONRequest(http.MethodPost, "/update/rollback", nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusAccepted, rec.Code)

	// schema 不允许回滚 → 409 + 原因码
	e2 := newTestEcho()
	svc2 := &stubUpdateService{errRollback: fmt.Errorf("%w: schema_too_new", service.ErrUpdateBlocked)}
	handler.NewUpdateHandler(svc2).RegisterRoutes(e2.Group(""))
	req = newJSONRequest(http.MethodPost, "/update/rollback", nil)
	rec = httptest.NewRecorder()
	e2.ServeHTTP(rec, req)
	require.Equal(t, http.StatusConflict, rec.Code)
	var body map[string]string
	parseJSONResponse(t, rec, &body)
	require.Equal(t, "update blocked: schema_too_new", body["error"])
}
