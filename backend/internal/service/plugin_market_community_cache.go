package service

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"krss/backend/internal/selfupdate"
)

const (
	// communityMarketCacheTTL 社区插件发现（GitHub topic Search API）成功结果的内存缓存时长。
	// 未认证的 GitHub Search API 配额约 10 次/分钟（独立于 core REST 的 60 次/小时），且社区仓列表
	// 变化不快；成功结果拉长到 30 分钟，配合 stale-while-revalidate 与持久化 last-known-good，
	// 避免每次搜索 / 每次刷新都打 Search API。
	communityMarketCacheTTL = 30 * time.Minute
	// communityMarketRefreshFailCooldown 社区发现失败后的重试冷却：失败不覆盖旧社区缓存、也不把失败
	// 写成「已成功拉取」；冷却结束后允许再次刷新（与官方市场缓存失败冷却同口径）。
	communityMarketRefreshFailCooldown = 30 * time.Second
	// communityMarketCacheFileName 社区发现 last-known-good 持久化文件名（数据目录下）。
	communityMarketCacheFileName = "plugin-market-community.json"
	// communityMarketCacheFileVersion 持久化文件格式版本。
	communityMarketCacheFileVersion = 1
)

// errCommunityMarketCacheCooling 社区发现刚失败、仍在冷却期内（没有可用旧数据时返回，调用方不再出网）。
var errCommunityMarketCacheCooling = errors.New("社区插件发现缓存失败冷却中")

// withinCacheWindow 判定缓存年龄是否在有效窗口内。时间回拨导致负数年龄时按过期处理，
// 避免旧缓存被当成长期新鲜（社区 TTL 被异常拉长）或失败冷却永不结束。
func withinCacheWindow(age, window time.Duration) bool {
	return age >= 0 && age < window
}

func (c *communityMarketCacheState) hasLoadedItems() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.loaded && len(c.items) > 0
}

// communityMarketCacheState 单个社区发现源（topicURL + rawBase）的缓存状态。
// 与官方 registry 的 marketCache 分开：社区接口失败 / 限流只影响社区条目，绝不把「官方-only」
// 结果当作社区成功结果覆盖掉 last-known-good。
type communityMarketCacheState struct {
	mu      sync.Mutex
	items   []MarketItem
	loaded  bool
	fetched time.Time
	// refreshFailed 表示最近一次刷新失败（旧 items 保留）；refreshFailedAt 是最近一次失败尝试时间。
	refreshFailed   bool
	refreshFailedAt time.Time
	// gen 每次成功加载 / 刷新自增（用于定位安装时判断是否等到了新结果）。
	gen uint64
	// inflight 非 nil 表示已有一次拉取在跑：冷启动等待、stale 后台刷新去重。
	inflight chan struct{}
}

// get 取社区发现结果：
//   - 成功结果在 TTL 内直接返回；
//   - 有过成功结果（内存或持久化 last-known-good）且已过期：立即返回旧值，后台刷新一次；
//   - 没有任何成功结果：同步拉取（并发请求 singleflight 等同一个）；
//   - 失败只记录失败时间并进入短冷却，不写成 loaded（不污染 last-known-good）。
func (c *communityMarketCacheState) get(
	ctx context.Context,
	fetch func(context.Context) ([]MarketItem, error),
	ttl time.Duration,
	failCooldown time.Duration,
	persist func([]MarketItem, time.Time),
) ([]MarketItem, error) {
	for {
		c.mu.Lock()
		if c.loaded && withinCacheWindow(time.Since(c.fetched), ttl) {
			items := cloneMarketItems(c.items)
			c.mu.Unlock()
			return items, nil
		}
		if c.loaded {
			items := cloneMarketItems(c.items)
			cooling := c.refreshFailed && withinCacheWindow(time.Since(c.refreshFailedAt), failCooldown)
			if c.inflight == nil && !cooling {
				done := make(chan struct{})
				c.inflight = done
				c.mu.Unlock()
				go c.refresh(context.WithoutCancel(ctx), fetch, done, persist)
				return items, nil
			}
			c.mu.Unlock()
			return items, nil
		}
		if c.inflight != nil {
			wait := c.inflight
			c.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		if c.refreshFailed && withinCacheWindow(time.Since(c.refreshFailedAt), failCooldown) {
			c.mu.Unlock()
			return nil, errCommunityMarketCacheCooling
		}
		done := make(chan struct{})
		c.inflight = done
		c.mu.Unlock()

		items, err := fetch(ctx)
		var fetchedAt time.Time
		c.mu.Lock()
		if err != nil {
			// 调用方自己取消 / 超时导致的中断（如页面切走）不算社区源失败，不进入冷却，
			// 避免下一次正常请求被上一轮断连拖住 30 秒。
			if ctx.Err() == nil {
				c.refreshFailed = true
				c.refreshFailedAt = time.Now()
			}
		} else {
			c.items = cloneMarketItems(items)
			c.loaded = true
			c.fetched = time.Now()
			fetchedAt = c.fetched
			c.refreshFailed = false
			c.gen++
		}
		c.inflight = nil
		c.mu.Unlock()
		close(done)
		if err != nil {
			return nil, err
		}
		if persist != nil {
			persist(cloneMarketItems(items), fetchedAt)
		}
		return cloneMarketItems(items), nil
	}
}

// refresh 后台刷新过期社区缓存：成功替换并落盘；失败保留旧值、记下失败时间进入冷却。
func (c *communityMarketCacheState) refresh(
	ctx context.Context,
	fetch func(context.Context) ([]MarketItem, error),
	done chan struct{},
	persist func([]MarketItem, time.Time),
) {
	defer func() {
		c.mu.Lock()
		c.inflight = nil
		c.mu.Unlock()
		close(done)
	}()
	items, err := fetch(ctx)
	var fetchedAt time.Time
	c.mu.Lock()
	if err != nil {
		c.refreshFailed = true
		c.refreshFailedAt = time.Now()
	} else {
		c.items = cloneMarketItems(items)
		c.loaded = true
		c.fetched = time.Now()
		fetchedAt = c.fetched
		c.refreshFailed = false
		c.gen++
	}
	c.mu.Unlock()
	if err != nil {
		slog.Warn("plugin market: 社区发现后台刷新失败，保留旧社区缓存", "err", err)
		return
	}
	if persist != nil {
		persist(cloneMarketItems(items), fetchedAt)
	}
}

func (c *communityMarketCacheState) version() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.gen
}

