package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/kue02/krss/sdk/plugin"
)

// DefaultPluginMarketURL 官方插件仓的 registry.json（kue02/krss-plugins）。
// 可用环境变量 KRSS_PLUGIN_MARKET_URL 覆盖（私有镜像 / 自建源）。
const DefaultPluginMarketURL = "https://raw.githubusercontent.com/kue02/krss-plugins/main/registry.json"

// marketPlatformMaxBytes 单个平台包下载上限（与上传安装的 64MB 口径一致）。
const marketPlatformMaxBytes = 64 << 20

// marketCacheTTL registry.json 的内存缓存时长，避免每次打开插件页都打 GitHub。
const marketCacheTTL = 5 * time.Minute

// DefaultPluginTopicAPI 用 GitHub topic 发现社区插件（P5）。它只负责「发现」，
// 社区插件没有官方 registry 的平台包信息，因此标 tier=community 且不可直接安装（先埋点）。
const DefaultPluginTopicAPI = "https://api.github.com/search/repositories?q=topic:krss-plugin&per_page=50"

// 市场相关错误。
var (
	ErrPluginMarketUnavailable = errors.New("插件市场不可用")
	ErrPluginMarketNotFound    = errors.New("市场里没有这个插件")
	ErrPluginMarketNoPlatform  = errors.New("没有当前平台的安装包")
	ErrPluginMarketChecksum    = errors.New("插件包校验失败")
)

// MarketPlatform 某个平台（<os>-<arch>）的插件包下载信息。
type MarketPlatform struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// MarketItem registry.json 里的一个可安装插件，附带本机安装状态。
type MarketItem struct {
	ID               string                    `json:"id"`
	Name             string                    `json:"name"`
	Description      string                    `json:"description"`
	Version          string                    `json:"version"` // 源里的最新版本
	Author           string                    `json:"author,omitempty"`
	Icon             string                    `json:"icon,omitempty"`
	Tier             string                    `json:"tier"`
	Platforms        map[string]MarketPlatform `json:"platforms"`
	Installed        bool                      `json:"installed"`
	InstalledVersion string                    `json:"installedVersion,omitempty"`
	UpdateAvailable  bool                      `json:"updateAvailable"`
}

// marketRegistry registry.json 顶层结构。
type marketRegistry struct {
	Version     int          `json:"version"`
	GeneratedAt string       `json:"generatedAt"`
	Plugins     []marketItem `json:"plugins"`
}

// marketItem 是 registry.json 单个插件的原始形态（不含本机状态）。
type marketItem struct {
	ID          string                    `json:"id"`
	Name        string                    `json:"name"`
	Description string                    `json:"description"`
	Version     string                    `json:"version"`
	Author      string                    `json:"author,omitempty"`
	Icon        string                    `json:"icon,omitempty"`
	Tier        string                    `json:"tier,omitempty"`
	Platforms   map[string]MarketPlatform `json:"platforms"`
}

// platformKey 当前平台键（与 build.sh 的命名一致：linux-amd64 / darwin-arm64 …）。
func platformKey() string {
	return runtime.GOOS + "-" + runtime.GOARCH
}

// FetchPluginMarket 拉取并解析 registry.json（纯函数式：不依赖 service 状态，便于单测）。
func FetchPluginMarket(ctx context.Context, client *http.Client, url string) ([]MarketItem, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	// registry.json 每次发版都会被改写，但同一个 URL。中间代理/CDN 会缓存旧副本，
	// 导致「索引里的 sha256」和「实际下载到的包」对不上（装插件必失败）。强制每次回源。
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Pragma", "no-cache")
	req.Header.Set("User-Agent", "krss-plugin-market")
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: 拉取市场索引失败: %v", ErrPluginMarketUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: 市场索引返回 %d", ErrPluginMarketUnavailable, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: 读市场索引失败: %v", ErrPluginMarketUnavailable, err)
	}
	var reg marketRegistry
	if err := json.Unmarshal(raw, &reg); err != nil {
		return nil, fmt.Errorf("%w: 解析市场索引失败: %v", ErrPluginMarketUnavailable, err)
	}
	out := make([]MarketItem, 0, len(reg.Plugins))
	for _, it := range reg.Plugins {
		if strings.TrimSpace(it.ID) == "" {
			continue
		}
		tier := it.Tier
		if tier == "" {
			tier = "official" // 官方 registry 默认全标 official；社区/第三方由 P5 topic 发现填。
		}
		out = append(out, MarketItem{
			ID:          it.ID,
			Name:        it.Name,
			Description: it.Description,
			Version:     it.Version,
			Author:      it.Author,
			Icon:        it.Icon,
			Tier:        tier,
			Platforms:   it.Platforms,
		})
	}
	return out, nil
}

