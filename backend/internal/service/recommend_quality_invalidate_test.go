package service

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRecommendService_InvalidateOrderCache(t *testing.T) {
	svc := NewRecommendService(nil, nil, nil).(*recommendService)
	svc.orderCache = map[string]recommendOrderCacheEntry{
		"profile|recommend|unread": {ids: []int64{1, 2, 3}},
	}
	var invalidator QualityRecommendInvalidator = svc
	invalidator.InvalidateOrderCache()
	require.Nil(t, svc.orderCache, "纠错后应清空会话排序快照，让下一次推荐立即重排")
	// 幂等：缓存已空时再次调用不报错。
	invalidator.InvalidateOrderCache()
	require.Nil(t, svc.orderCache)
}
