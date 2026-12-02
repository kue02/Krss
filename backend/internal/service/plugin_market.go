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

// Market 官方市场清单（含本机安装/更新状态），带 5 分钟缓存。
func (s *pluginService) Market(ctx context.Context) ([]MarketItem, error) {
	client := s.marketClient
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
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

// SearchMarket 在官方清单里按关键字过滤（id/名称/描述）。P5 再叠加 GitHub topic 发现。
func (s *pluginService) SearchMarket(ctx context.Context, query string) ([]MarketItem, error) {
	items, err := s.Market(ctx)
	if err != nil {
		return nil, err
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return items, nil
	}
	out := make([]MarketItem, 0, len(items))
	for _, it := range items {
		hay := strings.ToLower(it.ID + " " + it.Name + " " + it.Description)
		if strings.Contains(hay, q) {
			out = append(out, it)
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
	client := s.marketClient
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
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
	return s.InstallPackage(ctx, filename, bytes.NewReader(raw), int64(len(raw)))
}
