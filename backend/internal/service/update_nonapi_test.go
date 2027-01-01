package service_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/db"
	"krss/backend/internal/service"
	"krss/backend/pkg/network"
)

const nonAPIRepoPath = "kue02/Krss"

// TestUpdateService_Check_NonAPIStableFallback：API 列表 404 后，非 API 兜底走 releases/latest 302 + manifest。
func TestUpdateService_Check_NonAPIStableFallback(t *testing.T) {
	dataDir := t.TempDir()
	version := "1.4.7"
	tag := "v" + version
	assetName := "krss-1.4.7-linux-" + runtime.GOARCH + ".tar.gz"
	pkg := buildUpdateTarball(t, fakeUpdateBinary(version, "nonapi1", "2026-12-25T10:00:00Z", "stable", db.SchemaVersion))
	manifest := staticManifest(t, staticManifestOpts{
		channel: "stable", version: version, commit: "nonapi1",
		builtAt: "2026-12-25T10:00:00Z", schema: db.SchemaVersion,
		assetName: assetName, pkg: pkg,
	})

	var apiHits, webHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			atomic.AddInt32(&apiHits, 1)
			http.NotFound(w, r)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/latest":
			atomic.AddInt32(&webHits, 1)
			http.Redirect(w, r, "/"+nonAPIRepoPath+"/releases/tag/"+tag, http.StatusFound)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/tag/"+tag:
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+tag+"/manifest.json":
			_, _ = w.Write(manifest)
		case strings.HasSuffix(r.URL.Path, assetName):
			_, _ = w.Write(pkg)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	svc := service.NewUpdateService(
		network.NewClientFactoryForTest(srv.Client()),
		service.WithUpdateAPIBase(srv.URL),
		service.WithUpdateNonAPIEnabled(true),
		service.WithUpdateNonAPIBase(srv.URL),
		service.WithUpdateDataDir(dataDir),
		service.WithUpdateSettingsRepo(newSettingsRepoStub()),
		service.WithUpdateMode("managed"),
		service.WithUpdateArch(runtime.GOARCH),
		service.WithUpdateCurrentVersion("1.4.6"),
		service.WithUpdateCurrentBuild("old0001", "2026-12-01T00:00:00Z", "stable"),
	)

	info, err := svc.Check(context.Background())
	require.NoError(t, err)
	require.Equal(t, "stable", info.Channel)
	require.Equal(t, version, info.LatestVersion)
	require.True(t, info.HasUpdate)
	require.Equal(t, int32(1), atomic.LoadInt32(&webHits), "非 API 兜底应命中 web 源")
	require.Greater(t, atomic.LoadInt32(&apiHits), int32(0))
}

// TestUpdateService_Check_NonAPIDevAtomFallback：dev 通道非 API 兜底解析 releases.atom 找最新 dev 预发布。
func TestUpdateService_Check_NonAPIDevAtomFallback(t *testing.T) {
	dataDir := t.TempDir()
	version := "1.4.8-dev.46+def5678"
	tag := "v" + version
	assetName := "krss-" + version + "-linux-" + runtime.GOARCH + ".tar.gz"
	pkg := buildUpdateTarball(t, fakeUpdateBinary(version, "def5678", "2026-12-26T03:00:00Z", "dev", db.SchemaVersion))
	manifest := staticManifest(t, staticManifestOpts{
		channel: "dev", version: version, commit: "def5678",
		builtAt: "2026-12-26T03:00:00Z", schema: db.SchemaVersion,
		assetName: assetName, pkg: pkg,
	})

	atom := `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>v1.4.8-dev.45+abc1234</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/v1.4.8-dev.45+abc1234"/>
  </entry>
  <entry>
    <title>develop</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/develop"/>
  </entry>
  <entry>
    <title>v1.4.8-dev.46+def5678</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/` + tag + `"/>
  </entry>
</feed>`

	var apiHits, atomHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			atomic.AddInt32(&apiHits, 1)
			http.NotFound(w, r)
		case strings.HasSuffix(r.URL.Path, "/releases.atom"):
			atomic.AddInt32(&atomHits, 1)
			_, _ = w.Write([]byte(atom))
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+tag+"/manifest.json":
			_, _ = w.Write(manifest)
		case strings.HasSuffix(r.URL.Path, assetName):
			_, _ = w.Write(pkg)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	settings := newSettingsRepoStub()
	require.NoError(t, settings.Set(context.Background(), "update.channel", "dev"))
	svc := service.NewUpdateService(
		network.NewClientFactoryForTest(srv.Client()),
		service.WithUpdateAPIBase(srv.URL),
		service.WithUpdateNonAPIEnabled(true),
		service.WithUpdateNonAPIBase(srv.URL),
		service.WithUpdateDataDir(dataDir),
		service.WithUpdateSettingsRepo(settings),
		service.WithUpdateMode("managed"),
		service.WithUpdateArch(runtime.GOARCH),
		service.WithUpdateCurrentVersion("1.4.6"),
		service.WithUpdateCurrentBuild("old0001", "2026-12-01T00:00:00Z", "stable"),
	)

	info, err := svc.Check(context.Background())
	require.NoError(t, err)
	require.Equal(t, "dev", info.Channel)
	require.Equal(t, version, info.LatestVersion)
	require.True(t, info.HasUpdate)
	require.Equal(t, int32(1), atomic.LoadInt32(&atomHits), "dev 非 API 兜底应解析 atom")
	require.Greater(t, atomic.LoadInt32(&apiHits), int32(0))
}

