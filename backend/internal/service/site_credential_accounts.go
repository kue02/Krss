package service

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// FavoriteCookieAccount 凭证库里的一个站点登录账号（原收藏账号模型，现为全站共享的站点凭证库）。
//
// 站点凭证库按站点一对多保存账号；同一站点的共享 cookie（site.<site>.credentials）始终跟随
// 该站点的默认账号（Primary）。收藏同步、评论插件、应用内播放器都从这一份数据读取。
type FavoriteCookieAccount struct {
	Site string `json:"site"`
	ID   string `json:"id"`
	// Label 用户给账号起的备注名。
	Label string `json:"label,omitempty"`
	// Name 平台昵称（用该账号 Cookie 查询后缓存）。
	Name string `json:"name,omitempty"`
	// Avatar 平台头像地址。
	Avatar string `json:"avatar,omitempty"`
	Cookie string `json:"cookie"`
	// Source 空/system = 手动保存；plugin:<id> = 从评论插件同步进来的账号。
	Source string `json:"source,omitempty"`
	// Primary 该站点内的默认账号：共享 cookie、收藏默认账号都取它。
	Primary bool `json:"primary"`
	// ProfileChecked 查过一次昵称/头像（失败也不反复打上游）。
	ProfileChecked bool `json:"profileChecked,omitempty"`
}

// FavoriteCredentialView 收藏弹窗用的站点账号视图（与旧 /api/site-credentials 响应形状兼容）。
type FavoriteCredentialView struct {
	Site   string `json:"site"`
	Cookie string `json:"cookie"`
	// Fields 统一凭证层该站点的全部字段（cookie/token/extra 等）；旧键回退合并后返回。
	// 顶层 Cookie 只是 cookie 字段的兼容别名，Fields 里同时保留该 cookie。
	Fields     map[string]string       `json:"fields"`
	Configured bool                    `json:"configured"`
	Accounts   []FavoriteCookieAccount `json:"accounts"`
}

// CredentialLibraryAccount 凭证库页/插件设置展示用的账号信息（不含明文 cookie）。
type CredentialLibraryAccount struct {
	Site    string `json:"site"`
	ID      string `json:"id"`
	Label   string `json:"label,omitempty"`
	Name    string `json:"name,omitempty"`
	Avatar  string `json:"avatar,omitempty"`
	Source  string `json:"source,omitempty"`
	Primary bool   `json:"primary"`
}

// CredentialLibrarySite 凭证库按站点分组的一段。
type CredentialLibrarySite struct {
	Site     string                     `json:"site"`
	Accounts []CredentialLibraryAccount `json:"accounts"`
}

// CredentialLibraryView 设置 → 凭证库页的数据：站点一对多，已知站点即使没账号也保留分区。
type CredentialLibraryView struct {
	Sites []CredentialLibrarySite `json:"sites"`
}

// credentialAccountsKey 站点账号存储键。沿用旧收藏账号键以兼容已保存的数据。
const credentialAccountsKey = "favorite.cookie_accounts"

// 兼容旧名（favorite_accounts.go 历史引用）。
const favoriteCookieAccountsKey = credentialAccountsKey

// cookieAccountID 由 Cookie 内容生成稳定账号 ID（历史口径不变：ck_ + sha1 前 12 位 hex）。
func cookieAccountID(cookie string) string {
	sum := sha1.Sum([]byte(cookie))
	return "ck_" + hex.EncodeToString(sum[:6])
}

func (s *siteCredentialService) loadAccounts(ctx context.Context) ([]FavoriteCookieAccount, error) {
	if s.settings == nil {
		return nil, nil
	}
	setting, err := s.settings.Get(ctx, credentialAccountsKey)
	if err != nil {
		return nil, err
	}
	if setting == nil || strings.TrimSpace(setting.Value) == "" {
		return nil, nil
	}
	var accounts []FavoriteCookieAccount
	if err := json.Unmarshal([]byte(setting.Value), &accounts); err != nil {
		return nil, fmt.Errorf("解析站点凭证账号失败: %w", err)
	}
	return compactCookieAccounts(accounts), nil
}

func (s *siteCredentialService) saveAccounts(ctx context.Context, accounts []FavoriteCookieAccount) error {
	if s.settings == nil {
		return errors.New("设置存储不可用")
	}
	accounts = compactCookieAccounts(accounts)
	if len(accounts) == 0 {
		return s.settings.Delete(ctx, credentialAccountsKey)
	}
	data, err := json.Marshal(accounts)
	if err != nil {
		return err
	}
	return s.settings.Set(ctx, credentialAccountsKey, string(data))
}

func compactCookieAccounts(accounts []FavoriteCookieAccount) []FavoriteCookieAccount {
	out := make([]FavoriteCookieAccount, 0, len(accounts))
	seen := make(map[string]bool, len(accounts))
	for _, account := range accounts {
		account.Cookie = normalizeCookie(account.Cookie)
		if account.Cookie == "" {
			continue
		}
		if account.ID == "" {
			account.ID = cookieAccountID(account.Cookie)
		}
		key := account.Site + "\x00" + account.Cookie
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, account)
	}
	return out
}

