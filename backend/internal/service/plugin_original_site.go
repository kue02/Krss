package service

import (
	"context"
	"net/url"
	"strings"

	"krss/backend/pkg/logger"
)

// OriginalSiteMatcher 原文站点接管发现的可选能力（handler 类型断言取，不往 PluginService 接口加方法）。
type OriginalSiteMatcher interface {
	OriginalSiteMatch(ctx context.Context, rawURL string) (string, bool)
}

// OriginalSiteMatch 判断这条原文 URL 是否由某个已启用插件的 OriginalSiteRenderer 接管。
//
// 口径与 FetchOriginalSite 的命中判定一致：按注册表 OriginalSiteRenderers() 的稳定顺序
// 依次询问，首个 MatchOriginalSite 命中的插件即接管。宿主零域名硬编码：接哪些站点完全由
// 插件声明决定，宿主不枚举微信 / B 站等具体站点。
//
// 兜底口径：空 / 非法 URL、无插件命中、注册表未接 ⇒ 一律返回未命中（不报错、不 500）；
// 插件 Match 调用本身不返回 error，单个插件 panic / 异常不影响其它插件询问。
func (s *pluginService) OriginalSiteMatch(ctx context.Context, rawURL string) (string, bool) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return "", false
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Host == "" ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", false
	}
	if s.registry == nil {
		return "", false
	}
	// 启停位可能随设置页变更：读前对齐一次注册表（与 Contributions / LoginActions 同口径）。
	s.ensureGrantsReady(ctx)

	for _, named := range s.registry.OriginalSiteRenderers() {
		matched := false
		func() {
			defer func() {
				if r := recover(); r != nil {
					logger.Warn("original site matcher panicked",
						"module", "service", "action", "match", "resource", "plugin",
						"result", "failed", "plugin", named.PluginID, "panic", r)
				}
			}()
			matched = named.Renderer.MatchOriginalSite(ctx, parsed)
		}()
		if matched {
			return named.PluginID, true
		}
	}
	return "", false
}