// TestUpdateService_NonAPI_429DoesNotPersistCooldown：非 API web 源（github.com 302 / atom）
// 403/429 是静态源偶发错误，不写持久化冷却；新实例（无内存短缓存）必须重新出网尝试，
// 不能被上个实例留下的冷却锁死 API 通道。
func TestUpdateService_NonAPI_429DoesNotPersistCooldown(t *testing.T) {
	dataDir := t.TempDir()
	var apiHits, webHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			atomic.AddInt32(&apiHits, 1)
			http.NotFound(w, r)
		default:
			atomic.AddInt32(&webHits, 1)
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"message":"secondary rate limit"}`))
		}
	}))
	t.Cleanup(srv.Close)

	newSvc := func() service.UpdateService {
		return service.NewUpdateService(
			network.NewClientFactoryForTest(srv.Client()),
			service.WithUpdateAPIBase(srv.URL),
			service.WithUpdateNonAPIEnabled(true),
			service.WithUpdateNonAPIBase(srv.URL),
			service.WithUpdateDataDir(dataDir),
			service.WithUpdateSettingsRepo(newSettingsRepoStub()),
			service.WithUpdateMode("managed"),
			service.WithUpdateArch(runtime.GOARCH),
			service.WithUpdateCurrentVersion("1.4.6"),
			service.WithUpdateCurrentBuild("old0001", "2026-12-01T00:00:00Z", "stable"),
		)
	}

	_, err := newSvc().Check(context.Background())
	require.Error(t, err)
	require.ErrorIs(t, err, service.ErrUpdateRateLimited)
	firstWebHits := atomic.LoadInt32(&webHits)
	firstAPIHits := atomic.LoadInt32(&apiHits)

	// 新实例（模拟重启）：没有持久化冷却，非 API 路径与 API 列表都应再次出网。
	_, err = newSvc().Check(context.Background())
	require.Error(t, err)
	require.ErrorIs(t, err, service.ErrUpdateRateLimited)
	require.Equal(t, firstWebHits+1, atomic.LoadInt32(&webHits), "非 API 限流不得写持久化冷却，重启后必须重试")
	require.Equal(t, firstAPIHits+1, atomic.LoadInt32(&apiHits))
}

// TestUpdateService_Cooldown_ExpiresAfterRestart：冷却截止时间过后，新实例必须重新出网。
func TestUpdateService_Cooldown_ExpiresAfterRestart(t *testing.T) {
	dataDir := t.TempDir()
	reset := time.Now().UTC().Add(20 * time.Minute).Truncate(time.Second)
	var webHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&webHits, 1)
		w.Header().Set("X-RateLimit-Reset", formatUnix(reset))
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"message":"limited"}`))
	}))
	t.Cleanup(srv.Close)

	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	newSvc := func() service.UpdateService {
		return service.NewUpdateService(
			network.NewClientFactoryForTest(srv.Client()),
			service.WithUpdateAPIBase(srv.URL),
			service.WithUpdateDataDir(dataDir),
			service.WithUpdateSettingsRepo(newSettingsRepoStub()),
			service.WithUpdateMode("managed"),
			service.WithUpdateArch(runtime.GOARCH),
			service.WithUpdateCurrentVersion("1.4.6"),
			service.WithUpdateCurrentBuild("old0001", "2026-12-01T00:00:00Z", "stable"),
			service.WithUpdateNow(func() time.Time { return now }),
		)
	}

	_, err := newSvc().Check(context.Background())
	require.Error(t, err)
	require.ErrorIs(t, err, service.ErrUpdateRateLimited)

	// 冷却期内：0 出网。
	_, err = newSvc().Check(context.Background())
	require.Error(t, err)
	require.ErrorIs(t, err, service.ErrUpdateRateLimited)
	require.Equal(t, int32(1), atomic.LoadInt32(&webHits))

	// 时间走到冷却截止之后：新实例应重新尝试。
	now = reset.Add(time.Second)
	_, err = newSvc().Check(context.Background())
	require.Error(t, err)
	require.ErrorIs(t, err, service.ErrUpdateRateLimited)
	require.Equal(t, int32(2), atomic.LoadInt32(&webHits), "冷却过期后必须重新出网")
}

