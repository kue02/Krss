package urlutil

import (
	"html"
	"net/url"
	"path"
	"regexp"
	"strings"
)

// entryImagePattern 匹配正文 HTML 里 <img> 标签的 src / data-src / data-lazy-src 属性。
// 按 HTML 出现顺序取第一个命中的属性；懒加载属性只作为 src 缺失时的候选。
var entryImagePattern = regexp.MustCompile(`(?is)<img\b[^>]*?\b(?:src|data-src|data-lazy-src)\s*=\s*["']([^"']+)["']`)

// nonImageMediaExts 是明确不属于图片的媒体扩展名（视频/音频/播放列表等），命中即跳过，
// 避免把正文里的视频封面 <img>… 对应的媒体地址误收进缩略图（路径无扩展名的 CDN 地址不在此列）。
var nonImageMediaExts = map[string]struct{}{
	".mp4": {}, ".m4v": {}, ".m4s": {}, ".webm": {}, ".mov": {}, ".mkv": {}, ".ogv": {}, ".avi": {}, ".ts": {}, ".m3u8": {}, ".mpd": {},
	".mp3": {}, ".m4a": {}, ".aac": {}, ".ogg": {}, ".oga": {}, ".opus": {}, ".wav": {}, ".flac": {}, ".weba": {}, ".mka": {},
}

// StripFragment removes URL fragments while keeping scheme/host/path/query.
func StripFragment(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}

	parsed, err := url.Parse(trimmed)
	if err == nil {
		parsed.Fragment = ""
		return parsed.String()
	}

	if idx := strings.Index(trimmed, "#"); idx >= 0 {
		return trimmed[:idx]
	}
	return trimmed
}

// ExtractFirstImageHTML 从正文 HTML 里提取第一张有效图片地址，规范化后返回；取不到返回空串。
// baseURL 是条目链接，用于解析相对路径（可为空）。按 HTML 出现顺序逐个尝试；src 为空/非法时
// 继续兜底到同标签或后续标签的 data-src / data-lazy-src。
func ExtractFirstImageHTML(raw, baseURL string) string {
	matches := entryImagePattern.FindAllStringSubmatch(raw, -1)
	for _, match := range matches {
		if len(match) < 2 {
			continue
		}
		if img := NormalizeImageURL(match[1], baseURL); img != "" {
			return img
		}
	}
	return ""
}

// NormalizeImageURL 规范化图片地址：HTML 实体解码、协议相对 //→https:、http://→https://、
// 相对路径按 baseURL 解析；非法地址（空、data:/javascript: 等、非图片媒体扩展名）返回空串。
func NormalizeImageURL(raw, baseURL string) string {
	raw = strings.TrimSpace(html.UnescapeString(strings.TrimSpace(raw)))
	if raw == "" {
		return ""
	}
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "javascript:") || strings.HasPrefix(lower, "mailto:") {
		return ""
	}

	switch {
	case strings.HasPrefix(raw, "//"):
		raw = "https:" + raw
	case strings.HasPrefix(raw, "http://"):
		raw = "https://" + strings.TrimPrefix(raw, "http://")
	case strings.HasPrefix(raw, "https://"):
		// 已是 https，保持原样
	case strings.HasPrefix(raw, "/"):
		if baseURL == "" {
			return ""
		}
		base, err := url.Parse(baseURL)
		if err != nil || base.Scheme == "" || base.Host == "" {
			return ""
		}
		rel, err := base.Parse(raw)
		if err != nil {
			return ""
		}
		raw = rel.String()
	default:
		// 其它 scheme（ftp:、自定义协议等）一律不收
		if !strings.HasPrefix(lower, "https://") {
			return ""
		}
	}

	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return ""
	}
	if _, ok := nonImageMediaExts[path.Ext(strings.ToLower(parsed.Path))]; ok {
		return ""
	}
	return raw
}
