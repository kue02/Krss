package plugin

import (
	"context"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/model"
)

// TestRemotePlugin_NoCapabilityIsZeroValued 适配器未自报能力时直接返回零值，不发 RPC（client 为 nil 也不 panic）。
func TestRemotePlugin_NoCapabilityIsZeroValued(t *testing.T) {
	p := &remotePlugin{}
	require.False(t, p.MatchReadability(&url.URL{Host: "mp.weixin.qq.com"}))
	require.False(t, p.MatchOriginalSite(&url.URL{Host: "mp.weixin.qq.com"}))
	icon, err := p.FeedIcon(context.Background(), model.Feed{})
	require.NoError(t, err)
	require.Equal(t, "", icon)
	html, err := p.ExtractReadable(context.Background(), nil, []byte("x"))
	require.NoError(t, err)
	require.Equal(t, "", html)
	rendered, err := p.RenderOriginalSite(context.Background(), nil, []byte("x"))
	require.NoError(t, err)
	require.Equal(t, "", rendered)
}

var _ = context.Background
