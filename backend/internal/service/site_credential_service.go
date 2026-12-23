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
// 读：旧键存在时以旧键为准（用户在插件设置里改过/清过要立刻生效）；
// 写：两边一起写，评论插件（iframe 读自己的设置）和收藏同步都能看到同一份登录态。
var legacySiteCookieKeys = map[string]string{
	"bilibili": "plugin.bilicomments.bili_cookie",
	"zhihu":    "plugin.zhihucomments.zhihu_cookie",
}

type SiteCredential struct {
	Site       string `json:"site"`
	Cookie     string `json:"cookie"`
	Configured bool   `json:"configured"`
}

// SiteCredentialService 跨功能共享的站点凭证（目前只有 Cookie 一种）。
//
// B站：收藏夹同步 / 评论插件 / 播放器直链；知乎：收藏夹同步 / 评论插件；X：书签同步。
// 「一处登录，处处可用」：任意入口写进来的 Cookie 都存在同一个键下。
type SiteCredentialService interface {
	Get(ctx context.Context, site string) (SiteCredential, error)
	SetCookie(ctx context.Context, site, cookie string) error
	DeleteCookie(ctx context.Context, site string) error
	// GetCookie 给后端服务用：读不到或站点不支持都返回空串。
	GetCookie(ctx context.Context, site string) string
}

type siteCredentialService struct {
	settings repository.SettingsRepository
}

func NewSiteCredentialService(settings repository.SettingsRepository) SiteCredentialService {
	return &siteCredentialService{settings: settings}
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
	// 旧键存在（哪怕值是空串，用户刚在插件里清掉）→ 以旧键为准
	if legacyKey, ok := legacySiteCookieKeys[site]; ok {
		if setting, err := s.settings.Get(ctx, legacyKey); err == nil && setting != nil {
			return normalizeCookie(setting.Value)
		}
	}
	setting, err := s.settings.Get(ctx, siteCredentialKey(site))
	if err != nil || setting == nil {
		return ""
	}
	return normalizeCookie(setting.Value)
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
	return nil
}
