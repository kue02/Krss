package service

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// PluginSizeBytes 已安装外部插件的静态占用（字节）。
//
// 统计 plugins/<id>/ 下的普通文件，排除运行时产物（.home/、tmp/、plugin.log、plugin.sock），
// 不跟随符号链接；内置插件没有独立目录，调用方按 builtin 自行展示「随宿主」。
func (s *pluginService) PluginSizeBytes(id string) int64 {
	if s == nil || s.host == nil {
		return 0
	}
	id = strings.TrimSpace(id)
	if id == "" || id == "." || id == ".." || strings.ContainsAny(id, "/\\") {
		return 0
	}
	return pluginDirSize(filepath.Join(s.host.Dir(), id))
}

// pluginDirSize 计算插件目录的静态文件总字节数；目录不存在或不是目录返回 0。
func pluginDirSize(root string) int64 {
	info, err := os.Lstat(root)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return 0
	}
	var total int64
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if path == root {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			// 插件进程 HOME / 临时目录是运行时缓存，不算插件本体大小。
			if name == ".home" || name == "tmp" {
				return fs.SkipDir
			}
			return nil
		}
		if name == pluginLogFile || name == pluginSocketFile || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if fi, err := d.Info(); err == nil && fi.Mode().IsRegular() {
			total += fi.Size()
		}
		return nil
	})
	return total
}