func formatUnix(t time.Time) string {
	return fmt.Sprintf("%d", t.Unix())
}

// stubNonAPITransport 记录请求并按路径本地应答，避免 nonAPI 兜底链向真实地址出网。
type stubNonAPITransport struct {
	manifestHits int32
}

func (t *stubNonAPITransport) RoundTrip(req *http.Request) (*http.Response, error) {
	var resp *http.Response
	switch {
	case strings.HasSuffix(req.URL.Path, "/releases"):
		resp = stubNonAPIResponse(http.StatusNotFound, []byte(`{"message":"not found"}`))
	case strings.HasSuffix(req.URL.Path, "/releases/latest"):
		resp = stubNonAPIResponse(http.StatusFound, nil)
		resp.Header.Set("Location", "/"+nonAPIRepoPath+"/releases/tag/v1.4.7")
	case strings.Contains(req.URL.Path, "/releases/tag/"):
		resp = stubNonAPIResponse(http.StatusOK, []byte(""))
	case strings.Contains(req.URL.Path, "manifest.json"):
		atomic.AddInt32(&t.manifestHits, 1)
		resp = stubNonAPIResponse(http.StatusInternalServerError, []byte("manifest must not be fetched"))
	default:
		resp = stubNonAPIResponse(http.StatusNotFound, []byte(""))
	}
	resp.Request = req
	return resp, nil
}

func stubNonAPIResponse(status int, body []byte) *http.Response {
	return &http.Response{
		StatusCode: status,
		Body:       io.NopCloser(bytes.NewReader(body)),
		Header:     http.Header{},
	}
}

// TestUpdateService_NonAPI_ManifestURLRejectedByWhitelist：
// nonAPI 兜底拼出的 manifest URL 出网前必须先过下载白名单/scheme 校验：非法 host 与 http:// 地址
// 都被 ValidateDownloadURL 拦下，检查在请求 manifest 前失败，不出网到非法地址。
func TestUpdateService_NonAPI_ManifestURLRejectedByWhitelist(t *testing.T) {
	cases := []struct {
		name        string
		nonAPIBase  string
		errContains string
	}{
		{"illegal host", "https://evil.example.com", "host not allowed"},
		{"http scheme", "http://127.0.0.1:19999", "insecure download url"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dataDir := t.TempDir()
			tr := &stubNonAPITransport{}
			svc := service.NewUpdateService(
				network.NewClientFactoryForTest(&http.Client{Transport: tr}),
				service.WithUpdateAPIBase("https://api-stub.test"),
				service.WithUpdateNonAPIEnabled(true),
				service.WithUpdateNonAPIBase(tc.nonAPIBase),
				service.WithUpdateDataDir(dataDir),
				service.WithUpdateSettingsRepo(newSettingsRepoStub()),
				service.WithUpdateMode("managed"),
				service.WithUpdateArch(runtime.GOARCH),
				service.WithUpdateCurrentVersion("1.4.6"),
				service.WithUpdateCurrentBuild("old0001", "2026-12-01T00:00:00Z", "stable"),
			)

			_, err := svc.Check(context.Background())
			require.Error(t, err)
			require.ErrorIs(t, err, service.ErrUpdateCheckFailed)
			require.Contains(t, err.Error(), "manifest url")
			require.Contains(t, err.Error(), tc.errContains)
			require.Equal(t, int32(0), atomic.LoadInt32(&tr.manifestHits), "manifest URL 被白名单拦下后不得再出网拉 manifest")
		})
	}
}

