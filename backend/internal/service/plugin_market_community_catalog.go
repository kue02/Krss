package service

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/kue02/krss/sdk/plugin"
)

// DefaultPluginCommunityCatalogURL 定时 GitHub Action 扫描 topic:krss-plugin 后生成的
// 轻量社区发现目录（只含展示/发现字段，不含平台下载地址、sha256、签名与 README 正文）。
// 放在 krss-plugins 仓库独立 dist 分支，不进 main、不塞进官方 registry.json。
// 可用环境变量 KRSS_PLUGIN_COMMUNITY_CATALOG_URL 覆盖（off 关闭，测试 / 自建目录）。
const DefaultPluginCommunityCatalogURL = "https://raw.githubusercontent.com/kue02/krss-plugins/dist/community.json"

// communityCatalogVersion 社区静态目录格式版本。
const communityCatalogVersion = 1

// communityCatalogMaxBytes 静态目录响应体上限（几百个插件的轻量目录通常只有几十到几百 KB）。
const communityCatalogMaxBytes = 8 << 20

// communityCatalogFile dist/community.json 的顶层结构。
type communityCatalogFile struct {
	Version     int                     `json:"version"`
	GeneratedAt string                  `json:"generatedAt,omitempty"`
	Plugins     []communityCatalogEntry `json:"plugins"`
}

// communityCatalogEntry 静态社区目录里的一条发现条目（插件 / 插件包 / 无索引仓库占位）。
type communityCatalogEntry struct {
	Kind        string `json:"kind,omitempty"`        // plugin（缺省）/ bundle
	Placeholder bool   `json:"placeholder,omitempty"` // 仓库没有 registry/bundle.json 时的占位条目
	BundleScope string `json:"bundleScope,omitempty"` // bundle 来源：registry（registry.json 内）/ repo（仓库根 bundle.json）

	ID          string         `json:"id,omitempty"`
	Name        string         `json:"name,omitempty"`
	Description string         `json:"description,omitempty"`
	Version     string         `json:"version,omitempty"`
	Author      string         `json:"author,omitempty"`
	Icon        string         `json:"icon,omitempty"`
	IconURL     string         `json:"iconUrl,omitempty"`
	Homepage    string         `json:"homepage,omitempty"`
	ReadmeURL   string         `json:"readmeUrl,omitempty"`
	BundleID    string         `json:"bundleId,omitempty"`
	Plugins     []BundleMember `json:"plugins,omitempty"`

	Repo   string `json:"repo"`
	Branch string `json:"branch,omitempty"`

	Permissions    []string `json:"permissions,omitempty"`
	Hosts          []string `json:"hosts,omitempty"`
	SDKVersion     string   `json:"sdkVersion,omitempty"`
	MinHostVersion string   `json:"minHostVersion,omitempty"`
	Platforms      []string `json:"platforms,omitempty"`
}

//go:embed plugin_market_community_seed.json
var communitySeedReposJSON []byte

// communitySeedRepos 内置的极小已知社区仓库种子：静态目录与 GitHub Search 都失败时，
// 仍可按这些仓库读取 registry.json / bundle.json，避免冷启动社区列表直接空白。
func communitySeedRepos() []topicRepo {
	var seed struct {
		Repos []topicRepo `json:"repos"`
	}
	if err := json.Unmarshal(communitySeedReposJSON, &seed); err != nil {
		slog.Warn("plugin market: 内置社区种子无效", "err", err)
		return nil
	}
	if len(seed.Repos) == 0 {
		return nil
	}
	out := make([]topicRepo, 0, len(seed.Repos))
	for _, repo := range seed.Repos {
		repo.FullName = strings.TrimSpace(repo.FullName)
		if repo.FullName == "" {
			continue
		}
		out = append(out, repo)
	}
	return out
}

// effectiveCommunityCatalogURL 当前生效的静态社区目录地址；空或 off 表示不启用，直接走 topic 搜索。
func (s *pluginService) effectiveCommunityCatalogURL() string {
	raw := strings.TrimSpace(s.communityCatalog)
	if raw == "" || strings.EqualFold(raw, "off") {
		return ""
	}
	return raw
}

