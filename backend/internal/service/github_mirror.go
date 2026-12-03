package service

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
)

// defaultGitHubMirrors 直连 GitHub 不通时的加速前缀（与 Magpie 同一思路：
// 镜像只是「前缀 + 完整 GitHub URL」，官方地址永远排第一，失败才回退）。
// 可用 KRSS_GITHUB_MIRRORS 覆盖（逗号分隔；off/0/false 关闭）。
var defaultGitHubMirrors = []string{"https://gh-proxy.com"}

// githubMirrorPrefixes 返回当前启用的镜像前缀列表（已去空白/尾部斜杠）。
func githubMirrorPrefixes() []string {
	raw, ok := os.LookupEnv("KRSS_GITHUB_MIRRORS")
	if !ok {
		return defaultGitHubMirrors
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "off", "0", "false", "no":
		return nil
	}
	out := make([]string, 0, 4)
	for _, p := range strings.Split(raw, ",") {
		if p = strings.TrimRight(strings.TrimSpace(p), "/"); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// isGitHubURL 只对 GitHub 的仓库/原始文件地址套镜像，其它源（自建镜像、内网）保持原样。
func isGitHubURL(raw string) bool {
	lower := strings.ToLower(raw)
	return strings.HasPrefix(lower, "https://github.com/") ||
		strings.HasPrefix(lower, "http://github.com/") ||
		strings.HasPrefix(lower, "https://raw.githubusercontent.com/") ||
		strings.HasPrefix(lower, "https://objects.githubusercontent.com/") ||
		strings.HasPrefix(lower, "https://codeload.github.com/")
}

// githubURLCandidates 官方地址在前，镜像按配置顺序在后。
func githubURLCandidates(raw string) []string {
	out := []string{raw}
	if !isGitHubURL(raw) {
		return out
	}
	for _, p := range githubMirrorPrefixes() {
		out = append(out, p+"/"+raw)
	}
	return out
}

// doWithGitHubMirrors 依次尝试官方与镜像地址，返回首个 2xx 响应及实际使用的地址。
// 4xx/5xx 与网络错误都继续试下一个；全部失败返回最后一个错误（或状态码错误）。
func doWithGitHubMirrors(ctx context.Context, client *http.Client, rawURL string, headers map[string]string) (*http.Response, string, error) {
	candidates := githubURLCandidates(rawURL)
	var lastErr error
	for _, u := range candidates {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			lastErr = err
			continue
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return resp, u, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
		_ = resp.Body.Close()
		lastErr = fmt.Errorf("返回 %d", resp.StatusCode)
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有可用地址")
	}
	return nil, "", lastErr
}
