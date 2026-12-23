package service

import (
	"context"
	"errors"
	"strings"

	"krss/backend/internal/repository"
)

// ErrUnsupportedCredentialSite 站点不在内核支持的凭证站点列表里。
var ErrUnsupportedCredentialSite = errors.New("不支持的站点")

// 内核认识的站点凭证（收藏视图的三个来源）。
var supportedCredentialSites = []string{
	"bilibili",
	"zhihu",
	"x",
}

// 统一存储键：site.<site>.cookie。
func siteCredentialKey(site string) string {
	return "site." + site + ".cookie"
}

// 老的评论插件 Cookie 键：B站/知乎之前把登录态存在插件自己的设置里。
// 系统级凭证是一对多（多个功能共用），插件设置可能是一对一（插件可能用另一个账号）。
// 插件保存非空 Cookie 会同步到系统级；插件清空只清它自己，绝不删除系统级凭证。
var legacySiteCookieKeys = map[string]string{
	"bilibili": "plugin.bilicomments.bili_cookie",
	"zhihu":    "plugin.zhihucomments.zhihu_cookie",
}

// 站点 <-> 评论插件设置键：插件扫码登录写在它自己的设置里（外部插件存在插件进程的
// settings.json，不在 Krss 的 settings 表），所以凭证管理器要能直接读/写插件设置，
// 真正做到「插件里登录一次，收藏同步/播放器也能用；收藏里登录一次，插件也能用」。
type sitePluginBinding struct {
	PluginID string
	Key      string
}

var sitePluginBindings = map[string]sitePluginBinding{
	"bilibili": {PluginID: "bilicomments", Key: "bili_cookie"},
	"zhihu":    {PluginID: "zhihucomments", Key: "zhihu_cookie"},
}

func siteForPluginSetting(pluginID, key string) string {
	for site, b := range sitePluginBindings {
		if b.PluginID == pluginID && b.Key == key {
			return site
		}
	}
	return ""
}

// pluginSettingsHost 外部插件进程的设置读写（PluginHost 满足）。
type pluginSettingsHost interface {
	GetSettings(ctx context.Context, id string) (map[string]string, error)
}

// pluginSettingsWriter 插件设置的统一写入入口（PluginService 满足，外部/内置都走它）。
type pluginSettingsWriter interface {
	PutSettings(ctx context.Context, id string, values map[string]string) (PluginSettingsResult, error)
}

// SiteCredentialOption 站点凭证服务的可选项。
type SiteCredentialOption func(*siteCredentialService)

// WithSiteCredentialPluginHost 让凭证管理器能读到外部插件进程里的 Cookie。
func WithSiteCredentialPluginHost(host pluginSettingsHost) SiteCredentialOption {
	return func(s *siteCredentialService) { s.pluginHost = host }
}

// WithSiteCredentialPluginWriter 让凭证管理器保存/退出时同步写回插件设置。
func WithSiteCredentialPluginWriter(writer pluginSettingsWriter) SiteCredentialOption {
	return func(s *siteCredentialService) { s.pluginWriter = writer }
}

type SiteCredential struct {
	Site       string `json:"site"`
	Cookie     string `json:"cookie"`
	Configured bool   `json:"configured"`
}

// SiteCredentialService 跨功能共享的站点凭证（目前只有 Cookie 一种）。
//
// B站：收藏夹同步 / 评论插件 / 播放器直链；知乎：收藏夹同步 / 评论插件；X：书签同步。
// 系统级凭证是「一对多」的共享默认值：任意入口保存的非空 Cookie 都可写入；
// 评论插件自己的设置是「一对一」的，清空插件 Cookie 只影响插件自己，不清系统级凭证。
type SiteCredentialService interface {
	Get(ctx context.Context, site string) (SiteCredential, error)
	SetCookie(ctx context.Context, site, cookie string) error
	DeleteCookie(ctx context.Context, site string) error
	// GetCookie 给后端服务用：读不到或站点不支持都返回空串。
	GetCookie(ctx context.Context, site string) string
}

type siteCredentialService struct {
	settings     repository.SettingsRepository
	pluginHost   pluginSettingsHost
	pluginWriter pluginSettingsWriter
}

