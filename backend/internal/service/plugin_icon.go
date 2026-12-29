package service

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// 插件图标：作者把图标文件放进插件包，manifest 的 icon 写包内相对路径（如 "icon.svg"）。
// 宿主不再维护「内置图标名白名单」；图标文件不存在 / 路径非法 / 没声明 icon 时，
// 一律按空图标处理，由前端统一渲染默认图标。

const pluginIconMaxBytes int64 = 2 << 20 // 单张插件图标上限 2 MB

var errPluginIconNotFound = errors.New("plugin icon not found")

var pluginIconContentTypes = map[string]string{
	".svg":  "image/svg+xml",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
	".ico":  "image/x-icon",
	".avif": "image/avif",
}

// pluginIconURL 插件图标对外地址（公开只读，<img> 可直接加载；实现见 PluginHandler.GetPluginIcon）。
func pluginIconURL(pluginID string) string {
	return "/api/plugin-icons/" + pluginID
}

// pluginIconAssetPath 把 manifest.icon 解析成插件目录内的图标文件路径。
// 只接受插件包内相对路径；越界 / 符号链接 / 非图片扩展名 / 文件不存在或超大一律视为没提供图标。
func pluginIconAssetPath(pluginDir, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.Contains(raw, "://") {
		return "", errPluginIconNotFound
	}
	clean := filepath.Clean(filepath.FromSlash(strings.ReplaceAll(raw, "\\", "/")))
	if clean == "." || clean == ".." || filepath.IsAbs(clean) || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", errPluginIconNotFound
	}
	if _, ok := pluginIconContentTypes[strings.ToLower(filepath.Ext(clean))]; !ok {
		return "", errPluginIconNotFound
	}
	full := filepath.Join(pluginDir, clean)
	rel, err := filepath.Rel(pluginDir, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errPluginIconNotFound
	}
	info, err := os.Lstat(full)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > pluginIconMaxBytes {
		return "", errPluginIconNotFound
	}
	return full, nil
}

// IconFile 取外部插件包内图标文件路径；没声明、文件缺失或非法时返回 errPluginIconNotFound。
func (h *PluginHost) IconFile(id string) (string, error) {
	id = strings.TrimSpace(id)
	if h == nil || id == "" || !pluginPackageIDPattern.MatchString(id) {
		return "", errPluginIconNotFound
	}
	h.mu.Lock()
	raw, err := os.ReadFile(filepath.Join(h.dir, id, pluginManifestFile))
	h.mu.Unlock()
	if err != nil {
		return "", errPluginIconNotFound
	}
	var manifest pluginManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return "", errPluginIconNotFound
	}
	return pluginIconAssetPath(filepath.Join(h.dir, id), manifest.Icon)
}

// PluginIconFile 插件服务侧取图标文件的入口（handler 走可选接口，不扩 PluginService 总接口）。
func (s *pluginService) PluginIconFile(id string) (string, error) {
	if s == nil || s.host == nil {
		return "", errPluginIconNotFound
	}
	return s.host.IconFile(id)
}
