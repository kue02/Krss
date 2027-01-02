package service

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"
)

// defaultGitHubMirrors 内置 GitHub 加速前缀（前缀 + "/" + 完整 GitHub URL）。
// 2027-01-01 实测可用：小文件与 release 包均能走通；开启镜像时优先逐个尝试，
// 全部不可用再回退官方直连。可用 KRSS_GITHUB_MIRRORS 覆盖（逗号分隔；off/0/false 关闭）。
var defaultGitHubMirrors = []string{
	"https://gh-proxy.com",
	"https://gh-proxy.org",
	"https://githubproxy.cc",
	"https://ghfast.top",
}

// DefaultGitHubMirrors 返回内置加速源的副本（供设置接口展示与「恢复默认」使用）。
func DefaultGitHubMirrors() []string {
	return append([]string(nil), defaultGitHubMirrors...)
}

// githubMirrorPrefixes 返回当前启用的镜像前缀列表（已去空白/尾部斜杠）。
func githubMirrorPrefixes() []string {
	// 运行期由设置页写入的配置优先（nil = 没配过，走环境变量/默认）。
	if p := runtimeMirrorPrefixes.Load(); p != nil {
		return *p
	}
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

// runtimeMirrorPrefixes 设置页保存后的镜像配置（空切片 = 明确关闭）。
var runtimeMirrorPrefixes atomic.Pointer[[]string]

// setRuntimeMirrorPrefixes 更新运行期镜像配置；nil 表示回退到环境变量/默认。
func setRuntimeMirrorPrefixes(prefixes []string) {
	if prefixes == nil {
		runtimeMirrorPrefixes.Store(nil)
		return
	}
	clean := make([]string, 0, len(prefixes))
	for _, p := range prefixes {
		if p = strings.TrimRight(strings.TrimSpace(p), "/"); p != "" {
			clean = append(clean, p)
		}
	}
	runtimeMirrorPrefixes.Store(&clean)
}

// isGitHubURL 只对 GitHub 的仓库/原始文件地址套镜像，其它源（自建镜像、内网）保持原样。
func isGitHubURL(raw string) bool {
	lower := strings.ToLower(raw)
	return strings.HasPrefix(lower, "https://github.com/") ||
		strings.HasPrefix(lower, "http://github.com/") ||
		strings.HasPrefix(lower, "https://raw.githubusercontent.com/") ||
		strings.HasPrefix(lower, "https://objects.githubusercontent.com/") ||
		strings.HasPrefix(lower, "https://release-assets.githubusercontent.com/") ||
		strings.HasPrefix(lower, "https://codeload.github.com/") ||
		// GitHub 搜索 API 同样可被通用前缀代理（带token 的请求由调用方自行选择直连，避免泄露凭据）。
		strings.HasPrefix(lower, "https://api.github.com/")
}

// githubURLCandidates 镜像按配置顺序在前（设置了加速源就优先走镜像），官方地址兜底在最后；
// 未配置镜像 / 关闭镜像时只有一个官方候选。非 GitHub 地址保持原样。
func githubURLCandidates(raw string) []string {
	if !isGitHubURL(raw) {
		return []string{raw}
	}
	prefixes := githubMirrorPrefixes()
	out := make([]string, 0, len(prefixes)+1)
	for _, p := range prefixes {
		out = append(out, p+"/"+raw)
	}
	out = append(out, raw)
	return out
}

// doWithGitHubMirrors 依次尝试候选地址（镜像优先、官方兜底），返回首个 2xx 响应及实际使用的地址。
// 4xx/5xx 与网络错误都继续试下一个；全部失败返回最后一个错误（或状态码错误）。
type httpStatusError struct {
	code int
}

func (e *httpStatusError) Error() string {
	return fmt.Sprintf("返回 %d", e.code)
}

func doWithGitHubMirrors(ctx context.Context, client *http.Client, rawURL string, headers map[string]string) (*http.Response, string, error) {
	candidates := githubURLCandidates(rawURL)
	var lastErr error
	// 每个候选单独限时：直连/镜像都可能「挂着不动」，不能让它吃光总预算。
	// 调用方带总截止时间且候选多于一个时，按剩余候选数均分剩余时间，保证每个镜像和官方兜底都有机会。
	// 调用方没带 deadline 时用 client.Timeout（最长 20s）作为总预算，避免多个死镜像串行各等一次超时。
	deadline, hasDeadline := ctx.Deadline()
	if !hasDeadline {
		budget := 20 * time.Second
		if client.Timeout > 0 && client.Timeout < budget {
			budget = client.Timeout
		}
		deadline = time.Now().Add(budget)
	}
	for i := 0; i < len(candidates); i++ {
		u := candidates[i]
		attemptTimeout := 12 * time.Second
		if len(candidates) == 1 {
			// 只有官方一个候选时（镜像关闭）缩短到 6s：直连不通就尽快报错，别让页面空转十几秒。
			attemptTimeout = 6 * time.Second
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			if lastErr == nil {
				lastErr = ctx.Err()
			}
			break
		}
		if len(candidates) > 1 {
			if share := remaining / time.Duration(len(candidates)-i); share < attemptTimeout {
				attemptTimeout = share
			}
		} else if remaining < attemptTimeout {
			attemptTimeout = remaining
		}
		if client.Timeout > 0 && client.Timeout < attemptTimeout {
			attemptTimeout = client.Timeout
		}
		if attemptTimeout <= 0 {
			attemptTimeout = time.Millisecond
		}
		attemptClient := *client
		attemptClient.Timeout = attemptTimeout
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			lastErr = err
			continue
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := attemptClient.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return resp, u, nil
		}
		status := resp.StatusCode
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
		_ = resp.Body.Close()
		lastErr = &httpStatusError{code: status}
		// 镜像明确返回 404/410 时不再挨个试其它镜像：直接跳到官方候选确认，避免缺失文件/失效链接拖满超时。
		if (status == http.StatusNotFound || status == http.StatusGone) && u != rawURL && len(candidates) > 1 {
			i = len(candidates) - 2
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有可用地址")
	}
	return nil, "", lastErr
}
