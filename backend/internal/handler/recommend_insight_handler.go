package handler

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/labstack/echo/v4"

	"krss/backend/internal/service"
	"krss/backend/pkg/logger"
)

// RecommendInsightHandler 推荐解释 / 规则建议 / 影子规则 / 推荐简报接口。
type RecommendInsightHandler struct {
	svc service.RecommendInsightService
}

// NewRecommendInsightHandler 建推荐洞察 handler。
func NewRecommendInsightHandler(svc service.RecommendInsightService) *RecommendInsightHandler {
	return &RecommendInsightHandler{svc: svc}
}

// RegisterRoutes 注册推荐洞察相关端点（挂在 /api 组下）。
func (h *RecommendInsightHandler) RegisterRoutes(g *echo.Group) {
	g.GET("/recommend/diagnose", h.Diagnose)
	g.GET("/recommend/suggestions", h.ListSuggestions)
	g.POST("/recommend/suggestions/apply", h.ApplySuggestion)
	g.GET("/recommend/shadow-rules", h.ListShadowRules)
	g.POST("/recommend/shadow-rules", h.CreateShadowRule)
	g.POST("/recommend/shadow-rules/:id/enable", h.EnableShadowRule)
	g.DELETE("/recommend/shadow-rules/:id", h.DeleteShadowRule)
	g.GET("/recommend/briefing", h.GetBriefing)
	g.POST("/recommend/briefing", h.GenerateBriefing)
}

func writeRecommendInsightError(c echo.Context, err error) error {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, service.ErrInvalid):
		status = http.StatusBadRequest
	case errors.Is(err, service.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, service.ErrConflict):
		status = http.StatusConflict
	}
	if status == http.StatusInternalServerError {
		logger.Warn("recommend insight failed", "module", "handler", "action", "insight", "resource", "recommend", "result", "failed", "error", err)
		return c.JSON(status, errorResponse{Error: "internal error"})
	}
	msg := err.Error()
	msg = strings.TrimPrefix(msg, service.ErrInvalid.Error()+": ")
	msg = strings.TrimPrefix(msg, service.ErrConflict.Error()+": ")
	msg = strings.TrimPrefix(msg, service.ErrNotFound.Error()+": ")
	if msg == "" || msg == err.Error() {
		msg = err.Error()
	}
	return c.JSON(status, errorResponse{Error: msg})
}

// Diagnose 返回单条条目「为什么进 / 没进推荐」及打分 trace。
func (h *RecommendInsightHandler) Diagnose(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	entryID, err := strconv.ParseInt(strings.TrimSpace(c.QueryParam("entryId")), 10, 64)
	if err != nil || entryID <= 0 {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "entryId is required"})
	}
	diag, err := h.svc.DiagnoseEntry(c.Request().Context(), entryID)
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, diag)
}

// ListSuggestions 返回近 30 天显式反馈归纳的规则建议（只建议不生效）。
func (h *RecommendInsightHandler) ListSuggestions(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	items, err := h.svc.ListRuleSuggestions(c.Request().Context())
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	if items == nil {
		items = []service.RecommendRuleSuggestion{}
	}
	return c.JSON(http.StatusOK, map[string]any{"items": items})
}

// ApplySuggestion 采纳一条规则建议（写入唯一 live 推荐设置 / 标签偏好）。
func (h *RecommendInsightHandler) ApplySuggestion(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	var req struct {
		Dimension string `json:"dimension"`
		Value     string `json:"value"`
		Effect    string `json:"effect"`
	}
	if err := c.Bind(&req); err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request body"})
	}
	if err := h.svc.ApplyRuleSuggestion(c.Request().Context(), req.Dimension, req.Value, req.Effect); err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, map[string]any{"applied": true})
}

// ListShadowRules 返回影子规则及命中 / 一致率进度。
func (h *RecommendInsightHandler) ListShadowRules(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	items, err := h.svc.ListShadowRules(c.Request().Context())
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	if items == nil {
		items = []service.ShadowRuleView{}
	}
	return c.JSON(http.StatusOK, map[string]any{"items": items})
}

// CreateShadowRule 新建影子规则（先只观察）。
func (h *RecommendInsightHandler) CreateShadowRule(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	var req service.ShadowRuleInput
	if err := c.Bind(&req); err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request body"})
	}
	view, err := h.svc.CreateShadowRule(c.Request().Context(), req)
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusCreated, view)
}

// EnableShadowRule 达门槛后把影子规则写入正式推荐设置。
func (h *RecommendInsightHandler) EnableShadowRule(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id <= 0 {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid rule id"})
	}
	view, err := h.svc.EnableShadowRule(c.Request().Context(), id)
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, view)
}

// DeleteShadowRule 删除影子规则。
func (h *RecommendInsightHandler) DeleteShadowRule(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id <= 0 {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid rule id"})
	}
	if err := h.svc.DeleteShadowRule(c.Request().Context(), id); err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, map[string]any{"deleted": true})
}

// GetBriefing 返回最近一次生成的推荐简报缓存。
func (h *RecommendInsightHandler) GetBriefing(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	view, err := h.svc.GetBriefing(c.Request().Context())
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, view)
}

// GenerateBriefing 用当前推荐前排条目生成轻量简报（force=true 时忽略 6 小时缓存）。
func (h *RecommendInsightHandler) GenerateBriefing(c echo.Context) error {
	if h.svc == nil {
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommend insight unavailable"})
	}
	force := strings.TrimSpace(c.QueryParam("force"))
	view, err := h.svc.GenerateBriefing(c.Request().Context(), force == "1" || strings.EqualFold(force, "true"))
	if err != nil {
		return writeRecommendInsightError(c, err)
	}
	return c.JSON(http.StatusOK, view)
}