// fetchCommunityCatalog 拉取静态社区发现目录并转成市场条目。
func fetchCommunityCatalog(ctx context.Context, client *http.Client, catalogURL, rawBase string, guard bool) ([]MarketItem, error) {
	reqClient, ok := guardCommunityClient(ctx, client, catalogURL, guard)
	if !ok {
		return nil, fmt.Errorf("%w: 社区静态目录地址被 SSRF 守卫拒绝", ErrPluginMarketUnavailable)
	}
	var file communityCatalogFile
	_, _, err := doWithGitHubMirrorsBytes(ctx, reqClient, catalogURL, map[string]string{
		"Accept":        "application/json",
		"Cache-Control": "no-cache",
		"Pragma":        "no-cache",
		"User-Agent":    "krss-plugin-market",
	}, communityCatalogMaxBytes, func(body []byte) error {
		var parsed communityCatalogFile
		if err := json.Unmarshal(body, &parsed); err != nil {
			return err
		}
		if parsed.Version != communityCatalogVersion {
			return fmt.Errorf("不支持的目录版本 %d", parsed.Version)
		}
		file = parsed
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("%w: 拉取社区静态目录失败: %v", ErrPluginMarketUnavailable, err)
	}
	items := communityCatalogToMarketItems(file, rawBase)
	if len(file.Plugins) > 0 && len(items) == 0 {
		return nil, fmt.Errorf("%w: 社区静态目录没有可解析条目", ErrPluginMarketUnavailable)
	}
	return items, nil
}

// communityCatalogToMarketItems 把轻量目录转成 MarketItem：
// Source/Repo 由宿主根据 repo+branch+rawBase 重新构造，不信任目录里自带的可下载地址；
// 平台包下载地址、sha256、签名与完整 README 不在目录里，安装时按 Source 拉完整 registry 解析。
func communityCatalogToMarketItems(file communityCatalogFile, rawBase string) []MarketItem {
	if rawBase = strings.TrimRight(strings.TrimSpace(rawBase), "/"); rawBase == "" {
		rawBase = defaultGitHubRawBase
	}
	out := make([]MarketItem, 0, len(file.Plugins))
	seen := make(map[string]bool, len(file.Plugins))
	for _, entry := range file.Plugins {
		item, ok := communityCatalogEntryToMarketItem(entry, rawBase)
		if !ok || item.ID == "" || seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		out = append(out, item)
	}
	return out
}

func communityCatalogEntryToMarketItem(entry communityCatalogEntry, rawBase string) (MarketItem, bool) {
	repo := strings.TrimSpace(entry.Repo)
	if !validGitHubFullName(repo) {
		return MarketItem{}, false
	}
	branch := strings.TrimSpace(entry.Branch)
	if branch == "" {
		branch = "main"
	}
	registryURL := rawRepoFileURL(rawBase, repo, branch, "registry.json")
	bundleURL := rawRepoFileURL(rawBase, repo, branch, "bundle.json")
	readmeURL := rawRepoFileURL(rawBase, repo, branch, "README.md")
	if registryURL == "" || bundleURL == "" || readmeURL == "" {
		return MarketItem{}, false
	}
	repoHomepage := "https://github.com/" + repo
	homepage := sanitizeHTTPURL(entry.Homepage)
	if homepage == "" {
		homepage = repoHomepage
	}

	if strings.EqualFold(strings.TrimSpace(entry.Kind), "bundle") {
		manifest := bundleManifest{
			SchemaVersion: 1,
			ID:            strings.TrimSpace(entry.BundleID),
			Name:          strings.TrimSpace(entry.Name),
			Description:   strings.TrimSpace(entry.Description),
			Author:        strings.TrimSpace(entry.Author),
			Icon:          strings.TrimSpace(entry.Icon),
			Homepage:      homepage,
			Plugins:       sanitizeBundleMembers(entry.Plugins),
		}
		if manifest.ID == "" {
			manifest.ID = repo
		}
		if manifest.Name == "" {
			manifest.Name = manifest.ID
		}
		normalized, err := normalizeBundleManifest(manifest)
		if err != nil {
			return MarketItem{}, false
		}
		item := bundleMarketItem(normalized, tierCommunity)
		item.Repo = repo
		if strings.EqualFold(strings.TrimSpace(entry.BundleScope), "registry") {
			item.Source = registryURL
			item.ID = thirdPartyBundleID(registryURL, item.ID)
		} else {
			item.Source = bundleURL
			item.ID = repo
		}
		if item.Description == "" {
			item.Description = strings.TrimSpace(entry.Description)
		}
		if item.Homepage == "" {
			item.Homepage = homepage
		}
		decorateMarketItem(&item)
		return item, true
	}

	if entry.Placeholder {
		name := strings.TrimSpace(entry.Name)
		if name == "" {
			name = repo
			if _, after, ok := strings.Cut(repo, "/"); ok && after != "" {
				name = after
			}
		}
		item := MarketItem{
			ID:          repo,
			Name:        name,
			Description: strings.TrimSpace(entry.Description),
			Tier:        tierCommunity,
			Source:      homepage,
			Repo:        repo,
			Homepage:    homepage,
			ReadmeURL:   readmeURL,
			Platforms:   map[string]MarketPlatform{},
		}
		decorateMarketItem(&item)
		return item, true
	}

	id := strings.TrimSpace(entry.ID)
	if id == "" {
		return MarketItem{}, false
	}
	name := strings.TrimSpace(entry.Name)
	if name == "" {
		name = id
	}
	platforms := make(map[string]MarketPlatform, len(entry.Platforms))
	for _, name := range entry.Platforms {
		if key := strings.TrimSpace(name); validPlatformKey(key) {
			platforms[key] = MarketPlatform{}
		}
	}
	readme := sanitizeHTTPURL(entry.ReadmeURL)
	if readme == "" {
		readme = readmeURL
	}
	item := MarketItem{
		ID:             id,
		Name:           name,
		Description:    strings.TrimSpace(entry.Description),
		Version:        strings.TrimSpace(entry.Version),
		Author:         strings.TrimSpace(entry.Author),
		Icon:           strings.TrimSpace(entry.Icon),
		IconURL:        sanitizeHTTPURL(entry.IconURL),
		Homepage:       homepage,
		ReadmeURL:      readme,
		Tier:           tierCommunity,
		Source:         registryURL,
		Repo:           repo,
		Permissions:    cleanStringList(entry.Permissions),
		Hosts:          plugin.NormalizeHosts(entry.Hosts),
		Platforms:      platforms,
		SDKVersion:     strings.TrimSpace(entry.SDKVersion),
		MinHostVersion: strings.TrimSpace(entry.MinHostVersion),
	}
	decorateMarketItem(&item)
	return item, true
}

func validGitHubFullName(fullName string) bool {
	parts := strings.Split(strings.TrimSpace(fullName), "/")
	if len(parts) != 2 {
		return false
	}
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return true
}

func sanitizeHTTPURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return ""
	}
	return raw
}