// TestUpdateService_Check_NonAPIDev_SeesNewerStable：非 API 兜底的开发通道同时比较 atom 里的
// 最新 dev 预发布与 releases/latest 的最新稳定版，稳定版更高时选稳定版。
func TestUpdateService_Check_NonAPIDev_SeesNewerStable(t *testing.T) {
	dataDir := t.TempDir()
	stableVersion := "1.5.0"
	devVersion := "1.5.0-dev.20+abc1234"
	stableTag := "v" + stableVersion
	stableAsset := "krss-" + stableVersion + "-linux-" + runtime.GOARCH + ".tar.gz"
	stablePkg := buildUpdateTarball(t, fakeUpdateBinary(stableVersion, "stable150", "2027-01-01T10:00:00Z", "stable", db.SchemaVersion))
	stableManifest := staticManifest(t, staticManifestOpts{
		channel: "stable", version: stableVersion, commit: "stable150",
		builtAt: "2027-01-01T10:00:00Z", schema: db.SchemaVersion,
		assetName: stableAsset, pkg: stablePkg,
	})
	atom := `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>` + devVersion + `</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/v` + devVersion + `"/>
  </entry>
</feed>`

	var apiHits, atomHits, latestHits, stableManifestHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			atomic.AddInt32(&apiHits, 1)
			http.NotFound(w, r)
		case strings.HasSuffix(r.URL.Path, "/releases.atom"):
			atomic.AddInt32(&atomHits, 1)
			_, _ = w.Write([]byte(atom))
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/latest":
			atomic.AddInt32(&latestHits, 1)
			http.Redirect(w, r, "/"+nonAPIRepoPath+"/releases/tag/"+stableTag, http.StatusFound)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/tag/"+stableTag:
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+stableTag+"/manifest.json":
			atomic.AddInt32(&stableManifestHits, 1)
			_, _ = w.Write(stableManifest)
		case strings.HasSuffix(r.URL.Path, stableAsset):
			_, _ = w.Write(stablePkg)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	settings := newSettingsRepoStub()
	require.NoError(t, settings.Set(context.Background(), "update.channel", "dev"))
	svc := service.NewUpdateService(
		network.NewClientFactoryForTest(srv.Client()),
		service.WithUpdateAPIBase(srv.URL),
		service.WithUpdateNonAPIEnabled(true),
		service.WithUpdateNonAPIBase(srv.URL),
		service.WithUpdateDataDir(dataDir),
		service.WithUpdateSettingsRepo(settings),
		service.WithUpdateMode("managed"),
		service.WithUpdateArch(runtime.GOARCH),
		service.WithUpdateCurrentVersion(devVersion),
		service.WithUpdateCurrentBuild("abc1234", "2026-12-31T10:00:00Z", "dev"),
	)

	info, err := svc.Check(context.Background())
	require.NoError(t, err)
	require.Equal(t, "dev", info.Channel)
	require.True(t, info.HasUpdate)
	require.Equal(t, stableVersion, info.LatestVersion)
	require.Equal(t, stableVersion, info.TargetVersion)
	require.Equal(t, "stable150", info.LatestCommit)
	require.Equal(t, srv.URL+"/"+nonAPIRepoPath+"/releases/tag/"+stableTag, info.ReleaseURL)
	require.True(t, info.CanSelfUpdate)
	require.Empty(t, info.BlockedReason)
	require.Equal(t, int32(1), atomic.LoadInt32(&atomHits))
	require.Equal(t, int32(1), atomic.LoadInt32(&latestHits))
	require.Equal(t, int32(1), atomic.LoadInt32(&stableManifestHits))
	require.Greater(t, atomic.LoadInt32(&apiHits), int32(0))
}

