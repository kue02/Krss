package handler_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 插件详情 README 的后备渲染：历史/第三方来源只带 Markdown 原文时，前端把它交给这个接口，
// 用与市场 README 相同的 goldmark 管线转成 HTML，避免弹窗里露出 md 源码。
func TestPluginHandler_RenderReadme(t *testing.T) {
	e := newBundleHandlerServer(t)

	rec := doPOSTJSON(t, e, "/api/plugins/market/readme/render", `{"markdown":"# 标题\n\n- 第一项\n- **第二项**\n"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var resp struct {
		HTML string `json:"html"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Contains(t, resp.HTML, "<h1>标题</h1>")
	require.Contains(t, resp.HTML, "<li>第一项</li>")
	require.Contains(t, resp.HTML, "<strong>第二项</strong>")
	require.NotContains(t, resp.HTML, "# 标题")
}

func TestPluginHandler_RenderReadme_RejectsOversizedBody(t *testing.T) {
	e := newBundleHandlerServer(t)

	body := `{"markdown":"` + strings.Repeat("a", 8<<20) + `"}`
	rec := doPOSTJSON(t, e, "/api/plugins/market/readme/render", body)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
}

func TestPluginHandler_RenderReadme_EmptyMarkdown(t *testing.T) {
	e := newBundleHandlerServer(t)

	rec := doPOSTJSON(t, e, "/api/plugins/market/readme/render", `{"markdown":"  \n"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var resp struct {
		HTML string `json:"html"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, "", resp.HTML)
}

func TestPluginHandler_RenderReadme_InvalidJSON(t *testing.T) {
	e := newBundleHandlerServer(t)

	rec := doPOSTJSON(t, e, "/api/plugins/market/readme/render", `{"markdown":`)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "请求体不合法或超过大小限制")
}

func TestPluginHandler_RenderReadme_EscapesRawHTML(t *testing.T) {
	e := newBundleHandlerServer(t)

	rec := doPOSTJSON(t, e, "/api/plugins/market/readme/render", `{"markdown":"**加粗** <script>alert(1)</script>"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var resp struct {
		HTML string `json:"html"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Contains(t, resp.HTML, "<strong>加粗</strong>")
	require.NotContains(t, resp.HTML, "<script>")
}
