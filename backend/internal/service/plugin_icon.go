package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/kue02/krss/sdk/plugin"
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

// pluginBadgeIconURL 通用订阅图标角标（manifest.badges[].icon）对外地址。
func pluginBadgeIconURL(pluginID, badgeID string) string {
	return "/api/plugin-icons/" + pluginID + "/badges/" + badgeID
}

const (
	maxPluginBadges                = 32
	maxPluginBadgeLabelRunes       = 64
	maxPluginBadgeDescriptionRunes = 280
	maxPluginBadgeRevisionRunes    = 128
)

// validatePluginBadges 校验 manifest.badges：id 必须合法且在插件内唯一；
// label（短标题，≤64 字）与 description（悬浮提示里的解释文字，≤280 字）都必须由插件作者提供，缺一/超限拒绝安装或加载。
func validatePluginBadges(badges []plugin.FeedBadgeSpec) error {
	if len(badges) > maxPluginBadges {
		return fmt.Errorf("badges 数量 %d 超过上限 %d", len(badges), maxPluginBadges)
	}
	seen := make(map[string]struct{}, len(badges))
	for i := range badges {
		id := strings.TrimSpace(badges[i].ID)
		if !plugin.IsFeedBadgeID(id) {
			return fmt.Errorf("badges[%d].id=%q 不合法（只允许字母数字 . _ -，且以字母数字开头）", i, badges[i].ID)
		}
		if _, dup := seen[id]; dup {
			return fmt.Errorf("badges id=%q 重复", id)
		}
		label := strings.TrimSpace(badges[i].Label)
		if label == "" {
			return fmt.Errorf("badges[%d] (id=%q) 缺少 label：插件徽标必须提供标题文字", i, id)
		}
		if utf8.RuneCountInString(label) > maxPluginBadgeLabelRunes {
			return fmt.Errorf("badges[%d] (id=%q) label 超过 %d 字", i, id, maxPluginBadgeLabelRunes)
		}
		description := strings.TrimSpace(badges[i].Description)
		if description == "" {
			return fmt.Errorf("badges[%d] (id=%q) 缺少 description：插件徽标必须提供一段解释文字", i, id)
		}
		if utf8.RuneCountInString(description) > maxPluginBadgeDescriptionRunes {
			return fmt.Errorf("badges[%d] (id=%q) description 超过 %d 字", i, id, maxPluginBadgeDescriptionRunes)
		}
		lifecycle := strings.TrimSpace(badges[i].Lifecycle)
		if lifecycle != "" && lifecycle != plugin.FeedBadgeLifecyclePersistent && lifecycle != plugin.FeedBadgeLifecycleOneshot {
			return fmt.Errorf("badges[%d] (id=%q) lifecycle=%q 不合法（只允许 persistent / oneshot）", i, id, badges[i].Lifecycle)
		}
		seen[id] = struct{}{}
	}
	return nil
}

// normalizePluginBadges 校验并规范化 manifest.badges：label/description 必填（去掉首尾空白）、
// icon 解析成宿主公开图标地址。图标文件缺失 / 路径非法时保留空 icon（前端回落插件自身图标），不视为 manifest 错误。
func normalizePluginBadges(pluginID, pluginDir string, badges []plugin.FeedBadgeSpec) ([]plugin.FeedBadgeSpec, error) {
	if len(badges) == 0 {
		return nil, nil
	}
	if err := validatePluginBadges(badges); err != nil {
		return nil, err
	}
	out := make([]plugin.FeedBadgeSpec, 0, len(badges))
	for _, badge := range badges {
		id := strings.TrimSpace(badge.ID)
		lifecycle := strings.TrimSpace(badge.Lifecycle)
		if lifecycle == "" {
			lifecycle = plugin.FeedBadgeLifecyclePersistent
		}
		item := plugin.FeedBadgeSpec{
			ID:          id,
			Label:       strings.TrimSpace(badge.Label),
			Description: strings.TrimSpace(badge.Description),
			Lifecycle:   lifecycle,
		}
		rawIcon := strings.TrimSpace(badge.Icon)
		if _, err := pluginIconAssetPath(pluginDir, rawIcon); err == nil {
			item.Icon = pluginBadgeIconURL(pluginID, id)
		}
		out = append(out, item)
	}
	return out, nil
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

// BadgeIconFile 取外部插件包内某枚通用角标声明的图标文件路径；没声明、文件缺失或非法时返回 errPluginIconNotFound。
func (h *PluginHost) BadgeIconFile(id, badgeID string) (string, error) {
	id = strings.TrimSpace(id)
	badgeID = strings.TrimSpace(badgeID)
	if h == nil || id == "" || badgeID == "" || !pluginPackageIDPattern.MatchString(id) || !plugin.IsFeedBadgeID(badgeID) {
		return "", errPluginIconNotFound
	}
	dir := filepath.Join(h.dir, id)
	h.mu.Lock()
	raw, err := os.ReadFile(filepath.Join(dir, pluginManifestFile))
	h.mu.Unlock()
	if err != nil {
		return "", errPluginIconNotFound
	}
	var manifest pluginManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return "", errPluginIconNotFound
	}
	for _, badge := range manifest.Badges {
		if strings.TrimSpace(badge.ID) != badgeID {
			continue
		}
		return pluginIconAssetPath(dir, badge.Icon)
	}
	return "", errPluginIconNotFound
}

// PluginBadgeIconFile 插件服务侧取某枚角标图标文件的入口（handler 走可选接口）。
func (s *pluginService) PluginBadgeIconFile(id, badgeID string) (string, error) {
	if s == nil || s.host == nil {
		return "", errPluginIconNotFound
	}
	return s.host.BadgeIconFile(id, badgeID)
}
