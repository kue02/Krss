package service

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// GFM 扩展：表格 / 任务列表 / 删除线 / 自动链接按 GitHub 风格渲染。
func TestRenderReadme_GFM(t *testing.T) {
	t.Run("表格渲染成 table", func(t *testing.T) {
		html := renderReadme("| A | B |\n| --- | --- |\n| 1 | 2 |\n")
		require.Contains(t, html, "<table>")
		require.Contains(t, html, "<th>A</th>")
		require.Contains(t, html, "<td>1</td>")
	})

	t.Run("任务列表渲染成复选框", func(t *testing.T) {
		html := renderReadme("- [x] 已完成\n- [ ] 待办\n")
		require.Contains(t, html, "<input")
		require.Contains(t, html, `type="checkbox"`)
	})

	t.Run("删除线渲染成 del", func(t *testing.T) {
		html := renderReadme("这是 ~~废弃~~ 内容\n")
		require.Contains(t, html, "<del>废弃</del>")
	})

	t.Run("裸链接自动成链接", func(t *testing.T) {
		html := renderReadme("详见 https://example.com/foo 页面\n")
		require.Contains(t, html, `<a href="https://example.com/foo">`)
	})
}

// 安全口径：不开 html.Unsafe，raw HTML 不会变成可执行标签（转义或整体省略均可）。
func TestRenderReadme_RawHTMLEscaped(t *testing.T) {
	html := renderReadme(`<script>alert(1)</script><img src="x">`)
	require.NotContains(t, html, "<script>")
	require.NotContains(t, html, "<img")
	// goldmark 对不安全 HTML 要么转义成实体，要么整体替换为注释，二者都不产生真实标签。
	require.True(t, strings.Contains(html, "&lt;script&gt;") || strings.Contains(html, "raw HTML omitted"))
}

// 插件仓 README 常用相对路径引用截图和文档；按 README 源地址补成绝对地址，
// 否则浏览器会把 `docs/screenshots/x.png` 拼到 Krss 页面上而 404。
func TestRenderReadmeWithBase_ResolvesRelativeURLs(t *testing.T) {
	base := "https://raw.githubusercontent.com/kue02/krss-plugins/main/plugins/paper-screen/README.md"
	src := strings.Join([]string{
		"![截图](docs/screenshots/linen.png)",
		"![绝对地址](https://cdn.example.com/a.png)",
		"[说明](../guide.md)",
		"[页内](#安装)",
	}, "\n\n")
	html := renderReadmeWithBase(src, base)
	require.Contains(t, html, `src="https://raw.githubusercontent.com/kue02/krss-plugins/main/plugins/paper-screen/docs/screenshots/linen.png"`)
	require.Contains(t, html, `src="https://cdn.example.com/a.png"`)
	require.Contains(t, html, `href="https://raw.githubusercontent.com/kue02/krss-plugins/main/plugins/guide.md"`)
	require.Contains(t, html, `href="#%E5%AE%89%E8%A3%85"`)

	// 没有基准地址时保持旧行为（相对地址字符串原样透传）。
	plain := renderReadme("![截图](docs/screenshots/linen.png)")
	require.Contains(t, plain, `src="docs/screenshots/linen.png"`)
}
