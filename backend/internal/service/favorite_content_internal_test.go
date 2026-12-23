package service

import (
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestZhihuContentAPIPath(t *testing.T) {
	require.Equal(t, "/api/v4/answers/123", zhihuContentAPIPath("https://www.zhihu.com/question/456/answer/123"))
	require.Equal(t, "/api/v4/articles/789", zhihuContentAPIPath("https://zhuanlan.zhihu.com/p/789"))
	require.Equal(t, "/api/v4/pins/321", zhihuContentAPIPath("https://www.zhihu.com/pin/321"))
	require.Equal(t, "/api/v4/answers/555", zhihuContentAPIPath("https://api.zhihu.com/answers/555"))
	require.Equal(t, "", zhihuContentAPIPath("https://example.com/question/1/answer/2"))
}

func TestExtractAudioURLFromHTML(t *testing.T) {
	base, err := url.Parse("https://example.com/song/123")
	require.NoError(t, err)
	require.Equal(t, "https://cdn.example.com/a.mp3", extractAudioURLFromHTML(strings.NewReader(`<html><head><meta content="https://cdn.example.com/a.mp3" property="og:audio"></head></html>`), base))
	require.Equal(t, "https://example.com/audio/b.m4a", extractAudioURLFromHTML(strings.NewReader(`<html><body><audio src="/audio/b.m4a"></audio></body></html>`), base))
	require.Equal(t, "", extractAudioURLFromHTML(strings.NewReader(`<html><head><title>no audio</title></head></html>`), base))
}