// TestUpdateService_Check_NonAPIDev_FallsBackToStableWhenNewerDevIneligible：
// atom 里更高的 dev 预发布（1.5.1-dev.1）不满足 dev 更新条件时，回退到 releases/latest 的稳定版 1.5.0。
func TestUpdateService_Check_NonAPIDev_FallsBackToStableWhenNewerDevIneligible(t *testing.T) {
	dataDir := t.TempDir()
	currentVersion := "1.5.0-dev.20+abc1234"
	stableVersion := "1.5.0"
	devVersion := "1.5.1-dev.1+def5678"
	devTag := "v1.5.1-dev.1"
	stableTag := "v" + stableVersion
	stableAsset := "krss-" + stableVersion + "-linux-" + runtime.GOARCH + ".tar.gz"
	devAsset := "krss-" + devVersion + "-linux-" + runtime.GOARCH + ".tar.gz"
	stablePkg := buildUpdateTarball(t, fakeUpdateBinary(stableVersion, "stable150", "2027-01-01T10:05:00Z", "stable", db.SchemaVersion))
	devPkg := buildUpdateTarball(t, fakeUpdateBinary(devVersion, "def5678", "2027-01-01T09:00:00Z", "dev", db.SchemaVersion))
	stableManifest := staticManifest(t, staticManifestOpts{
		channel: "stable", version: stableVersion, commit: "stable150",
		builtAt: "2027-01-01T10:05:00Z", schema: db.SchemaVersion,
		assetName: stableAsset, pkg: stablePkg,
	})
	devManifest := staticManifest(t, staticManifestOpts{
		channel: "dev", version: devVersion, commit: "def5678",
		builtAt: "2027-01-01T09:00:00Z", schema: db.SchemaVersion,
		assetName: devAsset, pkg: devPkg,
	})
	atom := `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>` + devVersion + `</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/` + devTag + `"/>
  </entry>
</feed>`

	var apiHits, atomHits, latestHits, stableManifestHits, devManifestHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			atomic.AddInt32(&apiHits, 1)
			http.NotFound(w, r)
		case strings.HasSuffix(r.URL.Path, "/releases.atom"):
			atomic.AddInt32(&atomHits, 1)
			_, _ = w.Write([]byte(atom))
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/latest":
			atomic.AddInt32(&latestHits, 1)
			http.Redirect(w, r, "/"+nonAPIRepoPath+"/releases/tag/"+stableTag, http.StatusFound)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/tag/"+stableTag:
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+devTag+"/manifest.json":
			atomic.AddInt32(&devManifestHits, 1)
			_, _ = w.Write(devManifest)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+stableTag+"/manifest.json":
			atomic.AddInt32(&stableManifestHits, 1)
			_, _ = w.Write(stableManifest)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	settings := newSettingsRepoStub()
	require.NoError(t, settings.Set(context.Background(), "update.channel", "dev"))
	svc := service.NewUpdateService(
		network.NewClientFactoryForTest(srv.Client()),
		service.WithUpdateAPIBase(srv.URL),
		service.WithUpdateNonAPIEnabled(true),
		service.WithUpdateNonAPIBase(srv.URL),
		service.WithUpdateDataDir(dataDir),
		service.WithUpdateSettingsRepo(settings),
		service.WithUpdateMode("managed"),
		service.WithUpdateArch(runtime.GOARCH),
		service.WithUpdateCurrentVersion(currentVersion),
		service.WithUpdateCurrentBuild("abc1234", "2027-01-01T10:00:00Z", "dev"),
	)

	info, err := svc.Check(context.Background())
	require.NoError(t, err)
	require.Equal(t, "dev", info.Channel)
	require.True(t, info.HasUpdate)
	require.Equal(t, stableVersion, info.LatestVersion)
	require.Equal(t, stableVersion, info.TargetVersion)
	require.Equal(t, "stable150", info.LatestCommit)
	require.Equal(t, srv.URL+"/"+nonAPIRepoPath+"/releases/tag/"+stableTag, info.ReleaseURL)
	require.Equal(t, int32(1), atomic.LoadInt32(&atomHits))
	require.Equal(t, int32(1), atomic.LoadInt32(&devManifestHits))
	require.Equal(t, int32(1), atomic.LoadInt32(&stableManifestHits))
	require.GreaterOrEqual(t, atomic.LoadInt32(&latestHits), int32(1))
	require.Greater(t, atomic.LoadInt32(&apiHits), int32(0))
}

