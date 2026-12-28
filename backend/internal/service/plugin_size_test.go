package service

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPluginDirSize_ExcludesRuntimeArtifactsAndSymlinks(t *testing.T) {
	root := t.TempDir()
	pluginDir := filepath.Join(root, "demo")
	require.NoError(t, os.MkdirAll(filepath.Join(pluginDir, ".home"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(pluginDir, "tmp"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(pluginDir, "assets"), 0o755))

	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "plugin"), []byte("1234"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "assets", "icon.txt"), []byte("12345"), 0o644))
	// 运行时缓存 / 日志 / socket 不计入静态占用。
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, ".home", "cache"), []byte(strings.Repeat("h", 100)), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "tmp", "scratch"), []byte(strings.Repeat("t", 200)), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "plugin.log"), []byte(strings.Repeat("l", 50)), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "plugin.sock"), []byte(strings.Repeat("s", 10)), 0o644))
	// 符号链接不跟随，避免把插件目录外的文件算进来。
	outside := filepath.Join(root, "outside.txt")
	require.NoError(t, os.WriteFile(outside, []byte(strings.Repeat("o", 1000)), 0o644))
	require.NoError(t, os.Symlink(outside, filepath.Join(pluginDir, "link.txt")))

	require.Equal(t, int64(9), pluginDirSize(pluginDir))
}

func TestPluginServiceSizeBytes(t *testing.T) {
	root := t.TempDir()
	pluginDir := filepath.Join(root, "demo")
	require.NoError(t, os.MkdirAll(pluginDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(pluginDir, "plugin.json"), []byte("123456"), 0o644))

	svc := &pluginService{host: &PluginHost{dir: root}}
	require.Equal(t, int64(6), svc.PluginSizeBytes("demo"))
	require.Zero(t, svc.PluginSizeBytes(""))
	require.Zero(t, svc.PluginSizeBytes(".."))
	require.Zero(t, svc.PluginSizeBytes("../demo"))
	require.Zero(t, svc.PluginSizeBytes("missing"))

	var nilSvc *pluginService
	require.Zero(t, nilSvc.PluginSizeBytes("demo"))
}