func NewSiteCredentialService(settings repository.SettingsRepository, opts ...SiteCredentialOption) SiteCredentialService {
	s := &siteCredentialService{settings: settings}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func isSupportedCredentialSite(site string) bool {
	for _, s := range supportedCredentialSites {
		if s == site {
			return true
		}
	}
	return false
}

func (s *siteCredentialService) GetCookie(ctx context.Context, site string) string {
	if s.settings == nil || !isSupportedCredentialSite(site) {
		return ""
	}
	// ① 外部评论插件里有非空 Cookie：插件扫码/粘贴后同步进系统级凭证，并顺手缓存，
	// 插件停掉时系统级仍可用。注意：插件里为空只代表插件自己没登录（或退出了），
	// 不能反过来清掉系统级凭证——系统级是一对多共享的，插件可能只是用另一个账号。
	if binding, ok := sitePluginBindings[site]; ok && s.pluginHost != nil {
		if values, err := s.pluginHost.GetSettings(ctx, binding.PluginID); err == nil {
			if raw, exists := values[binding.Key]; exists {
				if cookie := normalizeCookie(raw); cookie != "" {
					s.cacheSiteCookie(ctx, site, cookie)
					return cookie
				}
			}
		}
	}
	// ② 系统级统一键（一对多共享的默认凭证）
	if setting, err := s.settings.Get(ctx, siteCredentialKey(site)); err == nil && setting != nil {
		if cookie := normalizeCookie(setting.Value); cookie != "" {
			return cookie
		}
	}
	// ③ 内置/旧评论插件直接写 settings 的旧键：只在系统级没有凭证时兜底；空值不覆盖系统级。
	if legacyKey, ok := legacySiteCookieKeys[site]; ok {
		if setting, err := s.settings.Get(ctx, legacyKey); err == nil && setting != nil {
			return normalizeCookie(setting.Value)
		}
	}
	return ""
}

// cacheSiteCookie 把从插件读到的非空 Cookie 缓存进系统级统一键（best-effort）。
// 空值永远不在这里删除系统级凭证（清空插件只清插件自己）。
func (s *siteCredentialService) cacheSiteCookie(ctx context.Context, site, cookie string) {
	if cookie == "" {
		return
	}
	key := siteCredentialKey(site)
	if setting, err := s.settings.Get(ctx, key); err == nil && setting != nil && normalizeCookie(setting.Value) == cookie {
		return
	}
	_ = s.settings.Set(ctx, key, cookie)
}

func (s *siteCredentialService) Get(ctx context.Context, site string) (SiteCredential, error) {
	if !isSupportedCredentialSite(site) {
		return SiteCredential{}, ErrUnsupportedCredentialSite
	}
	cookie := s.GetCookie(ctx, site)
	return SiteCredential{
		Site:       site,
		Cookie:     cookie,
		Configured: strings.TrimSpace(cookie) != "",
	}, nil
}

func (s *siteCredentialService) SetCookie(ctx context.Context, site, cookie string) error {
	if !isSupportedCredentialSite(site) {
		return ErrUnsupportedCredentialSite
	}
	cookie = normalizeCookie(cookie)
	if cookie == "" {
		return s.DeleteCookie(ctx, site)
	}
	if err := s.settings.Set(ctx, siteCredentialKey(site), cookie); err != nil {
		return err
	}
	if legacyKey, ok := legacySiteCookieKeys[site]; ok {
		if err := s.settings.Set(ctx, legacyKey, cookie); err != nil {
			return err
		}
	}
	// 同步写回评论插件设置：外部插件写插件进程，内置插件写 DB 旧键。
	// 插件没装/没启不阻塞系统级凭证的保存（错过后读路径仍能从统一键兜底）。
	if binding, ok := sitePluginBindings[site]; ok && s.pluginWriter != nil {
		_, _ = s.pluginWriter.PutSettings(ctx, binding.PluginID, map[string]string{binding.Key: cookie})
	}
	return nil
}

func (s *siteCredentialService) DeleteCookie(ctx context.Context, site string) error {
	if !isSupportedCredentialSite(site) {
		return ErrUnsupportedCredentialSite
	}
	if err := s.settings.Delete(ctx, siteCredentialKey(site)); err != nil {
		return err
	}
	if legacyKey, ok := legacySiteCookieKeys[site]; ok {
		if err := s.settings.Delete(ctx, legacyKey); err != nil {
			return err
		}
	}
	// 退出登录同样回写插件设置，做到「一处退出，处处退出」。
	if binding, ok := sitePluginBindings[site]; ok && s.pluginWriter != nil {
		_, _ = s.pluginWriter.PutSettings(ctx, binding.PluginID, map[string]string{binding.Key: ""})
	}
	return nil
}
