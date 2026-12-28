package handler

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRewriteVerifyLocation(t *testing.T) {
	const (
		origin = "https://www.zhihu.com"
		prefix = "/api/plugin-login-verify/tok"
	)
	cases := []struct {
		location string
		want     string
		ok       bool
	}{
		{"", "", true},
		{"https://www.zhihu.com/account/unhuman?type=unhuman&need_login=true", prefix + "/account/unhuman?type=unhuman&need_login=true", true},
		{"http://www.zhihu.com/account/unhuman", prefix + "/account/unhuman", true},
		{"//www.zhihu.com/signin#top", prefix + "/signin#top", true},
		{"/account/unhuman", prefix + "/account/unhuman", true},
		{"https://www.zhihu.com", prefix + "/", true},
		// 站外 / 伪装同源后缀 / 用户信息 / 非常规 scheme 一律拒绝。
		{"https://evil.example/steal", "", false},
		{"https://www.zhihu.com.evil.example/steal", "", false},
		{"http://evil.example/www.zhihu.com", "", false},
		{"https://user:pass@www.zhihu.com/", "", false},
		{"javascript:alert(1)", "", false},
		{"//evil.example/steal", "", false},
	}
	for _, tc := range cases {
		got, ok := rewriteVerifyLocation(tc.location, origin, prefix)
		require.Equal(t, tc.ok, ok, "location=%q", tc.location)
		require.Equal(t, tc.want, got, "location=%q", tc.location)
	}
}

func TestRewriteVerifyBodyURLs(t *testing.T) {
	const (
		origin = "https://www.zhihu.com"
		prefix = "/api/plugin-login-verify/tok"
	)
	body := []byte(`<script>window.location.replace('http://www.zhihu.com/account/unhuman?type=unhuman')</script>` +
		`<a href="https://www.zhihu.com/signin">登录</a>` +
		`<img src="//www.zhihu.com/img/logo.png">` +
		`<a href="https://evil.example/steal">站外</a>`)
	out := string(rewriteVerifyBodyURLs(body, prefix, origin))
	require.Contains(t, out, `window.location.replace('`+prefix+`/account/unhuman?type=unhuman')`)
	require.Contains(t, out, `href="`+prefix+`/signin"`)
	require.Contains(t, out, `src="`+prefix+`/img/logo.png"`)
	require.Contains(t, out, `href="https://evil.example/steal"`)
	require.NotContains(t, out, "www.zhihu.com")
	// 上游 HTML 没有 http-equiv refresh 时原样返回可解析内容。
	require.Contains(t, string(rewriteVerifyBodyURLs(body, prefix, "")), "www.zhihu.com")
}

func TestInjectPluginVerifyScriptPatchesLocationAndPostsToken(t *testing.T) {
	body := []byte(`<html><head><meta charset="utf-8"></head><body>ok</body></html>`)
	out := string(injectPluginVerifyScript(body, "/api/plugin-login-verify/tok", "tok", "https://www.zhihu.com", []string{"验证成功"}))
	require.Contains(t, out, "Location.prototype.replace")
	require.Contains(t, out, "Location.prototype.assign")
	require.Contains(t, out, `"krss-login-verified"`)
	require.Contains(t, out, `T = "tok"`)
	// 注入脚本必须在 <head> 之后、页面原有脚本之前执行。
	require.Less(t, strings.Index(out, "<head>"), strings.Index(out, "Location.prototype.replace"))
	require.Less(t, strings.Index(out, "Location.prototype.replace"), strings.Index(out, "<meta charset"))
	// token 中的特殊字符不会破坏脚本字面量。
	escaped := string(injectPluginVerifyScript(body, "/p", `x"</script>`, "https://www.zhihu.com", nil))
	require.NotContains(t, escaped, `T="x"</script>"`)
	require.Contains(t, escaped, `\u003c/script\u003e`)
}