// listSiteAccounts 从全量账号里取出某站点账号（保持保存顺序，主账号在最前）。
func listSiteAccounts(all []FavoriteCookieAccount, site string) []FavoriteCookieAccount {
	out := make([]FavoriteCookieAccount, 0, len(all))
	for _, account := range all {
		if account.Site == site {
			out = append(out, account)
		}
	}
	for i := range out {
		if out[i].Primary && i > 0 {
			primary := out[i]
			copy(out[1:i+1], out[:i])
			out[0] = primary
			break
		}
	}
	return out
}

func (s *siteCredentialService) ListAccounts(ctx context.Context, site string) []FavoriteCookieAccount {
	site = strings.TrimSpace(site)
	if site == "" {
		return nil
	}
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return nil
	}
	return listSiteAccounts(all, site)
}

func (s *siteCredentialService) ListCredentialLibrary(ctx context.Context) (CredentialLibraryView, error) {
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return CredentialLibraryView{}, err
	}
	seen := map[string]bool{}
	sites := make([]CredentialLibrarySite, 0, 4)
	add := func(site string) {
		if site == "" || seen[site] {
			return
		}
		seen[site] = true
		accounts := listSiteAccounts(all, site)
		items := make([]CredentialLibraryAccount, 0, len(accounts))
		for _, account := range accounts {
			items = append(items, CredentialLibraryAccount{
				Site:    account.Site,
				ID:      account.ID,
				Label:   account.Label,
				Name:    account.Name,
				Avatar:  account.Avatar,
				Source:  account.Source,
				Primary: account.Primary,
			})
		}
		sites = append(sites, CredentialLibrarySite{Site: site, Accounts: items})
	}
	// 固定顺序：B站 → 知乎 → X；其余站点按字母序追加。
	add("bilibili")
	add("zhihu")
	add("x")
	extra := make([]string, 0)
	for _, account := range all {
		if account.Site != "" && !seen[account.Site] {
			extra = append(extra, account.Site)
		}
	}
	sort.Strings(extra)
	for _, site := range extra {
		add(site)
	}
	return CredentialLibraryView{Sites: sites}, nil
}

// SaveAccount 保存/更新一个站点账号（同值去重；新保存/重新保存的账号成为该站点默认账号）。
// 同时把默认账号的 cookie 写进统一凭证层并镜像给旧评论插件，供评论面板/播放器/收藏同步共用。
func (s *siteCredentialService) SaveAccount(ctx context.Context, site, label, cookie, source string) (FavoriteCookieAccount, error) {
	site = strings.TrimSpace(site)
	cookie = normalizeCookie(cookie)
	if site == "" {
		return FavoriteCookieAccount{}, ErrUnsupportedCredentialSite
	}
	if cookie == "" {
		return FavoriteCookieAccount{}, errors.New("cookie 不能为空")
	}
	if s.settings == nil {
		return FavoriteCookieAccount{}, errors.New("设置存储不可用")
	}
	label = strings.TrimSpace(label)
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return FavoriteCookieAccount{}, err
	}
	var stored *FavoriteCookieAccount
	for i := range all {
		if all[i].Site == site && all[i].Cookie == cookie {
			if all[i].Site == "" {
				all[i].Site = site
			}
			if label != "" {
				all[i].Label = label
			}
			all[i].Source = source
			// 重新保存同一 Cookie 时重查一次昵称/头像（之前可能因网络失败没查到）。
			all[i].ProfileChecked = false
			stored = &all[i]
			break
		}
	}
	if stored == nil {
		all = append(all, FavoriteCookieAccount{
			Site:   site,
			ID:     cookieAccountID(cookie),
			Label:  label,
			Cookie: cookie,
			Source: source,
		})
		stored = &all[len(all)-1]
	}
	// 默认账号只在本站点内切换，其它站点的主账号标记保持原样。
	for i := range all {
		if all[i].Site == site {
			all[i].Primary = all[i].ID == stored.ID
		}
	}
	s.enrichAccountProfile(ctx, site, stored)
	if err := s.saveAccounts(ctx, all); err != nil {
		return FavoriteCookieAccount{}, err
	}
	// 共享凭证：写统一凭证层的 cookie 字段并镜像旧插件（最佳努力，不阻塞账号保存）。
	_ = s.setCanonicalCookieMirror(ctx, site, stored.Cookie)
	return *stored, nil
}