// downloadAndVerify 下载插件包并校验 sha256（纯函数：url/期望哈希/平台键 → 包字节）。
func downloadAndVerify(ctx context.Context, client *http.Client, platform MarketPlatform) ([]byte, error) {
	if strings.TrimSpace(platform.URL) == "" {
		return nil, fmt.Errorf("%w: 该插件没有当前平台的包", ErrPluginMarketNoPlatform)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, platform.URL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: 下载插件包失败: %v", ErrPluginMarketUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: 下载插件包返回 %d", ErrPluginMarketUnavailable, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, marketPlatformMaxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: 读插件包失败: %v", ErrPluginMarketUnavailable, err)
	}
	if int64(len(raw)) > marketPlatformMaxBytes {
		return nil, fmt.Errorf("%w: 插件包超过 %d MB", ErrPluginPackageInvalid, marketPlatformMaxBytes>>20)
	}
	if want := strings.ToLower(strings.TrimSpace(platform.SHA256)); want != "" {
		sum := sha256.Sum256(raw)
		if got := hex.EncodeToString(sum[:]); got != want {
			return nil, fmt.Errorf("%w: 插件包 sha256 不匹配（期望 %s，实际 %s）", ErrPluginMarketChecksum, want, got)
		}
	}
	return raw, nil
}

// marketState 把 registry 条目与本机已装插件合并出安装/更新状态。
func marketState(items []MarketItem, installed []plugin.CatalogItem) []MarketItem {
	byID := make(map[string]plugin.CatalogItem, len(installed))
	for _, it := range installed {
		byID[it.ID] = it
	}
	for i := range items {
		if cur, ok := byID[items[i].ID]; ok {
			items[i].Installed = true
			items[i].InstalledVersion = cur.Version
			items[i].UpdateAvailable = cur.Version != "" && items[i].Version != "" && cur.Version != items[i].Version
		}
	}
	return items
}

// marketCacheFunc 为 pluginService 提供 registry 缓存（进程内，TTL 5 分钟）。
type marketCache struct {
	mu      sync.Mutex
	items   []MarketItem
	fetched time.Time
}

func (c *marketCache) get(fetch func() ([]MarketItem, error), ttl time.Duration) ([]MarketItem, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.items != nil && time.Since(c.fetched) < ttl {
		return c.items, nil
	}
	items, err := fetch()
	if err != nil {
		return nil, err
	}
	c.items = items
	c.fetched = time.Now()
	return items, nil
}

// marketHTTPClient 市场请求用的出网客户端：显式注入 > 统一出网工厂（跟随全局/智能代理）> 直连。
// 官方包在 GitHub Release，国内直连经常超时，必须复用用户已配置的代理。
func (s *pluginService) marketHTTPClient(ctx context.Context, timeout time.Duration) *http.Client {
	if s.marketClient != nil {
		return s.marketClient
	}
	if s.netClientFactory != nil {
		return s.netClientFactory.NewHTTPClient(ctx, timeout)
	}
	return &http.Client{Timeout: timeout}
}

// marketRegistryURL 解析最终使用的 registry 地址（显式配置 > 环境变量 > 默认）。
func (s *pluginService) marketRegistryURL() string {
	if s.marketURL != "" {
		return s.marketURL
	}
	if env := strings.TrimSpace(os.Getenv("KRSS_PLUGIN_MARKET_URL")); env != "" {
		return env
	}
	return DefaultPluginMarketURL
}