// TestUpdateService_Check_NonAPIDev_FallsBackToDevWhenStableManifestUnavailable：
// 非 API 开发通道首选稳定版但稳定版 manifest 不可用时，回退 atom 里的 dev 候选。
func TestUpdateService_Check_NonAPIDev_FallsBackToDevWhenStableManifestUnavailable(t *testing.T) {
	dataDir := t.TempDir()
	devVersion := "1.5.0-dev.30+def5678"
	stableVersion := "1.5.0"
	devTag := "v1.5.0-dev.30"
	stableTag := "v" + stableVersion
	devAsset := "krss-" + devVersion + "-linux-" + runtime.GOARCH + ".tar.gz"
	devPkg := buildUpdateTarball(t, fakeUpdateBinary(devVersion, "def5678", "2027-01-01T11:00:00Z", "dev", db.SchemaVersion))
	devManifest := staticManifest(t, staticManifestOpts{
		channel: "dev", version: devVersion, commit: "def5678",
		builtAt: "2027-01-01T11:00:00Z", schema: db.SchemaVersion,
		assetName: devAsset, pkg: devPkg,
	})
	atom := `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>` + devVersion + `</title>
    <link rel="alternate" href="/` + nonAPIRepoPath + `/releases/tag/` + devTag + `"/>
  </entry>
</feed>`

	var stableManifestHits, devManifestHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/releases"):
			http.NotFound(w, r)
		case strings.HasSuffix(r.URL.Path, "/releases.atom"):
			_, _ = w.Write([]byte(atom))
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/latest":
			http.Redirect(w, r, "/"+nonAPIRepoPath+"/releases/tag/"+stableTag, http.StatusFound)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/tag/"+stableTag:
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+stableTag+"/manifest.json":
			atomic.AddInt32(&stableManifestHits, 1)
			http.Error(w, "stable manifest unavailable", http.StatusInternalServerError)
		case r.URL.Path == "/"+nonAPIRepoPath+"/releases/download/"+devTag+"/manifest.json":
			atomic.AddInt32(&devManifestHits, 1)
			_, _ = w.Write(devManifest)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	settings := newSettingsRepoStub()
	require.NoError(t, settings.Set(context.Background(), "update.channel", "dev"))
	svc := service.NewUpdateService(
		network.NewClientFactoryForTest(srv.Client()),
		service.WithUpdateAPIBase(srv.URL),
		service.WithUpdateNonAPIEnabled(true),
		service.WithUpdateNonAPIBase(srv.URL),
		service.WithUpdateDataDir(dataDir),
		service.WithUpdateSettingsRepo(settings),
		service.WithUpdateMode("managed"),
		service.WithUpdateArch(runtime.GOARCH),
		service.WithUpdateCurrentVersion("1.5.0-dev.20+abc1234"),
		service.WithUpdateCurrentBuild("abc1234", "2027-01-01T10:00:00Z", "dev"),
	)

	info, err := svc.Check(context.Background())
	require.NoError(t, err)
	require.True(t, info.HasUpdate)
	require.Equal(t, devVersion, info.LatestVersion)
	require.Equal(t, "def5678", info.LatestCommit)
	require.Equal(t, srv.URL+"/"+nonAPIRepoPath+"/releases/tag/"+devTag, info.ReleaseURL)
	require.Equal(t, int32(1), atomic.LoadInt32(&stableManifestHits))
	require.Equal(t, int32(1), atomic.LoadInt32(&devManifestHits))
}
