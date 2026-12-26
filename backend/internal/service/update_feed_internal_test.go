package service

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/selfupdate"
)

// internalFeedManifest 构造一个过校验的 feed manifest（internal 测试专用，不暴露到 service_test 包）。
func internalFeedManifest(channel, version string) *selfupdate.Manifest {
	return &selfupdate.Manifest{
		Channel:       channel,
		Version:       version,
		Commit:        "abc1234",
		BuiltAt:       "2026-12-25T10:00:00Z",
		SchemaVersion: 1,
		Assets: []selfupdate.ManifestAsset{{
			Arch:   "amd64",
			Name:   "krss-" + version + "-linux-amd64.tar.gz",
			Size:   10,
			SHA256: strings.Repeat("a", 64),
		}},
	}
}

func TestCandidateFromFeedRelease_Valid(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	rel := &feedRelease{
		Tag: "v1.4.7", Version: "1.4.7", Prerelease: false, Draft: false,
		Manifest: internalFeedManifest("stable", "1.4.7"),
		Assets: []feedAsset{{
			Name: "krss-1.4.7-linux-amd64.tar.gz",
			URL:  "http://127.0.0.1:18080/stable/krss-1.4.7-linux-amd64.tar.gz",
			Arch: "amd64",
		}},
	}
	cand, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.NoError(t, err)
	require.NotNil(t, cand)
	require.NotNil(t, cand.manifest)
	require.Equal(t, "1.4.7", cand.manifest.Version)
	require.Equal(t, "http://127.0.0.1:18080/stable/krss-1.4.7-linux-amd64.tar.gz", cand.assetURLs["amd64"])
}

func TestCandidateFromFeedRelease_CorruptManifest(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	m := internalFeedManifest("stable", "1.4.7")
	m.Assets[0].SHA256 = "too-short"
	rel := &feedRelease{Tag: "v1.4.7", Manifest: m}
	_, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.Error(t, err)
	require.ErrorIs(t, err, ErrUpdateCheckFailed)
	require.Contains(t, err.Error(), "manifest")
}

func TestCandidateFromFeedRelease_ChannelMismatch(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	rel := &feedRelease{Tag: "v1.4.7", Manifest: internalFeedManifest("dev", "1.4.7")}
	_, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.Error(t, err)
	require.ErrorIs(t, err, ErrUpdateCheckFailed)
	require.Contains(t, err.Error(), "channel")
}

func TestCandidateFromFeedRelease_PrereleaseInStable(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	rel := &feedRelease{
		Tag: "v1.4.9", Version: "1.4.9", Prerelease: true,
		Manifest: internalFeedManifest("stable", "1.4.9"),
	}
	_, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.Error(t, err)
	require.ErrorIs(t, err, ErrUpdateCheckFailed)
	require.Contains(t, err.Error(), "prerelease")
}

func TestCandidateFromFeedRelease_AssetURLDisallowedHost(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	rel := &feedRelease{
		Tag: "v1.4.7", Manifest: internalFeedManifest("stable", "1.4.7"),
		Assets: []feedAsset{{
			Name: "krss-1.4.7-linux-amd64.tar.gz",
			URL:  "https://evil.example.com/krss.tar.gz",
			Arch: "amd64",
		}},
	}
	_, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.Error(t, err)
	require.ErrorIs(t, err, ErrUpdateCheckFailed)
	require.Contains(t, err.Error(), "asset url")
}

func TestCandidateFromFeedRelease_RelativeAssetURLPasses(t *testing.T) {
	s := &updateService{allowedHosts: []string{"127.0.0.1"}, allowHTTP: true}
	rel := &feedRelease{
		Tag: "v1.4.7", Version: "1.4.7", Manifest: internalFeedManifest("stable", "1.4.7"),
		Assets: []feedAsset{{
			Name: "krss-1.4.7-linux-amd64.tar.gz",
			URL:  "/stable/krss-1.4.7-linux-amd64.tar.gz",
			Arch: "amd64",
		}},
	}
	cand, err := s.candidateFromFeedRelease(rel, updateChannelStable)
	require.NoError(t, err)
	require.NotNil(t, cand)
}