// topicSearchResult 是 GitHub 搜索仓库接口的裁剪形态。
type topicSearchResult struct {
	Items []struct {
		FullName        string `json:"full_name"`
		Name            string `json:"name"`
		Description     string `json:"description"`
		HTMLURL         string `json:"html_url"`
		StargazersCount int    `json:"stargazers_count"`
	} `json:"items"`
}

// FetchCommunityPlugins 从 GitHub topic（默认 krss-plugin）发现社区插件（P5 埋点用）。
// 只取仓库元信息，标记 tier=community、Platforms 为空——真正的安装包分发由各自作者提供，
// 本期不做自动安装，避免信任未校验的第三方二进制。
func FetchCommunityPlugins(ctx context.Context, client *http.Client, url string) ([]MarketItem, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "krss-plugin-market")
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: 社区发现失败: %v", ErrPluginMarketUnavailable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: 社区发现返回 %d", ErrPluginMarketUnavailable, resp.StatusCode)
	}
	var parsed topicSearchResult
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&parsed); err != nil {
		return nil, fmt.Errorf("%w: 解析社区结果失败: %v", ErrPluginMarketUnavailable, err)
	}
	out := make([]MarketItem, 0, len(parsed.Items))
	for _, it := range parsed.Items {
		if strings.TrimSpace(it.FullName) == "" {
			continue
		}
		out = append(out, MarketItem{
			ID:          it.FullName,
			Name:        it.Name,
			Description: it.Description,
			Tier:        "community",
			Platforms:   map[string]MarketPlatform{},
		})
	}
	return out, nil
}

func (s *pluginService) topicAPIURL() string {
	if s.topicURL == "off" {
		return ""
	}
	if s.topicURL != "" {
		return s.topicURL
	}
	if env := strings.TrimSpace(os.Getenv("KRSS_PLUGIN_TOPIC_URL")); env != "" {
		if env == "off" {
			return ""
		}
		return env
	}
	return DefaultPluginTopicAPI
}

// Market 官方市场清单（含本机安装/更新状态），带 5 分钟缓存。
func (s *pluginService) Market(ctx context.Context) ([]MarketItem, error) {
	client := s.marketHTTPClient(ctx, 20*time.Second)
	url := s.marketRegistryURL()
	items, err := s.market.get(func() ([]MarketItem, error) {
		return FetchPluginMarket(ctx, client, url)
	}, marketCacheTTL)
	if err != nil {
		return nil, err
	}
	catalog, err := s.Catalog(ctx)
	if err != nil {
		return nil, err
	}
	// 复制一份，避免缓存切片被就地改写状态。
	out := make([]MarketItem, len(items))
	copy(out, items)
	return marketState(out, catalog), nil
}

// SearchMarket 在官方清单 + 社区（GitHub topic）里按关键字过滤（id/名称/描述）。
// 社区发现是**尽力而为**：失败只记日志，不影响官方结果（P5 先埋点）。
func (s *pluginService) SearchMarket(ctx context.Context, query string) ([]MarketItem, error) {
	items, err := s.Market(ctx)
	if err != nil {
		return nil, err
	}
	q := strings.ToLower(strings.TrimSpace(query))
	match := func(it MarketItem) bool {
		if q == "" {
			return true
		}
		hay := strings.ToLower(it.ID + " " + it.Name + " " + it.Description)
		return strings.Contains(hay, q)
	}
	out := make([]MarketItem, 0, len(items))
	for _, it := range items {
		if match(it) {
			out = append(out, it)
		}
	}
	if url := s.topicAPIURL(); url != "" {
		client := s.marketHTTPClient(ctx, 20*time.Second)
		community, cerr := FetchCommunityPlugins(ctx, client, url)
		if cerr != nil {
			slog.Warn("plugin market: 社区发现失败，忽略", "err", cerr)
		} else {
			added := 0
			for _, c := range community {
				if match(c) {
					out = append(out, c)
					added++
				}
			}
			slog.Debug("plugin market: 社区发现", "total", len(community), "matched", added)
		}
	}
	return out, nil
}

