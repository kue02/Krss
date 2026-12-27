package handler

import (
	"net/http"

	"github.com/labstack/echo/v4"

	"krss/backend/internal/service"
	"krss/backend/pkg/logger"
)

// SyncSourceHandler 同步源（sync.source）状态与手动触发。
// 契约见 docs/plugins/sync-source.md：字段名是前端契约，不可改。
type SyncSourceHandler struct {
	service service.SyncSourceService
}

// NewSyncSourceHandler 构造同步源 handler。
func NewSyncSourceHandler(svc service.SyncSourceService) *SyncSourceHandler {
	return &SyncSourceHandler{service: svc}
}

// RegisterRoutes 注册同步源路由（挂在已鉴权的 /api 组下）。
func (h *SyncSourceHandler) RegisterRoutes(g *echo.Group) {
	g.GET("/sync-source/status", h.Status)
	g.POST("/sync-source/sync", h.Sync)
}

type syncSourceSyncResponse struct {
	Started bool `json:"started"`
}

// Status godoc
// @Summary 同步源状态（当前选中插件、启用/授权、同步中、最近同步时间与错误、待回写变更数）
// @Tags sync-source
// @Produce json
// @Success 200 {object} service.SyncSourceStatus
// @Router /api/sync-source/status [get]
func (h *SyncSourceHandler) Status(c echo.Context) error {
	status, err := h.service.Status(c.Request().Context())
	if err != nil {
		logger.Error("sync source status failed", "module", "handler", "action", "get", "resource", "sync_source", "result", "failed", "error", err)
		return writeServiceError(c, err)
	}
	return c.JSON(http.StatusOK, status)
}

// Sync godoc
// @Summary 立即同步（异步触发一轮同步源拉取；已在跑时 started=false）
// @Tags sync-source
// @Produce json
// @Success 200 {object} syncSourceSyncResponse
// @Failure 400 {object} errorResponse "未配置同步源"
// @Failure 409 {object} errorResponse "同步源插件未启用 / 未授权 sync.source / 未注册 sync.source 能力"
// @Router /api/sync-source/sync [post]
func (h *SyncSourceHandler) Sync(c echo.Context) error {
	started, err := h.service.TriggerSync(c.Request().Context())
	if err != nil {
		logger.Warn("sync source trigger failed", "module", "handler", "action", "sync", "resource", "sync_source", "result", "failed", "error", err)
		return writeServiceError(c, err)
	}
	return c.JSON(http.StatusOK, syncSourceSyncResponse{Started: started})
}