package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestFetchPluginMarket_MirrorFirst(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://mirror.test"})
	raw := "https://raw.githubusercontent.com/kue02/krss-plugins/main/registry.json"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		if req.URL.String() != "https://mirror.test/"+raw {
			return nil, io.ErrUnexpectedEOF
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"version":1,"plugins":[{"id":"bark","name":"Bark 推送","version":"1.2.0","platforms":{}}]}`)),
			Request:    req,
		}, nil
	})}
	items, err := FetchPluginMarket(context.Background(), client, raw)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "bark", items[0].ID)
	require.Equal(t, []string{"https://mirror.test/" + raw}, seen, "开启镜像后首次拉取应走镜像而不是官方")
}

func TestDownloadAndVerify_MirrorFirstSucceeds(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://mirror.test"})
	payload := []byte("plugin-zip-bytes")
	sum := sha256.Sum256(payload)
	want := hex.EncodeToString(sum[:])
	rawURL := "https://github.com/kue02/krss-plugins/releases/download/v1/bark.zip"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		if req.URL.String() != "https://mirror.test/"+rawURL {
			return &http.Response{StatusCode: http.StatusInternalServerError, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("no")), Request: req}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(payload))), Request: req}, nil
	})}
	got, err := downloadAndVerifyWithTimeouts(context.Background(), client, MarketPlatform{URL: rawURL, SHA256: want}, true, pluginDownloadTimeouts{Attempt: time.Second, Total: 2 * time.Second})
	require.NoError(t, err)
	require.Equal(t, payload, got)
	require.Equal(t, []string{"https://mirror.test/" + rawURL}, seen, "镜像可用时不应再请求官方")
}

func TestDownloadAndVerify_Mirror404FallsBackOfficial(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://mirror.test"})
	payload := []byte("official-bytes")
	sum := sha256.Sum256(payload)
	want := hex.EncodeToString(sum[:])
	rawURL := "https://github.com/kue02/krss-plugins/releases/download/v1/bark.zip"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		if req.URL.String() == "https://mirror.test/"+rawURL {
			return &http.Response{StatusCode: http.StatusNotFound, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("404")), Request: req}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(payload))), Request: req}, nil
	})}
	got, err := downloadAndVerifyWithTimeouts(context.Background(), client, MarketPlatform{URL: rawURL, SHA256: want}, true, pluginDownloadTimeouts{Attempt: time.Second, Total: 2 * time.Second})
	require.NoError(t, err)
	require.Equal(t, payload, got)
	require.Equal(t, []string{"https://mirror.test/" + rawURL, rawURL}, seen, "镜像 404 不能判未发布，应回退官方")
}

func TestFetchExternalBundle_MirrorFirst(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://mirror.test"})
	rawURL := "https://raw.githubusercontent.com/o/r/main/bundle.json"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"id":"combo","name":"镜像包","plugins":[{"url":"https://github.com/o/r#bark"}]}`)),
			Request:    req,
		}, nil
	})}
	svc := newBundleTestService(t, "", client)
	item, err := svc.fetchExternalBundle(context.Background(), rawURL)
	require.NoError(t, err)
	require.Equal(t, "镜像包", item.Name)
	require.Equal(t, []string{"https://mirror.test/" + rawURL}, seen)
}

func TestProbeCommunityBundle_MirrorFirst(t *testing.T) {
	withRuntimeMirrors(t, []string{"https://mirror.test"})
	rawURL := "https://raw.githubusercontent.com/o/r/main/bundle.json"
	var seen []string
	client := &http.Client{Transport: mirrorTestTransport(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.URL.String())
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"id":"combo","name":"社区包","plugins":[{"url":"https://github.com/o/r#bark"}]}`)),
			Request:    req,
		}, nil
	})}
	item, ok := probeCommunityBundle(context.Background(), client, rawURL, communityRepo{FullName: "o/r"}, false)
	require.True(t, ok)
	require.Equal(t, "o/r", item.ID)
	require.Equal(t, "社区包", item.Name)
	require.Equal(t, []string{"https://mirror.test/" + rawURL}, seen)
}

func TestMirrorSettings_PutPrefersMirrorsAndCanDisable(t *testing.T) {
	withRuntimeMirrors(t, nil)
	svc := newBundleTestService(t, "", nil)
	ctx := context.Background()

	require.NoError(t, svc.PutMirrorSettings(ctx, true, []string{"https://custom.test/", "https://second.test"}))
	enabled, prefixes, err := svc.MirrorSettings(ctx)
	require.NoError(t, err)
	require.True(t, enabled)
	require.Equal(t, []string{"https://custom.test", "https://second.test"}, prefixes)
	raw := "https://raw.githubusercontent.com/o/r/main/registry.json"
	require.Equal(t, []string{"https://custom.test/" + raw, "https://second.test/" + raw, raw}, githubURLCandidates(raw))

	// 开启但清空前缀：回退内置多源默认，不变成关闭。
	require.NoError(t, svc.PutMirrorSettings(ctx, true, nil))
	_, defaults, err := svc.MirrorSettings(ctx)
	require.NoError(t, err)
	require.Equal(t, DefaultGitHubMirrors(), defaults)

	// 关闭：没有任何镜像候选，只走官方。
	require.NoError(t, svc.PutMirrorSettings(ctx, false, []string{"https://ignored.test"}))
	enabled, prefixes, err = svc.MirrorSettings(ctx)
	require.NoError(t, err)
	require.False(t, enabled)
	require.Empty(t, prefixes)
	require.Equal(t, []string{raw}, githubURLCandidates(raw))
}