func validPlatformKey(key string) bool {
	if key == "" || len(key) > 64 {
		return false
	}
	for _, r := range key {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			continue
		}
		return false
	}
	return true
}

func cleanStringList(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(values))
	out := make([]string, 0, len(values))
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func sanitizeBundleMembers(members []BundleMember) []BundleMember {
	if len(members) == 0 {
		return nil
	}
	out := make([]BundleMember, 0, len(members))
	for _, m := range members {
		u := strings.TrimSpace(m.URL)
		if u == "" {
			continue
		}
		out = append(out, BundleMember{URL: u, MinVersion: strings.TrimSpace(m.MinVersion)})
	}
	return out
}

// fetchCommunityItems 社区发现主链路：静态社区目录 → GitHub topic 搜索 → 内置仓库种子。
// 静态目录与搜索都失败时返回搜索的错误，交由缓存层保留 last-known-good / 进入失败冷却。
func (s *pluginService) fetchCommunityItems(
	ctx context.Context,
	client *http.Client,
	topicURL, token, rawBase string,
	guard bool,
) ([]MarketItem, bool, error) {
	if catalogURL := s.effectiveCommunityCatalogURL(); catalogURL != "" {
		// 默认目录是代码内常量，按不可信远端内容走 SSRF 守卫；显式用环境变量 / 选项覆盖时
		// 视为管理员自建目录（允许本机 / 局域网地址，便于自托管与本地预览）。
		catalogGuard := guard && strings.TrimSpace(s.communityCatalog) == DefaultPluginCommunityCatalogURL
		items, err := fetchCommunityCatalog(ctx, client, catalogURL, rawBase, catalogGuard)
		if err == nil {
			return items, false, nil
		}
		if ctx.Err() != nil {
			return nil, false, ctx.Err()
		}
		slog.Warn("plugin market: 静态社区目录拉取失败，回退 GitHub topic 搜索", "url", catalogURL, "err", err)
	}
	items, degraded, err := fetchCommunityPluginsWithStatus(ctx, client, topicURL, token, rawBase, guard)
	if err == nil {
		return items, degraded, nil
	}
	if ctx.Err() != nil {
		return nil, false, ctx.Err()
	}
	if s.communitySeed {
		seedRepos := communitySeedRepos()
		if len(seedRepos) > 0 {
			seedItems, seedDegraded := fetchCommunityRepos(ctx, client, seedRepos, rawBase, guard, true)
			if ctx.Err() != nil {
				return nil, false, ctx.Err()
			}
			if !seedDegraded && len(seedItems) > 0 {
				slog.Warn("plugin market: 静态目录与 topic 搜索均失败，回退内置社区种子", "count", len(seedItems))
				return seedItems, false, nil
			}
		}
	}
	return nil, false, err
}