// DeleteAccount 删除指定站点账号；若删的是默认账号，默认账号顺延到同站点下一个账号，
// 共享 cookie 同步跟随新默认账号（没有剩余账号则清空 cookie 字段）。
func (s *siteCredentialService) DeleteAccount(ctx context.Context, site, accountID string) error {
	site = strings.TrimSpace(site)
	accountID = strings.TrimSpace(accountID)
	if site == "" || accountID == "" {
		return errors.New("cookie 账号不存在")
	}
	if s.settings == nil {
		return nil
	}
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return err
	}
	kept := make([]FavoriteCookieAccount, 0, len(all))
	removed := FavoriteCookieAccount{}
	for _, account := range all {
		if account.Site == site && account.ID == accountID && removed.Cookie == "" {
			removed = account
			continue
		}
		kept = append(kept, account)
	}
	if removed.Cookie == "" {
		return errors.New("cookie 账号不存在")
	}
	hasPrimary := false
	for _, account := range kept {
		if account.Site == site && account.Primary {
			hasPrimary = true
			break
		}
	}
	if removed.Primary || !hasPrimary {
		// 同站点内按保存顺序顺延默认账号；其它站点不受影响。
		promotedID := ""
		for _, account := range all {
			if account.Site == site && account.ID != accountID {
				promotedID = account.ID
				break
			}
		}
		for i := range kept {
			if kept[i].Site == site {
				kept[i].Primary = kept[i].ID == promotedID
			}
		}
	}
	if err := s.saveAccounts(ctx, kept); err != nil {
		return err
	}
	primaryCookie := primaryAccountCookie(kept, site)
	_ = s.setCanonicalCookieMirror(ctx, site, primaryCookie)
	return nil
}

func primaryAccountCookie(accounts []FavoriteCookieAccount, site string) string {
	for _, account := range accounts {
		if account.Site == site && account.Primary {
			return account.Cookie
		}
	}
	if siteAccounts := listSiteAccounts(accounts, site); len(siteAccounts) > 0 {
		return siteAccounts[0].Cookie
	}
	return ""
}

// SetPrimaryAccount 切换某站点的默认账号，并把共享 cookie 同步成该账号的 cookie。
func (s *siteCredentialService) SetPrimaryAccount(ctx context.Context, site, accountID string) error {
	site = strings.TrimSpace(site)
	accountID = strings.TrimSpace(accountID)
	if site == "" || accountID == "" {
		return errors.New("cookie 账号不存在")
	}
	if s.settings == nil {
		return errors.New("设置存储不可用")
	}
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return err
	}
	found := false
	cookie := ""
	for i := range all {
		if all[i].Site == site && all[i].ID == accountID {
			found = true
			cookie = all[i].Cookie
		}
	}
	if !found {
		return errors.New("cookie 账号不存在")
	}
	for i := range all {
		if all[i].Site == site {
			all[i].Primary = all[i].ID == accountID
		}
	}
	if err := s.saveAccounts(ctx, all); err != nil {
		return err
	}
	_ = s.setCanonicalCookieMirror(ctx, site, cookie)
	return nil
}

// ClearAccounts 清除某站点全部账号与共享 cookie 字段（保留同站点非 cookie 字段）。
func (s *siteCredentialService) ClearAccounts(ctx context.Context, site string) error {
	site = strings.TrimSpace(site)
	if site == "" {
		return ErrUnsupportedCredentialSite
	}
	if s.settings == nil {
		return nil
	}
	all, err := s.loadAccounts(ctx)
	if err != nil {
		return err
	}
	kept := make([]FavoriteCookieAccount, 0, len(all))
	for _, account := range all {
		if account.Site != site {
			kept = append(kept, account)
		}
	}
	if len(kept) != len(all) {
		if err := s.saveAccounts(ctx, kept); err != nil {
			return err
		}
	}
	return s.setCanonicalCookieMirror(ctx, site, "")
}

// setCanonicalCookieMirror 只改规范字段表里的 cookie 字段并镜像旧插件（不碰账号列表，避免递归）。
func (s *siteCredentialService) setCanonicalCookieMirror(ctx context.Context, site, cookie string) error {
	fields := s.loadCanonicalFields(ctx, site)
	cookie = normalizeCookie(cookie)
	if cookie == "" {
		delete(fields, "cookie")
	} else {
		fields["cookie"] = cookie
	}
	if err := s.writeCanonicalFields(ctx, site, fields); err != nil {
		return err
	}
	s.mirrorCookieToPlugin(ctx, site, cookie)
	return nil
}

// enrichAccountProfile 用账号自己的 Cookie 补全昵称/头像；失败只记已查过，不阻塞凭证读写。
func (s *siteCredentialService) enrichAccountProfile(ctx context.Context, site string, account *FavoriteCookieAccount) {
	if account == nil || account.ProfileChecked || s.profileResolver == nil {
		return
	}
	profileCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	profile, err := s.profileResolver.Resolve(profileCtx, site, account.Cookie)
	account.ProfileChecked = true
	if err != nil {
		return
	}
	if name := strings.TrimSpace(profile.Name); name != "" {
		account.Name = name
		account.Avatar = cleanProfileAvatar(profile.Avatar)
	}
}

// SetProfileResolver 接上昵称/头像补全（测试或启动装配可替换）。
func (s *siteCredentialService) SetProfileResolver(resolver SiteProfileResolver) {
	s.profileResolver = resolver
}
