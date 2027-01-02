package service

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type mirrorTestTransport func(*http.Request) (*http.Response, error)

func (f mirrorTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func withRuntimeMirrors(t *testing.T, prefixes []string) {
	t.Helper()
	prev := runtimeMirrorPrefixes.Load()
	setRuntimeMirrorPrefixes(prefixes)
	t.Cleanup(func() {
		runtimeMirrorPrefixes.Store(prev)
	})
}

func TestGithubURLCandidates_MirrorFirstOfficialLast(t *testing.T) {
	withRuntimeMirrors(t, nil)
	t.Setenv("KRSS_GITHUB_MIRRORS", "https://gh-proxy.com/,https://ghfast.top")
	got := githubURLCandidates("https://github.com/o/r/releases/download/v1/a.zip")
	require.Equal(t, []string{
		"https://gh-proxy.com/https://github.com/o/r/releases/download/v1/a.zip",
		"https://ghfast.top/https://github.com/o/r/releases/download/v1/a.zip",
		"https://github.com/o/r/releases/download/v1/a.zip",
	}, got)
	// GitHub API 同样支持加速前缀。
	apiGot := githubURLCandidates("https://api.github.com/search/repositories?q=topic:krss-plugin")
	require.Equal(t, []string{
		"https://gh-proxy.com/https://api.github.com/search/repositories?q=topic:krss-plugin",
		"https://ghfast.top/https://api.github.com/search/repositories?q=topic:krss-plugin",
		"https://api.github.com/search/repositories?q=topic:krss-plugin",
	}, apiGot)
	// 非 GitHub 地址不套镜像（自建镜像/内网源保持原样）。
	require.Equal(t, []string{"http://127.0.0.1:8080/registry.json"},
		githubURLCandidates("http://127.0.0.1:8080/registry.json"))
}

func TestGithubURLCandidates_MirrorDisabledOnlyOfficial(t *testing.T) {
	withRuntimeMirrors(t, []string{})
	require.Equal(t, []string{"https://github.com/o/r/a.zip"},
		githubURLCandidates("https://github.com/o/r/a.zip"))
}

func TestGithubMirrorPrefixes_OffAndDefaults(t *testing.T) {
	withRuntimeMirrors(t, nil)
	t.Setenv("KRSS_GITHUB_MIRRORS", "off")
	require.Empty(t, githubMirrorPrefixes())
	t.Setenv("KRSS_GITHUB_MIRRORS", "")
	require.Empty(t, githubMirrorPrefixes())
}

func TestDefaultGitHubMirrors_MultipleVerifiedSources(t *testing.T) {
	got := DefaultGitHubMirrors()
	require.GreaterOrEqual(t, len(got), 3)
	require.Contains(t, got, "https://gh-proxy.com")
	require.Contains(t, got, "https://gh-proxy.org")
	require.Contains(t, got, "https://ghfast.top")
	require.NotContains(t, got, "https://githubproxy.cc", "已停用镜像不应再作为默认源")
	// 返回副本：调用方改返回值不能污染内置列表。
	got[0] = "https://mutated.example"
	require.Equal(t, "https://gh-proxy.com", DefaultGitHubMirrors()[0])
}

func TestGithubURLCandidates_SkipsDiscontinuedMirror(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://githubproxy.cc", "https://gh-proxy.com"})
	got := githubURLCandidates("https://raw.githubusercontent.com/o/r/main/registry.json")
	require.Equal(t, []string{
		"https://gh-proxy.com/https://raw.githubusercontent.com/o/r/main/registry.json",
		"https://raw.githubusercontent.com/o/r/main/registry.json",
	}, got)
}

func TestDoWithGitHubMirrors_PrefersMirrorsThenOfficial(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://m1.test", "https://m2.test"})
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		if strings.HasPrefix(req.URL.Host, "m1.test") {
			return &http.Response{StatusCode: http.StatusBadGateway, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("bad")), Request: req}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("ok")), Request: req}, nil
	})}
	raw := "https://raw.githubusercontent.com/o/r/main/registry.json"
	resp, used, err := doWithGitHubMirrors(context.Background(), client, raw, nil)
	require.NoError(t, err)
	require.Equal(t, "https://m2.test/"+raw, used)
	require.Len(t, seen, 2, "镜像成功时不应再访问官方")
	require.Equal(t, "https://m1.test/"+raw, seen[0])
	require.Equal(t, "https://m2.test/"+raw, seen[1])
	body, _ := io.ReadAll(resp.Body)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, "ok", string(body))
}

