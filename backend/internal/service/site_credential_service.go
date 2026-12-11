package service

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"krss/backend/internal/repository"
)

// 站点凭证（按站点存，跨插件共享）。
//
// 为什么不再按插件 id 存：B 站 Cookie 现在同时被「评论插件」和「播放器」用，知乎 Cookie
// 同理；按 plugin.<id>.<field> 存会让同一份登录态在多个插件里各存一遍、各迁一遍。
// 改成 site.<site>.<field> 后，插件在自己的 manifest 里声明 credentialSites:
// ["bilibili"]，宿主只把该站点的值给它，插件之间天然共享。
//
// 存储复用 settings 表与 PluginMaskedValue 掩码语义；本服务不写日志、不回显明文。

// 已知站点常量（插件 manifest 用同一套字符串）。
const (
	SiteBilibili = "bilibili"
	SiteZhihu    = "zhihu"
)

const siteCredentialKeyPrefix = "site."

// siteNamePattern / siteFieldPattern 防止站点/字段名里带 "." 造成键空间串味
// （site.a.b.c 既可能是 a 的 b.c 字段，也可能是 a.b 的 c 字段）。
var (
	siteNamePattern  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	siteFieldPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
)

// SiteCredentialService 站点共享凭证读写。
type SiteCredentialService struct {
	settings repository.SettingsRepository
}

func NewSiteCredentialService(settings repository.SettingsRepository) *SiteCredentialService {
	return &SiteCredentialService{settings: settings}
}

func siteCredentialKey(site, field string) string {
	return siteCredentialKeyPrefix + site + "." + field
}

// Get 读一个站点的凭证，**所有值都以 PluginMaskedValue 回显**（有值才掩码）。
// 给 HTTP 出参 / 插件浏览用，绝不回显明文；后端内部要明文用 GetRaw。
func (s *SiteCredentialService) Get(ctx context.Context, site string) (map[string]string, error) {
	raw, err := s.GetRaw(ctx, site)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(raw))
	for field, value := range raw {
		if value == "" {
			out[field] = value
			continue
		}
		out[field] = PluginMaskedValue
	}
	return out, nil
}

// GetRaw 后端内部读明文（如 B 站播放器取 cookie）。出参不落日志、不进 HTTP 响应。
func (s *SiteCredentialService) GetRaw(ctx context.Context, site string) (map[string]string, error) {
	if !siteNamePattern.MatchString(site) {
		return nil, fmt.Errorf("invalid site credential name: %q", site)
	}
	if s.settings == nil {
		return map[string]string{}, nil
	}
	prefix := siteCredentialKeyPrefix + site + "."
	items, err := s.settings.GetByPrefix(ctx, prefix)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(items))
	for _, item := range items {
		field := strings.TrimPrefix(item.Key, prefix)
		if field == "" || !siteFieldPattern.MatchString(field) {
			continue
		}
		if IsMaskedPluginValue(item.Value) {
			// 迁移/历史里若把掩码当值写了进来，不能当成真凭证再回显/使用。
			continue
		}
		out[field] = item.Value
	}
	return out, nil
}

// Set 写一个站点的凭证：空值 = 删除该字段；回传 PluginMaskedValue = 用户没改，保持原值。
func (s *SiteCredentialService) Set(ctx context.Context, site string, values map[string]string) error {
	if !siteNamePattern.MatchString(site) {
		return fmt.Errorf("invalid site credential name: %q", site)
	}
	if s.settings == nil {
		return fmt.Errorf("site credential store unavailable")
	}
	for field, value := range values {
		if !siteFieldPattern.MatchString(field) {
			return fmt.Errorf("invalid site credential field: %q", field)
		}
		key := siteCredentialKey(site, field)
		if IsMaskedPluginValue(value) {
			continue
		}
		if strings.TrimSpace(value) == "" {
			if err := s.settings.Delete(ctx, key); err != nil {
				return err
			}
			continue
		}
		if err := s.settings.Set(ctx, key, value); err != nil {
			return err
		}
	}
	return nil
}

// Delete 删除整个站点的所有凭证（退出登录 / 清除站点授权）。
func (s *SiteCredentialService) Delete(ctx context.Context, site string) error {
	if !siteNamePattern.MatchString(site) {
		return fmt.Errorf("invalid site credential name: %q", site)
	}
	if s.settings == nil {
		return nil
	}
	_, err := s.settings.DeleteByPrefix(ctx, siteCredentialKeyPrefix+site+".")
	return err
}
