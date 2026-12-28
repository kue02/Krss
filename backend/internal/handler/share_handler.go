package handler

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v4"

	"krss/backend/internal/service"
	"krss/backend/internal/textutil"
	"krss/backend/pkg/logger"
)

// 公开条目摘要长度上限（纯文本字符数）。
const shareSummaryMaxRunes = 300

// ShareHandler 只读分享链接（issue #26）：
//   - 公开路由（不走 JWT）：网页版只读页 / JSON / Atom，单独限流 + 安全头；
//   - 登录 API：管理列表 / 新建 / 撤销。
type ShareHandler struct {
	svc     service.ShareService
	limiter *ShareRateLimiter
}

func NewShareHandler(svc service.ShareService, limiter *ShareRateLimiter) *ShareHandler {
	if limiter == nil {
		limiter = NewShareRateLimiter(nil)
	}
	return &ShareHandler{svc: svc, limiter: limiter}
}

// RegisterPublicRoutes 挂在根 echo 上（不走 JWT），在 registerStatic 兜底之前注册。
func (h *ShareHandler) RegisterPublicRoutes(e *echo.Echo) {
	if h == nil {
		return
	}
	limiter := h.limiter
	if limiter == nil {
		limiter = NewShareRateLimiter(nil)
	}
	g := e.Group("/share", limiter.Middleware())
	g.GET("/:token", h.HandleHTML)
	g.GET("/:token/json", h.HandleJSON)
	g.GET("/:token/feed.xml", h.HandleAtom)
}

// RegisterRoutes 挂在 /api JWT 组上。
func (h *ShareHandler) RegisterRoutes(g *echo.Group) {
	if h == nil {
		return
	}
	g.GET("/share-links", h.ListShareLinks)
	g.POST("/share-links", h.CreateShareLink)
	g.DELETE("/share-links/:id", h.DeleteShareLink)
}

// ---------- 管理 API ----------

type shareLinkResponse struct {
	ID            string   `json:"id"`
	Token         string   `json:"token"`
	TargetType    string   `json:"targetType"`
	TargetID      string   `json:"targetId"`
	TargetKey     string   `json:"targetKey"`
	FeedIDs       []string `json:"feedIds"`
	TargetName    string   `json:"targetName"`
	TargetMissing bool     `json:"targetMissing"`
	WebEnabled    bool     `json:"webEnabled"`
	ExpiresAt     string   `json:"expiresAt,omitempty"`
	Expired       bool     `json:"expired"`
	CreatedAt     string   `json:"createdAt"`
}

type createShareLinkRequest struct {
	TargetType string            `json:"targetType"`
	TargetID   string            `json:"targetId"`
	TargetKey  string            `json:"targetKey"`
	// FeedIDs 运行时同时接受字符串数组与数字数组（parseFeedIDList 兼容解析）；
	// swaggertype 仅用于 swagger 文档：[]json.RawMessage 默认会被 swag 画成嵌套整数数组，
	// 文档口径统一标为 array of string（与响应 shareLinkResponse.FeedIDs 对齐）。
	FeedIDs    []json.RawMessage `json:"feedIds" swaggertype:"array,string"`
	WebEnabled *bool             `json:"webEnabled"`
	ExpiresAt  *string           `json:"expiresAt"`
}

// ListShareLinks 列出当前全部分享链接（含目标名 / 缺失 / 过期状态）。
// @Summary List share links
// @Description List all read-only share links with resolved target names and status
// @Tags share
// @Produce json
// @Success 200 {array} shareLinkResponse
// @Router /share-links [get]
func (h *ShareHandler) ListShareLinks(c echo.Context) error {
	links, err := h.svc.List(c.Request().Context())
	if err != nil {
		logger.Error("share link list failed", "module", "handler", "action", "list", "resource", "share", "result", "failed", "error", err)
		return writeServiceError(c, err)
	}
	out := make([]shareLinkResponse, 0, len(links))
	for _, link := range links {
		out = append(out, toShareLinkResponse(link))
	}
	return c.JSON(http.StatusOK, out)
}

