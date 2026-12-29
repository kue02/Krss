package service

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
)

func TestNormalizePluginBadges(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "badge.svg"), []byte("<svg/>"), 0o600))

	badges, err := normalizePluginBadges("gh", dir, []plugin.FeedBadgeSpec{
		{ID: " repo ", Label: "  ", Icon: "badge.svg"},
		{ID: "icon-missing", Label: "图标", Icon: "nope.svg"},
	})
	require.NoError(t, err)
	require.Len(t, badges, 2)
	require.Equal(t, "repo", badges[0].ID)
	require.Equal(t, "repo", badges[0].Label)
	require.Equal(t, "/api/plugin-icons/gh/badges/repo", badges[0].Icon)
	require.Equal(t, "icon-missing", badges[1].ID)
	require.Empty(t, badges[1].Icon, "图标文件缺失时回落插件自身图标")

	// 非法 id / 重复 id 直接拒绝
	_, err = normalizePluginBadges("gh", dir, []plugin.FeedBadgeSpec{{ID: "bad id"}})
	require.Error(t, err)
	_, err = normalizePluginBadges("gh", dir, []plugin.FeedBadgeSpec{{ID: "repo"}, {ID: "repo"}})
	require.Error(t, err)
	require.Nil(t, func() []plugin.FeedBadgeSpec {
		out, err := normalizePluginBadges("gh", dir, nil)
		require.NoError(t, err)
		return out
	}())
}
