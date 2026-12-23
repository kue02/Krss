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

func TestLooksLikeStructuredJSONContent(t *testing.T) {
	require.True(t, looksLikeStructuredJSONContent(`<div id="readability-page-1">{"allow_segment_interaction":1,"answer_type":"normal","author":{"name":"洛惹"}}</div>`))
	require.True(t, looksLikeStructuredJSONContent(`<div>[{"id":1,"title":"x"}]</div>`))
	require.False(t, looksLikeStructuredJSONContent(`<div id="readability-page-1"><article><h2>本地测试文章</h2><p>这是正常正文，不是 JSON。</p></article></div>`))
	require.False(t, looksLikeStructuredJSONContent(`<p>用代码示例说明：<code>{"a":1}</code> 只是正文里的片段。</p>`))
}

func TestExtractAudioURLFromHTML(t *testing.T) {
	base, err := url.Parse("https://example.com/song/123")
	require.NoError(t, err)
	require.Equal(t, "https://cdn.example.com/a.mp3", extractAudioURLFromHTML(strings.NewReader(`<html><head><meta content="https://cdn.example.com/a.mp3" property="og:audio"></head></html>`), base))
	require.Equal(t, "https://example.com/audio/b.m4a", extractAudioURLFromHTML(strings.NewReader(`<html><body><audio src="/audio/b.m4a"></audio></body></html>`), base))
	require.Equal(t, "", extractAudioURLFromHTML(strings.NewReader(`<html><head><title>no audio</title></head></html>`), base))
}