// CreateShareLink 为一个内置视图 / 文件夹 / 智能文件夹 / 一组订阅生成只读链接。
// @Summary Create a share link
// @Description Create a read-only share link for a built-in view, folder, smart folder, or feeds
// @Tags share
// @Accept json
// @Produce json
// @Param request body createShareLinkRequest true "Share link target"
// @Success 201 {object} shareLinkResponse
// @Failure 400 {object} errorResponse
// @Failure 404 {object} errorResponse
// @Router /share-links [post]
func (h *ShareHandler) CreateShareLink(c echo.Context) error {
	var req createShareLinkRequest
	if err := c.Bind(&req); err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request"})
	}
	targetID, err := parseOptionalTargetID(req.TargetID)
	if err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid target id"})
	}
	feedIDs, err := parseFeedIDList(req.FeedIDs)
	if err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid feedIds"})
	}
	input := service.CreateShareInput{
		TargetType: strings.TrimSpace(req.TargetType),
		TargetID:   targetID,
		TargetKey:  strings.TrimSpace(req.TargetKey),
		FeedIDs:    feedIDs,
		WebEnabled: true,
	}
	if req.WebEnabled != nil {
		input.WebEnabled = *req.WebEnabled
	}
	if req.ExpiresAt != nil && strings.TrimSpace(*req.ExpiresAt) != "" {
		expiresAt, err := time.Parse(time.RFC3339, strings.TrimSpace(*req.ExpiresAt))
		if err != nil {
			return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid expiresAt"})
		}
		input.ExpiresAt = &expiresAt
	}

	summary, err := h.svc.Create(c.Request().Context(), input)
	if err != nil {
		logger.Error("share link create failed", "module", "handler", "action", "create", "resource", "share", "result", "failed", "error", err)
		return writeShareCreateError(c, err)
	}
	return c.JSON(http.StatusCreated, toShareLinkResponse(summary))
}

// writeShareCreateError 新建链接错误映射：400 / 404 保留 service 层的具体原因（如「订阅 123 不存在」）。
func writeShareCreateError(c echo.Context, err error) error {
	switch {
	case errors.Is(err, service.ErrNotFound):
		return c.JSON(http.StatusNotFound, errorResponse{Error: err.Error()})
	case errors.Is(err, service.ErrInvalid):
		return c.JSON(http.StatusBadRequest, errorResponse{Error: err.Error()})
	default:
		return writeServiceError(c, err)
	}
}

// parseOptionalTargetId 目标 id 可省略（view / feeds 不需要）；空串按 0 处理，非数字才报错。
func parseOptionalTargetID(raw string) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, nil
	}
	return strconv.ParseInt(trimmed, 10, 64)
}