func (c *communityMarketCacheState) isRefreshing() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.inflight != nil
}

func (c *communityMarketCacheState) waitRefresh(ctx context.Context) {
	for {
		c.mu.Lock()
		wait := c.inflight
		c.mu.Unlock()
		if wait == nil {
			return
		}
		select {
		case <-wait:
		case <-ctx.Done():
			return
		}
	}
}

// communityMarketCacheKey 缓存键按发现源区分：topic 搜索地址 + 原始文件基地址。
func communityMarketCacheKey(topicURL, rawBase string) string {
	return strings.TrimSpace(topicURL) + "\x00" + strings.TrimRight(strings.TrimSpace(rawBase), "/")
}

// communityMarketCacheStore 社区发现 last-known-good 的磁盘持久化（数据目录下的 JSON 文件）。
// 只在社区发现成功时写入；失败不写。进程内单实例持锁串行写，原子替换避免半截文件。
type communityMarketCacheStore struct {
	mu       sync.Mutex
	filePath string
	loaded   bool
	entries  map[string]communityMarketCacheDiskEntry
}

type communityMarketCacheDiskEntry struct {
	TopicURL string       `json:"topicUrl"`
	RawBase  string       `json:"rawBase"`
	Fetched  time.Time    `json:"fetched"`
	Items    []MarketItem `json:"items"`
}

type communityMarketCacheDiskFile struct {
	Version int                             `json:"version"`
	Entries []communityMarketCacheDiskEntry `json:"entries"`
}

func newCommunityMarketCacheStore(dataDir string) *communityMarketCacheStore {
	dataDir = strings.TrimSpace(dataDir)
	if dataDir == "" {
		return nil
	}
	return &communityMarketCacheStore{
		filePath: filepath.Join(dataDir, communityMarketCacheFileName),
		entries:  map[string]communityMarketCacheDiskEntry{},
	}
}

// loadLocked 懒读持久化文件；缺失 / 损坏按空缓存处理，不影响主流程。调用方必须已持锁。
func (s *communityMarketCacheStore) loadLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return
	}
	var f communityMarketCacheDiskFile
	if err := json.Unmarshal(raw, &f); err != nil || f.Version != communityMarketCacheFileVersion {
		slog.Debug("plugin market: 社区缓存持久化文件无效，忽略", "err", err)
		return
	}
	for _, e := range f.Entries {
		if strings.TrimSpace(e.TopicURL) == "" {
			continue
		}
		key := communityMarketCacheKey(e.TopicURL, e.RawBase)
		e.Items = cloneMarketItems(e.Items)
		s.entries[key] = e
	}
}

func (s *communityMarketCacheStore) get(topicURL, rawBase string) (communityMarketCacheDiskEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	e, ok := s.entries[communityMarketCacheKey(topicURL, rawBase)]
	if !ok {
		return communityMarketCacheDiskEntry{}, false
	}
	e.Items = cloneMarketItems(e.Items)
	return e, true
}