func TestDoWithGitHubMirrors_AllMirrorsFailFallsBackOfficial(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://m1.test", "https://m2.test"})
	var seen []string
	raw := "https://github.com/o/r/releases/download/v1/a.zip"
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		switch {
		case strings.HasPrefix(req.URL.Host, "m1.test"):
			return nil, errors.New("dial failed")
		case strings.HasPrefix(req.URL.Host, "m2.test"):
			return &http.Response{StatusCode: http.StatusNotFound, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("404")), Request: req}, nil
		default:
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("official")), Request: req}, nil
		}
	})}
	resp, used, err := doWithGitHubMirrors(context.Background(), client, raw, nil)
	require.NoError(t, err)
	require.Equal(t, raw, used)
	require.Equal(t, []string{"https://m1.test/" + raw, "https://m2.test/" + raw, raw}, seen)
	require.NoError(t, resp.Body.Close())
}

func TestDoWithGitHubMirrors_SharesDeadlineAcrossCandidates(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://slow.test"})
	raw := "https://raw.githubusercontent.com/o/r/main/registry.json"
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		if strings.Contains(req.URL.Host, "slow.test") {
			<-req.Context().Done()
			return nil, req.Context().Err()
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("official")), Request: req}, nil
	})}
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Millisecond)
	defer cancel()
	start := time.Now()
	resp, used, err := doWithGitHubMirrors(ctx, client, raw, nil)
	require.NoError(t, err)
	require.Equal(t, raw, used, "慢镜像超时后仍应在总预算内尝试官方兜底")
	require.Less(t, time.Since(start), 2*time.Second)
	require.NoError(t, resp.Body.Close())
}

func TestDoWithGitHubMirrors_NoDeadlineUsesBoundedTotalBudget(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://slow.test"})
	raw := "https://raw.githubusercontent.com/o/r/main/registry.json"
	client := &http.Client{
		Timeout: 300 * time.Millisecond,
		Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
			if strings.Contains(req.URL.Host, "slow.test") {
				<-req.Context().Done()
				return nil, req.Context().Err()
			}
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("official")), Request: req}, nil
		}),
	}
	start := time.Now()
	resp, used, err := doWithGitHubMirrors(context.Background(), client, raw, nil)
	require.NoError(t, err)
	require.Equal(t, raw, used, "无 deadline 时也应在 client.Timeout 总预算内回退官方")
	require.Less(t, time.Since(start), 2*time.Second)
	require.NoError(t, resp.Body.Close())
}

func TestDoWithGitHubMirrors_Mirror404JumpsToOfficial(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://m1.test", "https://m2.test"})
	raw := "https://raw.githubusercontent.com/o/r/main/reviewed.json"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		status := http.StatusOK
		if strings.HasPrefix(req.URL.Host, "m1.test") {
			status = http.StatusNotFound
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("resp")), Request: req}, nil
	})}
	resp, used, err := doWithGitHubMirrors(context.Background(), client, raw, nil)
	require.NoError(t, err)
	require.Equal(t, raw, used)
	require.Equal(t, []string{"https://m1.test/" + raw, raw}, seen, "镜像 404 后应跳过其余镜像直接向官方确认")
	require.NoError(t, resp.Body.Close())
}
