package plugin

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidFavoriteErrorCode(t *testing.T) {
	for _, code := range FavoriteErrorCodes {
		require.True(t, ValidFavoriteErrorCode(code), "收藏错误码 %q 应合法", code)
	}
	require.False(t, ValidFavoriteErrorCode(""))
	// 动作四码不属于收藏错误码名单，不能冒充收藏合法码。
	require.False(t, ValidFavoriteErrorCode("auth_expired"))
	require.False(t, ValidFavoriteErrorCode("upstream_error"))
	require.False(t, ValidFavoriteErrorCode("evil-code"))
}