func (s *communityMarketCacheStore) put(topicURL, rawBase string, items []MarketItem, fetched time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	key := communityMarketCacheKey(topicURL, rawBase)
	// 每个缓存目录只服务当前配置的社区发现源，落盘时只保留当前 key，
	// 避免配置换源/历史上多个 key 时文件条目只增不减（缓存文件保持有界）。
	s.entries = map[string]communityMarketCacheDiskEntry{
		key: {
			TopicURL: strings.TrimSpace(topicURL),
			RawBase:  strings.TrimRight(strings.TrimSpace(rawBase), "/"),
			Fetched:  fetched,
			Items:    cloneMarketItems(items),
		},
	}
	all := make([]communityMarketCacheDiskEntry, 0, len(s.entries))
	for _, e := range s.entries {
		all = append(all, e)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].TopicURL != all[j].TopicURL {
			return all[i].TopicURL < all[j].TopicURL
		}
		return all[i].RawBase < all[j].RawBase
	})
	raw, err := json.MarshalIndent(communityMarketCacheDiskFile{
		Version: communityMarketCacheFileVersion,
		Entries: all,
	}, "", "  ")
	if err != nil {
		slog.Warn("plugin market: 序列化社区缓存失败", "err", err)
		return
	}
	if err := selfupdate.WriteAtomic(s.filePath, raw, 0o644); err != nil {
		slog.Warn("plugin market: 写入社区缓存文件失败", "path", s.filePath, "err", err)
	}
}

// cloneMarketItems 深拷贝市场条目，避免调用方（安装状态回填 / 插件包成员解析）改写缓存中的共享 map/slice。
func cloneMarketItems(items []MarketItem) []MarketItem {
	if items == nil {
		return nil
	}
	out := make([]MarketItem, len(items))
	for i := range items {
		out[i] = cloneMarketItem(items[i])
	}
	return out
}

func cloneMarketItem(it MarketItem) MarketItem {
	if len(it.Permissions) > 0 {
		it.Permissions = append([]string(nil), it.Permissions...)
	}
	if len(it.Hosts) > 0 {
		it.Hosts = append([]string(nil), it.Hosts...)
	}
	if it.Platforms != nil {
		platforms := make(map[string]MarketPlatform, len(it.Platforms))
		for k, p := range it.Platforms {
			if p.Signature != nil {
				sig := *p.Signature
				p.Signature = &sig
			}
			platforms[k] = p
		}
		it.Platforms = platforms
	}
	if len(it.Compatibility.Issues) > 0 {
		it.Compatibility.Issues = append([]PluginCompatIssue(nil), it.Compatibility.Issues...)
	}
	if len(it.Plugins) > 0 {
		plugins := make([]BundleMember, len(it.Plugins))
		for i := range it.Plugins {
			plugins[i] = it.Plugins[i]
			if it.Plugins[i].Plugin != nil {
				sub := cloneMarketItem(*it.Plugins[i].Plugin)
				plugins[i].Plugin = &sub
			}
		}
		it.Plugins = plugins
	}
	return it
}

// communityMarketCacheStateFor 取某个发现源的缓存状态；首次访问时从磁盘加载 last-known-good。
// 磁盘读失败 / 文件不存在时退回空状态（随后正常冷启动拉取）。
func (s *pluginService) communityMarketCacheStateFor(topicURL, rawBase string) *communityMarketCacheState {
	topicURL = strings.TrimSpace(topicURL)
	rawBase = strings.TrimRight(strings.TrimSpace(rawBase), "/")
	key := communityMarketCacheKey(topicURL, rawBase)
	s.communityMu.Lock()
	defer s.communityMu.Unlock()
	if s.communityCache == nil {
		s.communityCache = map[string]*communityMarketCacheState{}
	}
	if st := s.communityCache[key]; st != nil {
		return st
	}
	st := &communityMarketCacheState{}
	if s.communityStore != nil {
		if e, ok := s.communityStore.get(topicURL, rawBase); ok {
			st.items = cloneMarketItems(e.Items)
			st.loaded = true
			st.fetched = e.Fetched
		}
	}
	s.communityCache[key] = st
	return st
}

// communityCacheTarget 当前配置下的社区发现源（关闭时返回空串）。
func (s *pluginService) communityCacheTarget(ctx context.Context) (topicURL, rawBase string) {
	topicURL = s.topicAPIURL(ctx)
	if topicURL == "" {
		return "", ""
	}
	rawBase = strings.TrimRight(strings.TrimSpace(s.resolveRawBase()), "/")
	if rawBase == "" {
		rawBase = defaultGitHubRawBase
	}
	return topicURL, rawBase
}

// communityCacheSnapshot 当前社区缓存代次与是否在刷新（供 locateMarketTarget 等刷新用；不创建状态）。
func (s *pluginService) communityCacheSnapshot(topicURL, rawBase string) (gen uint64, refreshing bool) {
	if strings.TrimSpace(topicURL) == "" {
		return 0, false
	}
	key := communityMarketCacheKey(topicURL, rawBase)
	s.communityMu.Lock()
	st := s.communityCache[key]
	s.communityMu.Unlock()
	if st == nil {
		return 0, false
	}
	return st.version(), st.isRefreshing()
}

func (s *pluginService) waitCommunityCacheRefresh(ctx context.Context, topicURL, rawBase string) {
	if strings.TrimSpace(topicURL) == "" {
		return
	}
	key := communityMarketCacheKey(topicURL, rawBase)
	s.communityMu.Lock()
	st := s.communityCache[key]
	s.communityMu.Unlock()
	if st != nil {
		st.waitRefresh(ctx)
	}
}
