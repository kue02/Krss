package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// 插件图标：manifest.icon 支持两种来源——
//  1. 包内相对路径文件（如 "icon.svg"），宿主从插件目录读盘公开服务；
//  2. 外部 https 网址，宿主代理拉取并按 URL 内存缓存（不 302 把用户 IP 暴露给第三方）。
//
// 解析成的对外契约不变：Meta.Icon / API 响应继续给宿主图标地址 `/api/plugin-icons/<id>`。
// 图标文件不存在 / 路径非法 / 网址非法 / 没声明 icon 时，一律按空图标处理，由前端统一渲染默认图标。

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

// 外部图标 URL 的 host 字符白名单：域名段或字面 IP。
var pluginIconHostPattern = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$`)

// IconAsset 宿主对外提供的图标字节与 Content-Type（包内文件与外部网址共用同一返回形状）。
type IconAsset struct {
	Data        []byte
	ContentType string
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

// pluginIconExternalURL 判定 manifest.icon 是否为合法外部 https 图标网址；
// 合法时返回归一化后的 URL，否则返回 ok=false。
// 仅 https；拒绝 http/data/file/javascript 等其它 scheme；拒绝 userinfo、空白、超长与非法 host。
// 私网 / 回环 / 链路本地地址不在此处判定，由拉取阶段的 SSRF 守卫逐跳复核（见 plugin_icon_remote.go）。
func pluginIconExternalURL(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 || strings.ContainsAny(raw, " \t\r\n") {
		return "", false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	if u.Scheme != "https" {
		return "", false
	}
	if u.User != nil {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host == "" || !pluginIconHostPattern.MatchString(host) {
		return "", false
	}
	return u.String(), true
}

// IconSource 取插件图标的来源：包内文件路径（localPath）或外部 https 地址（externalURL）；
// 都非法 / 插件不存在时返回 errPluginIconNotFound。二者恰有一个非空。
func (h *PluginHost) IconSource(id string) (localPath, externalURL string, err error) {
	id = strings.TrimSpace(id)
	if h == nil || id == "" || !pluginPackageIDPattern.MatchString(id) {
		return "", "", errPluginIconNotFound
	}
	h.mu.Lock()
	raw, readErr := os.ReadFile(filepath.Join(h.dir, id, pluginManifestFile))
	h.mu.Unlock()
	if readErr != nil {
		return "", "", errPluginIconNotFound
	}
	var manifest pluginManifest
	if json.Unmarshal(raw, &manifest) != nil {
		return "", "", errPluginIconNotFound
	}
	rawIcon := strings.TrimSpace(manifest.Icon)
	if ext, ok := pluginIconExternalURL(rawIcon); ok {
		return "", ext, nil
	}
	path, perr := pluginIconAssetPath(filepath.Join(h.dir, id), rawIcon)
	return path, "", perr
}

// IconFile 取外部插件包内图标文件路径；外部网址图标 / 没声明 / 非法时返回 errPluginIconNotFound。
// 保留给旧调用方（上传安装链路）取包内文件路径；对外图标字节统一走 PluginIconAsset。
func (h *PluginHost) IconFile(id string) (string, error) {
	localPath, _, err := h.IconSource(id)
	return localPath, err
}

// PluginIconFile 插件服务侧取包内图标文件路径的入口（handler 走可选接口，不扩 PluginService 总接口）。
func (s *pluginService) PluginIconFile(id string) (string, error) {
	if s == nil || s.host == nil {
		return "", errPluginIconNotFound
	}
	return s.host.IconFile(id)
}

// PluginIconAsset 取插件图标字节：包内文件直接读盘；外部 https 图标走宿主代理缓存。
// 没声明 / 非法 / 拉取失败返回 errPluginIconNotFound，handler 回 404，前端回落默认图标。
func (s *pluginService) PluginIconAsset(ctx context.Context, id string) (IconAsset, error) {
	if s == nil || s.host == nil {
		return IconAsset{}, errPluginIconNotFound
	}
	localPath, external, err := s.host.IconSource(id)
	if err != nil {
		return IconAsset{}, err
	}
	if external != "" {
		return s.FetchRemotePluginIcon(ctx, external)
	}
	info, statErr := os.Lstat(localPath)
	if statErr != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() ||
		info.Size() <= 0 || info.Size() > pluginIconMaxBytes {
		return IconAsset{}, errPluginIconNotFound
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return IconAsset{}, errPluginIconNotFound
	}
	contentType, ok := pluginIconContentTypes[strings.ToLower(filepath.Ext(localPath))]
	if !ok {
		return IconAsset{}, errPluginIconNotFound
	}
	return IconAsset{Data: data, ContentType: contentType}, nil
}