// parseFeedIDList 兼容字符串数组（["123"]）与数字数组（[123]）；非法元素返回错误。
func parseFeedIDList(raw []json.RawMessage) ([]int64, error) {
	ids := make([]int64, 0, len(raw))
	for _, item := range raw {
		trimmed := bytes.TrimSpace(item)
		if len(trimmed) == 0 {
			continue
		}
		if trimmed[0] == '"' {
			var strVal string
			if err := json.Unmarshal(trimmed, &strVal); err != nil {
				return nil, err
			}
			id, err := strconv.ParseInt(strings.TrimSpace(strVal), 10, 64)
			if err != nil {
				return nil, err
			}
			ids = append(ids, id)
			continue
		}
		var id int64
		if err := json.Unmarshal(trimmed, &id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// DeleteShareLink 撤销一条链接（删行，token 永久失效）。
// @Summary Delete a share link
// @Description Revoke a share link; the token stops working immediately
// @Tags share
// @Param id path string true "Share link ID"
// @Success 204 "No Content"
// @Failure 404 {object} errorResponse
// @Router /share-links/{id} [delete]
func (h *ShareHandler) DeleteShareLink(c echo.Context) error {
	id, err := parseIDParam(c, "id")
	if err != nil {
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request"})
	}
	if err := h.svc.Delete(c.Request().Context(), id); err != nil {
		logger.Error("share link delete failed", "module", "handler", "action", "delete", "resource", "share", "result", "failed", "share_id", id, "error", err)
		return writeServiceError(c, err)
	}
	return c.NoContent(http.StatusNoContent)
}

// ---------- 公开端点 ----------

// shareJSONEntry 对外条目白名单字段：不含 read/starred/muted/filterId/设置/凭据。
type shareJSONEntry struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	URL         string `json:"url,omitempty"`
	Author      string `json:"author,omitempty"`
	FeedTitle   string `json:"feedTitle,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	Summary     string `json:"summary,omitempty"`
	Content     string `json:"content,omitempty"`
}

type shareJSONResponse struct {
	Share struct {
		Title      string `json:"title"`
		TargetType string `json:"targetType"`
		UpdatedAt  string `json:"updatedAt,omitempty"`
	} `json:"share"`
	Count   int              `json:"count"`
	Entries []shareJSONEntry `json:"entries"`
}

// HandleJSON 公开 JSON 端点（web_enabled 不影响 JSON/Atom）。
// @Summary Share link JSON
// @Description Read-only public JSON feed for a share link
// @Tags share
// @Produce json
// @Param token path string true "Share token"
// @Success 200 {object} shareJSONResponse
// @Failure 404 {object} errorResponse
// @Failure 410 {object} errorResponse
// @Failure 503 {object} errorResponse
// @Router /share/{token}/json [get]
func (h *ShareHandler) HandleJSON(c echo.Context) error {
	token := c.Param("token")
	data, err := h.svc.Entries(c.Request().Context(), token, 0)
	if err != nil {
		return writeSharePublicError(c, err)
	}

	resp := shareJSONResponse{}
	resp.Share.Title = data.Summary.TargetName
	resp.Share.TargetType = data.Summary.TargetType
	resp.Share.UpdatedAt = formatShareTime(updatedAt(data.Summary, data.Entries))
	resp.Count = len(data.Entries)
	resp.Entries = make([]shareJSONEntry, 0, len(data.Entries))
	for _, entry := range data.Entries {
		resp.Entries = append(resp.Entries, shareJSONEntry{
			ID:          idToString(entry.Entry.ID),
			Title:       derefStr(entry.Entry.Title),
			URL:         safeEntryURL(derefStr(entry.Entry.URL)),
			Author:      derefStr(entry.Entry.Author),
			FeedTitle:   entry.FeedTitle,
			PublishedAt: formatShareTime(entry.Entry.PublishedAt),
			Summary:     plainShareSummary(entry.Entry.ReadableContent, entry.Entry.Content),
			Content:     shareContent(entry.Entry.ReadableContent, entry.Entry.Content),
		})
	}
	applyShareSecurityHeaders(c)
	return c.JSON(http.StatusOK, resp)
}

// atomLink Atom 链接。
type atomLink struct {
	Rel  string `xml:"rel,attr"`
	Href string `xml:"href,attr"`
	Type string `xml:"type,attr,omitempty"`
}

type atomAuthor struct {
	Name string `xml:"name"`
}

type atomText struct {
	Type  string `xml:"type,attr,omitempty"`
	Value string `xml:",chardata"`
}

type atomEntry struct {
	ID      string      `xml:"id"`
	Title   string      `xml:"title"`
	Links   []atomLink  `xml:"link"`
	Updated string      `xml:"updated"`
	Author  *atomAuthor `xml:"author,omitempty"`
	Summary *atomText   `xml:"summary,omitempty"`
}

type atomFeed struct {
	XMLName xml.Name    `xml:"feed"`
	XMLNS   string      `xml:"xmlns,attr"`
	ID      string      `xml:"id"`
	Title   string      `xml:"title"`
	Updated string      `xml:"updated"`
	Links   []atomLink  `xml:"link"`
	Entries []atomEntry `xml:"entry"`
}

// HandleAtom 公开 Atom 1.0 端点（encoding/xml 转义）。
// @Summary Share link Atom feed
// @Description Read-only public Atom 1.0 feed for a share link
// @Tags share
// @Produce application/atom+xml
// @Param token path string true "Share token"
// @Success 200 {string} string "Atom feed XML"
// @Failure 404 {object} errorResponse
// @Failure 410 {object} errorResponse
// @Failure 503 {object} errorResponse
// @Router /share/{token}/feed.xml [get]
func (h *ShareHandler) HandleAtom(c echo.Context) error {
	token := c.Param("token")
	data, err := h.svc.Entries(c.Request().Context(), token, 0)
	if err != nil {
		return writeSharePublicError(c, err)
	}

	feed := atomFeed{
		XMLNS:   "http://www.w3.org/2005/Atom",
		ID:      "urn:krss:share:" + token,
		Title:   data.Summary.TargetName,
		Updated: formatShareTime(updatedAt(data.Summary, data.Entries)),
		Links: []atomLink{
			{Rel: "self", Href: absoluteURL(c, "/share/"+token+"/feed.xml"), Type: "application/atom+xml"},
		},
	}
	for _, entry := range data.Entries {
		entryURL := safeEntryURL(derefStr(entry.Entry.URL))
		linkHref := entryURL
		if linkHref == "" {
			linkHref = absoluteURL(c, "/share/"+token)
		}
		atomEntry := atomEntry{
			ID:      "urn:krss:entry:" + idToString(entry.Entry.ID),
			Title:   derefStr(entry.Entry.Title),
			Links:   []atomLink{{Rel: "alternate", Href: linkHref}},
			Updated: formatShareTime(entry.Entry.PublishedAt),
		}
		if author := derefStr(entry.Entry.Author); author != "" {
			atomEntry.Author = &atomAuthor{Name: author}
		}
		if summary := plainShareSummary(entry.Entry.ReadableContent, entry.Entry.Content); summary != "" {
			atomEntry.Summary = &atomText{Type: "text", Value: summary}
		}
		feed.Entries = append(feed.Entries, atomEntry)
	}

	payload, err := xml.MarshalIndent(feed, "", "  ")
	if err != nil {
		return writeSharePublicError(c, err)
	}
	applyShareSecurityHeaders(c)
	c.Response().Header().Set(echo.HeaderContentType, "application/atom+xml; charset=utf-8")
	return c.Blob(http.StatusOK, "application/atom+xml; charset=utf-8", payload)
}

// shareHTMLItem 网页版只读页单条。
type shareHTMLItem struct {
	Title   string
	URL     string
	Byline  string
	Summary string
}

type shareHTMLPage struct {
	Title   string
	Updated string
	Count   int
	AtomURL string
	JSONURL string
	Items   []shareHTMLItem
	IsEmpty bool
}

var shareHTMLTemplate = template.Must(template.New("share").Parse(shareHTMLTemplateSrc))

// HandleHTML 网页版只读页（web_enabled=false → 404；过期 → 410）。
// @Summary Share link web page
// @Description Read-only public web page for a share link
// @Tags share
// @Produce html
// @Param token path string true "Share token"
// @Success 200 {string} string "HTML page"
// @Failure 404 {object} errorResponse
// @Failure 410 {object} errorResponse
// @Failure 503 {object} errorResponse
// @Router /share/{token} [get]
func (h *ShareHandler) HandleHTML(c echo.Context) error {
	token := c.Param("token")
	summary, err := h.svc.ResolvePublic(c.Request().Context(), token)
	if err != nil {
		return writeShareHTMLError(c, err)
	}
	data, err := h.svc.Entries(c.Request().Context(), token, 0)
	if err != nil {
		return writeShareHTMLError(c, err)
	}

	page := shareHTMLPage{
		Title:   summary.TargetName,
		Updated: formatShareLocal(updatedAt(summary, data.Entries)),
		Count:   len(data.Entries),
		AtomURL: "/share/" + token + "/feed.xml",
		JSONURL: "/share/" + token + "/json",
		IsEmpty: len(data.Entries) == 0,
	}
	for _, entry := range data.Entries {
		byline := entry.FeedTitle
		if when := formatShareLocal(entry.Entry.PublishedAt); when != "" {
			if byline != "" {
				byline = byline + " · " + when
			} else {
				byline = when
			}
		}
		page.Items = append(page.Items, shareHTMLItem{
			Title:   derefStr(entry.Entry.Title),
			URL:     safeEntryURL(derefStr(entry.Entry.URL)),
			Byline:  byline,
			Summary: plainShareSummary(entry.Entry.ReadableContent, entry.Entry.Content),
		})
	}

	applyShareSecurityHeaders(c)
	c.Response().Header().Set(echo.HeaderContentType, "text/html; charset=utf-8")
	return shareHTMLTemplate.Execute(c.Response(), page)
}

// ---------- 错误映射与公共辅助 ----------

func writeSharePublicError(c echo.Context, err error) error {
	switch {
	case errors.Is(err, service.ErrShareNotFound),
		errors.Is(err, service.ErrShareTargetMissing),
		errors.Is(err, service.ErrShareWebDisabled):
		return c.JSON(http.StatusNotFound, errorResponse{Error: "share link not found"})
	case errors.Is(err, service.ErrShareExpired):
		return c.JSON(http.StatusGone, errorResponse{Error: "share link expired"})
	case errors.Is(err, service.ErrShareRecommendUnavailable):
		// 推荐服务未装配 / 暂时不可用：503，不回显内部细节。
		return c.JSON(http.StatusServiceUnavailable, errorResponse{Error: "recommended feed temporarily unavailable"})
	case errors.Is(err, service.ErrNotFound):
		return c.JSON(http.StatusNotFound, errorResponse{Error: "resource not found"})
	case errors.Is(err, service.ErrInvalid):
		return c.JSON(http.StatusBadRequest, errorResponse{Error: "invalid request"})
	default:
		logger.Error("share public request failed", "module", "handler", "action", "request", "resource", "share", "result", "failed", "error", err)
		return c.JSON(http.StatusInternalServerError, errorResponse{Error: "internal error"})
	}
}

// writeShareHTMLError 网页版只读页的错误极简页（JSON / Atom 端点仍回结构化错误体）。
func writeShareHTMLError(c echo.Context, err error) error {
	status := http.StatusInternalServerError
	title := "无法访问"
	message := "分享链接暂时无法打开，请稍后再试。"
	switch {
	case errors.Is(err, service.ErrShareNotFound),
		errors.Is(err, service.ErrShareTargetMissing),
		errors.Is(err, service.ErrShareWebDisabled):
		status = http.StatusNotFound
		title = "链接不存在或已关闭"
		message = "这个只读分享链接不存在、已撤销或已关闭网页版。"
	case errors.Is(err, service.ErrShareExpired):
		status = http.StatusGone
		title = "链接已过期"
		message = "这个只读分享链接已超过有效期。"
	case errors.Is(err, service.ErrShareRecommendUnavailable):
		status = http.StatusServiceUnavailable
		title = "暂时不可用"
		message = "推荐内容暂时无法加载，请稍后再试。"
	case errors.Is(err, service.ErrNotFound):
		status = http.StatusNotFound
		title = "内容不存在"
		message = "分享的目标内容已被删除。"
	case errors.Is(err, service.ErrInvalid):
		status = http.StatusBadRequest
		title = "请求不合法"
		message = "分享链接地址不合法。"
	default:
		logger.Error("share html request failed", "module", "handler", "action", "request", "resource", "share", "result", "failed", "error", err)
	}
	applyShareSecurityHeaders(c)
	c.Response().Header().Set(echo.HeaderContentType, "text/html; charset=utf-8")
	c.Response().WriteHeader(status)
	return shareErrorTemplate.Execute(c.Response(), shareErrorPage{Title: title, Message: message})
}

// applyShareSecurityHeaders 公开端点统一安全头（不暴露设置 / 凭据，禁被嵌入与索引）。
func applyShareSecurityHeaders(c echo.Context) {
	h := c.Response().Header()
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Robots-Tag", "noindex, nofollow")
	h.Set("Cache-Control", "no-store")
}

func toShareLinkResponse(summary service.ShareLinkSummary) shareLinkResponse {
	feedIDs := make([]string, 0, len(summary.FeedIDs))
	for _, id := range summary.FeedIDs {
		feedIDs = append(feedIDs, idToString(id))
	}
	resp := shareLinkResponse{
		ID:            idToString(summary.ID),
		Token:         summary.Token,
		TargetType:    summary.TargetType,
		TargetID:      idToString(summary.TargetID),
		TargetKey:     summary.TargetKey,
		FeedIDs:       feedIDs,
		TargetName:    summary.TargetName,
		TargetMissing: summary.TargetMissing,
		WebEnabled:    summary.WebEnabled,
		Expired:       summary.Expired,
		CreatedAt:     formatShareTime(&summary.CreatedAt),
	}
	if summary.ExpiresAt != nil {
		resp.ExpiresAt = formatShareTime(summary.ExpiresAt)
	}
	return resp
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// shareContent 正文：可读抽取优先，否则原文 HTML。
func shareContent(readable, content *string) string {
	if readable != nil && strings.TrimSpace(*readable) != "" {
		return *readable
	}
	return derefStr(content)
}

// plainShareSummary 摘要：纯文本、≤300 字符。
func plainShareSummary(readable, content *string) string {
	src := ""
	if readable != nil && strings.TrimSpace(*readable) != "" {
		src = *readable
	} else if content != nil {
		src = *content
	}
	plain := textutil.PlainText(src)
	runes := []rune(plain)
	if len(runes) > shareSummaryMaxRunes {
		plain = string(runes[:shareSummaryMaxRunes]) + "…"
	}
	return plain
}

// updatedAt 取全部条目里最新的发布时间，回落链接创建时间。
func updatedAt(summary service.ShareLinkSummary, entries []service.ShareEntry) *time.Time {
	var latest *time.Time
	for _, entry := range entries {
		published := entry.Entry.PublishedAt
		if published == nil {
			continue
		}
		if latest == nil || published.After(*latest) {
			latest = published
		}
	}
	if latest != nil {
		return latest
	}
	return &summary.CreatedAt
}

// safeEntryURL 对外条目链接只放行 http(s)，剥掉 javascript: / data: 等危险 scheme。
func safeEntryURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https":
		return trimmed
	default:
		return ""
	}
}

func formatShareTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// formatShareLocal 网页版只读页友好日期：本地时区 2006-01-02 15:04；JSON / Atom 仍走 RFC3339。
func formatShareLocal(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.Local().Format("2006-01-02 15:04")
}

// absoluteURL 用请求 Host 拼绝对地址；Host 缺失或形状不合法时回落相对路径
// （防 Host 头注入污染公开 Feed 里的链接）。
func absoluteURL(c echo.Context, path string) string {
	req := c.Request()
	host := strings.TrimSpace(req.Host)
	if host == "" || !isValidShareHost(host) {
		return path
	}
	scheme := "http"
	if req.TLS != nil {
		scheme = "https"
	}
	return scheme + "://" + host + path
}

// isValidShareHost 只允许 host:port / [ipv6]:port 这类字面形状。
func isValidShareHost(host string) bool {
	if len(host) > 255 {
		return false
	}
	for _, r := range host {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '.', r == '-', r == ':', r == '[', r == ']':
		default:
			return false
		}
	}
	return true
}

const shareHTMLTemplateSrc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}} · Krss 只读分享</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f7f4ee; color: #1a1714; font-family: -apple-system, BlinkMacSystemFont, "MiSans", "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif; font-variant-numeric: tabular-nums; line-height: 1.6; }
  main { max-width: 720px; margin: 0 auto; padding: 32px 20px 56px; }
  .kicker { font-size: 12px; letter-spacing: .08em; color: #8a8071; }
  h1 { font-size: 24px; margin: 6px 0 4px; }
  .meta { font-size: 13px; color: #6b6357; }
  .links { margin: 12px 0 20px; display: flex; gap: 16px; font-size: 13px; }
  .links a { color: #1a1714; text-decoration: underline; text-underline-offset: 3px; }
  .items { list-style: none; margin: 0; padding: 0; }
  .item { padding: 18px 0; border-top: 1px solid #e3ddd2; }
  .item:first-child { border-top: none; }
  .title { font-size: 16px; margin: 0 0 4px; }
  .title a { color: #1a1714; text-decoration: none; }
  .title a:hover { text-decoration: underline; text-underline-offset: 3px; }
  .byline { font-size: 12px; color: #6b6357; }
  .summary { font-size: 14px; color: #3d372e; margin-top: 6px; }
  .empty { padding: 40px 0; color: #6b6357; font-size: 14px; }
  footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e3ddd2; font-size: 12px; color: #8a8071; }
</style>
</head>
<body>
<main>
  <div class="kicker">只读分享</div>
  <h1>{{.Title}}</h1>
  <div class="meta">{{.Count}} 条 · 更新于 {{.Updated}}</div>
  <div class="links">
    <a href="{{.AtomURL}}">Atom</a>
    <a href="{{.JSONURL}}">JSON</a>
  </div>
  {{if .IsEmpty}}
  <div class="empty">暂无内容</div>
  {{else}}
  <ol class="items">
    {{range .Items}}
    <li class="item">
      <h2 class="title">{{if .URL}}<a href="{{.URL}}" target="_blank" rel="noopener noreferrer">{{.Title}}</a>{{else}}{{.Title}}{{end}}</h2>
      <div class="byline">{{.Byline}}</div>
      {{if .Summary}}<div class="summary">{{.Summary}}</div>{{end}}
    </li>
    {{end}}
  </ol>
  {{end}}
  <footer>由 Krss 生成 · 只读分享</footer>
</main>
</body>
</html>`

// shareErrorPage 公开网页版极简错误页数据。
type shareErrorPage struct {
	Title   string
	Message string
}

var shareErrorTemplate = template.Must(template.New("share_error").Parse(shareErrorTemplateSrc))

const shareErrorTemplateSrc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}} · Krss 只读分享</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f7f4ee; color: #1a1714; font-family: -apple-system, BlinkMacSystemFont, "MiSans", "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif; line-height: 1.6; }
  main { max-width: 720px; margin: 0 auto; padding: 64px 20px; }
  .kicker { font-size: 12px; letter-spacing: .08em; color: #8a8071; }
  h1 { font-size: 22px; margin: 8px 0 6px; }
  p { font-size: 14px; color: #6b6357; margin: 0; }
  footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid #e3ddd2; font-size: 12px; color: #8a8071; }
</style>
</head>
<body>
<main>
  <div class="kicker">只读分享</div>
  <h1>{{.Title}}</h1>
  <p>{{.Message}}</p>
  <footer>由 Krss 生成 · 只读分享</footer>
</main>
</body>
</html>`