// InstallFromMarket 从官方市场安装/更新一个插件：下载当前平台包 → 校验 sha256 → 落盘安装。
// 已安装时先归档旧目录（Uninstall 的归档语义）再装新包，实现「更新」。
func (s *pluginService) InstallFromMarket(ctx context.Context, id, version string) ([]plugin.CatalogItem, error) {
	items, err := s.Market(ctx)
	if err != nil {
		return nil, err
	}
	var target *MarketItem
	for i := range items {
		if items[i].ID == id {
			target = &items[i]
			break
		}
	}
	if target == nil {
		return nil, ErrPluginMarketNotFound
	}
	if version != "" && version != target.Version {
		return nil, fmt.Errorf("%w: 源里没有版本 %s（最新 %s）", ErrPluginMarketNotFound, version, target.Version)
	}
	pf, ok := target.Platforms[platformKey()]
	if !ok {
		return nil, fmt.Errorf("%w: %s 没有 %s 平台的包", ErrPluginMarketNoPlatform, id, platformKey())
	}
	client := s.marketHTTPClient(ctx, 2*time.Minute)
	raw, err := downloadAndVerify(ctx, client, pf)
	if err != nil {
		return nil, err
	}
	// 已安装（更新场景）：先归档旧目录，否则 InstallPackage 会因同名目录存在而 409。
	if target.Installed {
		if _, err := s.Uninstall(ctx, id); err != nil && !errors.Is(err, ErrPluginNotFound) {
			return nil, fmt.Errorf("更新前卸载旧版本失败: %w", err)
		}
	}
	filename := fmt.Sprintf("%s-%s-%s.zip", id, target.Version, platformKey())
	catalog, err := s.InstallPackage(ctx, filename, bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, err
	}
	// 从商店装的插件直接启用：用户点「安装」的意图就是「用起来」，再让他去拨一次开关不友好。
	// 启用失败（比如宿主起不来）不算安装失败——包已经落地，返回清单让界面显示「已停用」。
	if enabled, eerr := s.SetEnabled(ctx, id, true); eerr == nil {
		catalog = enabled
	} else {
		slog.Warn("plugin market: 安装成功但启用失败", "plugin", id, "err", eerr)
	}
	return catalog, nil
}

// LegacyBuiltinIDs 曾经内置、现已迁到官方插件市场的插件 id（P2 cutover）。
var LegacyBuiltinIDs = []string{
	"bark", "rsshub", "bilicomments", "youtubecomments",
	"zhihucomments", "githubavatar", "wechatread",
}

// MigrateLegacyExternal 升级迁移：旧内置插件已不再随程序编译，原来启用的插件
// 在后台从官方市场补装成外部插件。失败只记日志（离线环境不阻塞启动），下次启动再试。
func (s *pluginService) MigrateLegacyExternal(ctx context.Context) {
	if s.plugins == nil {
		return
	}
	states, err := s.plugins.List(ctx)
	if err != nil {
		slog.Warn("legacy plugin migration: 读取插件启停失败", "err", err)
		return
	}
	legacy := make(map[string]bool, len(LegacyBuiltinIDs))
	for _, id := range LegacyBuiltinIDs {
		legacy[id] = true
	}
	installed := make(map[string]bool)
	if items, err := s.Catalog(ctx); err == nil {
		for _, it := range items {
			installed[it.ID] = true
		}
	}
	for _, st := range states {
		if !st.Enabled || !legacy[st.ID] || installed[st.ID] {
			continue
		}
		if _, err := s.InstallFromMarket(ctx, st.ID, ""); err != nil {
			slog.Warn("legacy plugin migration: 补装失败，稍后重试", "plugin", st.ID, "err", err)
			continue
		}
		slog.Info("legacy plugin migration: 已迁为外部插件", "plugin", st.ID)
	}
}
