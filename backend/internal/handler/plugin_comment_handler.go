package handler

import (
	"net/http"

	"github.com/labstack/echo/v4"

	"krss/backend/internal/service"
)

// 评论区接口（comments.provider）：条目顶层评论 + 楼中楼回复。
// 宿主按条目原文 URL 匹配评论来源；插件失败归一成 CommentError 随 200 返回，不抛 5xx。

const (
	commentMaxCursorLen = 4096
	commentMaxRootIDLen = 256
	commentMaxSortLen   = 32
)

type commentRequest struct {
	Sort   string `json:"sort"`
	Cursor string `json:"cursor"`
}

type commentReplyRequest struct {
	RootID string `json:"rootId"`
	Sort   string `json:"sort"`
	Cursor string `json:"cursor"`
}

// EntryComments 拉取某条目顶层评论。
//
// @Summary 条目顶层评论
// @Description 按条目原文 URL 匹配已启用、已授权的评论来源，分页拉取顶层评论；未命中可用来源回 available:false。
// @Tags comments
// @Produce json
// @Param id path int true "条目 ID"
// @Param body body commentRequest false "排序与分页游标"
// @Success 200 {object} service.CommentsResult
// @Failure 400 {object} errorResponse
// @Failure 404 {object} errorResponse
// @Router /api/entries/{id}/comments [post]
func (h *PluginHandler) EntryComments(c echo.Context) error {
	id, err := parseIDParam(c, "id")
	if err != nil || id <= 0 {
		return Error(c, http.StatusBadRequest, "条目 id 不合法")
	}
	var req commentRequest
	if c.Request().ContentLength > 0 {
		if err := c.Bind(&req); err != nil {
			return Error(c, http.StatusBadRequest, "请求格式不正确")
		}
	}
	if len(req.Sort) > commentMaxSortLen || len(req.Cursor) > commentMaxCursorLen {
		return Error(c, http.StatusBadRequest, "请求参数过长")
	}
	result, err := h.service.EntryComments(c.Request().Context(), id, service.CommentQuery{
		Sort:   req.Sort,
		Cursor: req.Cursor,
	})
	if err != nil {
		return writeServiceError(c, err)
	}
	return c.JSON(http.StatusOK, result)
}

// EntryCommentReplies 拉取某顶层评论的楼中楼回复。
//
// @Summary 评论楼中楼回复
// @Description 按顶层评论 ID 分页拉取楼中楼回复；rootId 为空回 400。
// @Tags comments
// @Produce json
// @Param id path int true "条目 ID"
// @Param body body commentReplyRequest true "顶层评论 ID、排序与分页游标"
// @Success 200 {object} service.CommentsResult
// @Failure 400 {object} errorResponse
// @Failure 404 {object} errorResponse
// @Router /api/entries/{id}/comments/replies [post]
func (h *PluginHandler) EntryCommentReplies(c echo.Context) error {
	id, err := parseIDParam(c, "id")
	if err != nil || id <= 0 {
		return Error(c, http.StatusBadRequest, "条目 id 不合法")
	}
	var req commentReplyRequest
	if c.Request().ContentLength > 0 {
		if err := c.Bind(&req); err != nil {
			return Error(c, http.StatusBadRequest, "请求格式不正确")
		}
	}
	if len(req.RootID) > commentMaxRootIDLen || len(req.Sort) > commentMaxSortLen || len(req.Cursor) > commentMaxCursorLen {
		return Error(c, http.StatusBadRequest, "请求参数过长")
	}
	result, err := h.service.EntryCommentReplies(c.Request().Context(), id, service.CommentReplyQuery{
		RootID: req.RootID,
		Sort:   req.Sort,
		Cursor: req.Cursor,
	})
	if err != nil {
		return writeServiceError(c, err)
	}
	return c.JSON(http.StatusOK, result)
}
