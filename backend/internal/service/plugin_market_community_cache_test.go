package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

func newCommunityCacheTestService(t *testing.T, client *http.Client, marketURL, topicURL, rawBase string, extra ...PluginServiceOption) *pluginService {
	t.Helper()
	db := testutil.NewTestDB(t)
	opts := []PluginServiceOption{
		WithPluginMarket(marketURL, client),
		WithPluginTopic(topicURL),
		WithPluginRawBase(rawBase),
		// 既有用例验证 topic 搜索/缓存链路：关闭静态目录与内置种子，避免访问外网 / 改变失败路径。
		WithPluginCommunityCatalog("off"),
		WithPluginCommunitySeed(false),
	}
	opts = append(opts, extra...)
	return NewPluginService(
		plugin.NewRegistry(),
		repository.NewPluginRepository(db),
		repository.NewSettingsRepository(db),
		opts...,
	).(*pluginService)
}

func topicRepoSearchJSON(repo string) string {
	return fmt.Sprintf(`{"items":[{"full_name":%q,"name":"community","description":"社区插件仓","html_url":"https://github.com/%s","default_branch":"main"}]}`, repo, repo)
}

func findMarketItemByID(items []MarketItem, id string) *MarketItem {
	for i := range items {
		if items[i].ID == id {
			cp := items[i]
			return &cp
		}
	}
	return nil
}

// 社区缓存：过期后立即返回旧值并后台刷新一次；刷新失败保留 last-known-good 并进入冷却，冷却后可重试。
func TestCommunityMarketCache_StaleFailureKeepsLastKnownGoodAndRetries(t *testing.T) {
	var hits atomic.Int32
	var failing atomic.Bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/topic":
			hits.Add(1)
			if failing.Load() {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"message":"API rate limit exceeded"}`))
				return
			}
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	client := ts.Client()
	storeDir := t.TempDir()
	svc := &pluginService{
		marketClient:   client,
		communityStore: newCommunityMarketCacheStore(storeDir),
	}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	items, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "alice/community", items[0].ID)
	require.Equal(t, int32(1), hits.Load())

	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	state.fetched = time.Now().Add(-2 * communityMarketCacheTTL)
	state.mu.Unlock()

	failing.Store(true)
	start := time.Now()
	got, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond, "社区缓存过期时应立即返回旧值，不等后台刷新")
	require.Len(t, got, 1)
	require.Equal(t, "alice/community", got[0].ID)
	require.Eventually(t, func() bool {
		state.mu.Lock()
		defer state.mu.Unlock()
		return state.inflight == nil && state.refreshFailed
	}, time.Second, 5*time.Millisecond)
	require.Equal(t, int32(2), hits.Load())

	// 失败冷却期内继续返回旧值，不重复打 Search API。
	got, err = svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, got, 1)
	time.Sleep(20 * time.Millisecond)
	require.Equal(t, int32(2), hits.Load(), "失败冷却期内不应重复请求")

	// 失败不能覆盖磁盘上的 last-known-good。
	persisted, ok := svc.communityStore.get(topicURL, rawBase)
	require.True(t, ok)
	require.Len(t, persisted.Items, 1)
	require.Equal(t, "alice/community", persisted.Items[0].ID)

	// 冷却结束后允许重试；成功后替换为最新社区结果并重新落盘。
	state.mu.Lock()
	state.refreshFailedAt = time.Now().Add(-communityMarketRefreshFailCooldown - time.Second)
	state.mu.Unlock()
	failing.Store(false)
	got, err = svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Eventually(t, func() bool {
		state.mu.Lock()
		gen := state.gen
		state.mu.Unlock()
		if gen < 2 || hits.Load() < 3 {
			return false
		}
		now, nerr := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
		return nerr == nil && len(now) == 1
	}, time.Second, 10*time.Millisecond)
	require.Equal(t, int32(3), hits.Load())
}

// 社区缓存：冷启动失败不写成成功结果、不落盘；冷却后可重试成功。
func TestCommunityMarketCache_ColdFailureNotCachedAsSuccess(t *testing.T) {
	var hits atomic.Int32
	var failing atomic.Bool
	failing.Store(true)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/topic" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		if failing.Load() {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
	}))
	defer ts.Close()
	client := ts.Client()
	storeDir := t.TempDir()
	svc := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(storeDir)}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	_, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.Error(t, err)
	require.Equal(t, int32(1), hits.Load())
	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	require.False(t, state.loaded, "失败不能把缓存标成已成功加载")
	state.refreshFailedAt = time.Now().Add(-communityMarketRefreshFailCooldown - time.Second)
	state.mu.Unlock()
	_, statErr := os.Stat(filepath.Join(storeDir, communityMarketCacheFileName))
	require.True(t, os.IsNotExist(statErr), "首次失败不应写持久化缓存")

	failing.Store(false)
	items, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "alice/community", items[0].ID)
	require.Equal(t, int32(2), hits.Load())
	_, statErr = os.Stat(filepath.Join(storeDir, communityMarketCacheFileName))
	require.NoError(t, statErr, "成功后才落盘 last-known-good")
}

// 社区缓存持久化：重启后直接复用新鲜 last-known-good；过期时立即返回旧值并后台刷新，刷新失败仍保留。
func TestCommunityMarketCache_PersistsAcrossRestartAndServesStaleOnFailure(t *testing.T) {
	dir := t.TempDir()
	var hits atomic.Int32
	var failing atomic.Bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/topic" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		if failing.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
	}))
	defer ts.Close()
	client := ts.Client()
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	svc1 := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(dir)}
	items, err := svc1.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, int32(1), hits.Load())
	_, err = os.Stat(filepath.Join(dir, communityMarketCacheFileName))
	require.NoError(t, err)

	// 模拟进程重启：新实例从磁盘读取新鲜缓存，Search API 不可用也不受影响、且不发网络请求。
	failing.Store(true)
	svc2 := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(dir)}
	got, err := svc2.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Equal(t, "alice/community", got[0].ID)
	require.Equal(t, int32(1), hits.Load(), "新鲜持久化缓存不应再打 Search API")

	// 把持久化条目的 fetched 改旧，再起新实例：应立即返回旧社区列表并后台刷新；后台失败仍保留旧列表。
	raw, err := os.ReadFile(filepath.Join(dir, communityMarketCacheFileName))
	require.NoError(t, err)
	var file communityMarketCacheDiskFile
	require.NoError(t, json.Unmarshal(raw, &file))
	require.Len(t, file.Entries, 1)
	file.Entries[0].Fetched = time.Now().Add(-2 * communityMarketCacheTTL)
	raw, err = json.MarshalIndent(file, "", "  ")
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, communityMarketCacheFileName), raw, 0o644))

	svc3 := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(dir)}
	start := time.Now()
	got, err = svc3.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond)
	require.Len(t, got, 1)
	require.Equal(t, "alice/community", got[0].ID)
	state := svc3.communityMarketCacheStateFor(topicURL, rawBase)
	require.Eventually(t, func() bool {
		state.mu.Lock()
		defer state.mu.Unlock()
		return state.inflight == nil && state.refreshFailed && hits.Load() >= 2
	}, time.Second, 5*time.Millisecond)

	stale, err := svc3.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, stale, 1, "后台刷新失败后仍应返回旧社区列表")
	persisted, ok := svc3.communityStore.get(topicURL, rawBase)
	require.True(t, ok)
	require.Len(t, persisted.Items, 1)
}

// 官方与社区缓存独立：社区失败不会改写成「仅官方」成功缓存；官方刷新成功也不会丢社区旧列表。
func TestMarket_CommunityCacheIsolatedFromOfficialCache(t *testing.T) {
	var topicHits atomic.Int32
	var topicFailing atomic.Bool
	topicFailing.Store(true) // 首次社区发现失败（模拟 Search API 限流）
	var officialVersion atomic.Value
	officialVersion.Store("1.0.0")
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = fmt.Fprintf(w, `{"version":1,"plugins":[{"id":"official","name":"Official","version":"%s"}]}`, officialVersion.Load().(string))
		case "/topic":
			topicHits.Add(1)
			if topicFailing.Load() {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	storeDir := t.TempDir()
	svc := newCommunityCacheTestService(t, ts.Client(), ts.URL+"/registry.json", ts.URL+"/topic", ts.URL+"/raw",
		WithPluginMarketCacheDir(storeDir))
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	// 1) 首次社区失败：官方清单照常返回，社区失败只进入冷却，不能被缓存成「官方-only 成功结果」。
	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "official"))
	require.Nil(t, findMarketItemByID(items, "alice/community"))
	require.Equal(t, int32(1), topicHits.Load())
	require.Eventually(t, func() bool {
		st := svc.communityMarketCacheStateFor(topicURL, rawBase)
		st.mu.Lock()
		defer st.mu.Unlock()
		return st.inflight == nil && st.refreshFailed && !st.loaded
	}, time.Second, 5*time.Millisecond)
	_, statErr := os.Stat(filepath.Join(storeDir, communityMarketCacheFileName))
	require.True(t, os.IsNotExist(statErr), "首次社区失败不落盘")

	// 冷却期内即使社区恢复也先不重打接口；冷却结束后下一次 Market 能补回社区条目。
	topicFailing.Store(false)
	items, err = svc.Market(context.Background())
	require.NoError(t, err)
	require.Nil(t, findMarketItemByID(items, "alice/community"))
	require.Equal(t, int32(1), topicHits.Load())
	st := svc.communityMarketCacheStateFor(topicURL, rawBase)
	st.mu.Lock()
	st.refreshFailedAt = time.Now().Add(-communityMarketRefreshFailCooldown - time.Second)
	st.mu.Unlock()
	items, err = svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "alice/community"), "冷却结束后应重新发现社区插件")
	require.Equal(t, int32(2), topicHits.Load())

	// 2) 官方 registry 与社区同时过期：官方刷新成功（新版本），社区刷新失败（限流）。
	//    旧社区列表必须保留，不能被官方刷新结果覆盖成官方-only。
	officialVersion.Store("1.0.1")
	topicFailing.Store(true)
	svc.market.mu.Lock()
	svc.market.fetched = time.Now().Add(-2 * marketCacheTTL)
	svc.market.mu.Unlock()
	st.mu.Lock()
	st.fetched = time.Now().Add(-2 * communityMarketCacheTTL)
	st.mu.Unlock()

	start := time.Now()
	items, err = svc.Market(context.Background())
	require.NoError(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond, "双缓存过期应立刻返回旧清单")
	off := findMarketItemByID(items, "official")
	require.NotNil(t, off)
	require.Equal(t, "1.0.0", off.Version)
	require.NotNil(t, findMarketItemByID(items, "alice/community"))

	require.Eventually(t, func() bool {
		return !svc.market.isRefreshing()
	}, 2*time.Second, 10*time.Millisecond)
	require.Eventually(t, func() bool {
		st.mu.Lock()
		defer st.mu.Unlock()
		return st.inflight == nil && st.refreshFailed
	}, 2*time.Second, 10*time.Millisecond)

	items, err = svc.Market(context.Background())
	require.NoError(t, err)
	off = findMarketItemByID(items, "official")
	require.NotNil(t, off)
	require.Equal(t, "1.0.1", off.Version, "官方缓存应已刷新到新版本")
	require.NotNil(t, findMarketItemByID(items, "alice/community"), "社区限流刷新失败后旧社区插件不能消失")
	persisted, ok := svc.communityStore.get(topicURL, rawBase)
	require.True(t, ok)
	require.Len(t, persisted.Items, 1)
	require.Equal(t, "alice/community", persisted.Items[0].ID)
}

// 搜索复用同一份社区缓存：Market 后再连续 SearchMarket 不重复请求 GitHub Search API。
func TestSearchMarket_ReusesCommunityCacheWithoutExtraSearchRequests(t *testing.T) {
	var topicHits atomic.Int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`))
		case "/topic":
			topicHits.Add(1)
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	svc := newCommunityCacheTestService(t, ts.Client(), ts.URL+"/registry.json", ts.URL+"/topic", ts.URL+"/raw",
		WithPluginMarketCacheDir(t.TempDir()))

	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "alice/community"))
	require.Equal(t, int32(1), topicHits.Load())

	found, err := svc.SearchMarket(context.Background(), "community")
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(found, "alice/community"))
	_, err = svc.SearchMarket(context.Background(), "alice")
	require.NoError(t, err)
	require.Equal(t, int32(1), topicHits.Load(), "搜索应复用社区缓存，不再额外请求 Search API")

	// 以 SearchMarket 作为首次入口时同样只请求一次社区发现。
	svc2 := newCommunityCacheTestService(t, ts.Client(), ts.URL+"/registry.json", ts.URL+"/topic", ts.URL+"/raw",
		WithPluginMarketCacheDir(t.TempDir()))
	found, err = svc2.SearchMarket(context.Background(), "community")
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(found, "alice/community"))
	require.Equal(t, int32(2), topicHits.Load(), "首次 SearchMarket 只应请求一次 Search API")
}

// 官方源失败立刻返回错误，不等挂起的社区 topic 请求；topic 关闭时完全不请求社区接口。
func TestMarket_OfficialFailureDoesNotWaitTopicAndTopicOffSkipsRequests(t *testing.T) {
	release := make(chan struct{})
	var topicHits atomic.Int32
	var topicCanceled atomic.Int32
	slowTopic := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		topicHits.Add(1)
		select {
		case <-r.Context().Done():
			topicCanceled.Add(1)
		case <-release:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	badOfficial := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer func() {
		close(release)
		slowTopic.Close()
		badOfficial.Close()
	}()

	svc := newCommunityCacheTestService(t, slowTopic.Client(), badOfficial.URL+"/registry.json", slowTopic.URL, slowTopic.URL+"/raw")
	start := time.Now()
	_, err := svc.Market(context.Background())
	require.Error(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond, "官方源失败应立即返回，不等 topic")
	// 官方失败后社区拉取应被立即取消（若已发出请求），不能在后台继续等 topic。
	require.Eventually(t, func() bool {
		return topicHits.Load() == 0 || topicCanceled.Load() >= 1
	}, time.Second, 5*time.Millisecond, "官方源失败后应取消社区拉取")
	require.LessOrEqual(t, topicHits.Load(), int32(1), "官方失败后不应继续重发社区请求")

	// topic 关闭：只走官方 registry，不发起任何社区请求。
	var offHits atomic.Int32
	offSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`))
		case "/topic":
			offHits.Add(1)
			_, _ = w.Write([]byte(`{"items":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer offSrv.Close()
	offSvc := newCommunityCacheTestService(t, offSrv.Client(), offSrv.URL+"/registry.json", "off", offSrv.URL+"/raw")
	items, err := offSvc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "official"))
	time.Sleep(30 * time.Millisecond)
	require.Equal(t, int32(0), offHits.Load(), "topic 关闭时不应发起社区请求")
}

// 社区缓存过期后台刷新进行中时，定位社区新条目应等待刷新结束并命中（与官方 marketCache 同口径）。
func TestLocateMarketTarget_WaitsForCommunityRefresh(t *testing.T) {
	var topicHits atomic.Int32
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"official","name":"Official","version":"1.0.0"}]}`))
		case "/topic":
			n := topicHits.Add(1)
			if n == 1 {
				_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community-a")))
				return
			}
			<-release
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community-b")))
		default:
			http.NotFound(w, r)
		}
	}))
	defer func() {
		unblock()
		ts.Close()
	}()
	svc := newCommunityCacheTestService(t, ts.Client(), ts.URL+"/registry.json", ts.URL+"/topic", ts.URL+"/raw")
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	items, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.NotNil(t, findMarketItemByID(items, "alice/community-a"))
	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	state.fetched = time.Now().Add(-2 * communityMarketCacheTTL)
	state.mu.Unlock()

	type located struct {
		target *MarketItem
		err    error
	}
	done := make(chan located, 1)
	go func() {
		target, lerr := svc.locateMarketTarget(context.Background(), "alice/community-b", "", "")
		done <- located{target: target, err: lerr}
	}()
	select {
	case got := <-done:
		t.Fatalf("社区缓存后台刷新未完成时定位不应提前返回: %+v", got)
	case <-time.After(80 * time.Millisecond):
	}
	require.Eventually(t, func() bool { return topicHits.Load() >= 2 }, time.Second, 5*time.Millisecond)
	unblock()
	select {
	case got := <-done:
		require.NoError(t, got.err)
		require.NotNil(t, got.target)
		require.Equal(t, "alice/community-b", got.target.ID)
	case <-time.After(2 * time.Second):
		t.Fatal("社区缓存后台刷新结束后定位应返回")
	}
	require.Equal(t, int32(2), topicHits.Load())
}

// 冷启动时调用方取消导致的中断不进入失败冷却，下一次正常请求可立即重试成功。
func TestCommunityMarketCache_CallerCancelDoesNotStartCooldown(t *testing.T) {
	var hits atomic.Int32
	hitStarted := make(chan struct{}, 1)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/topic" {
			http.NotFound(w, r)
			return
		}
		n := hits.Add(1)
		if n == 1 {
			hitStarted <- struct{}{}
			<-r.Context().Done()
			return
		}
		_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
	}))
	defer ts.Close()
	client := ts.Client()
	svc := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(t.TempDir())}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	ctx, cancel := context.WithCancel(context.Background())
	type loadRes struct {
		items []MarketItem
		err   error
	}
	done := make(chan loadRes, 1)
	go func() {
		items, err := svc.loadCommunityPlugins(ctx, client, topicURL, "", rawBase)
		done <- loadRes{items: items, err: err}
	}()
	<-hitStarted
	cancel()
	select {
	case res := <-done:
		require.Error(t, res.err)
	case <-time.After(2 * time.Second):
		t.Fatal("取消后冷启动拉取应返回")
	}
	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	require.False(t, state.loaded)
	require.False(t, state.refreshFailed, "调用方取消不应把社区源标成失败冷却")
	require.True(t, state.refreshFailedAt.IsZero())
	state.mu.Unlock()

	items, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "alice/community", items[0].ID)
	require.Equal(t, int32(2), hits.Load())
}

// 冷启动已有其它请求在拉取时，等待中的调用方取消应立刻返回，不必等前面那次拉取结束。
func TestCommunityMarketCache_WaitingCallerCancelReturnsPromptly(t *testing.T) {
	var hits atomic.Int32
	hitStarted := make(chan struct{}, 1)
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/topic" {
			http.NotFound(w, r)
			return
		}
		if hits.Add(1) == 1 {
			hitStarted <- struct{}{}
			<-release
		}
		_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
	}))
	defer func() {
		unblock()
		ts.Close()
	}()
	client := ts.Client()
	svc := &pluginService{marketClient: client, communityStore: newCommunityMarketCacheStore(t.TempDir())}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	firstDone := make(chan error, 1)
	go func() {
		_, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
		firstDone <- err
	}()
	<-hitStarted

	ctx, cancel := context.WithCancel(context.Background())
	secondDone := make(chan error, 1)
	go func() {
		_, err := svc.loadCommunityPlugins(ctx, client, topicURL, "", rawBase)
		secondDone <- err
	}()
	time.Sleep(30 * time.Millisecond)
	start := time.Now()
	cancel()
	select {
	case err := <-secondDone:
		require.ErrorIs(t, err, context.Canceled)
		require.Less(t, time.Since(start), 500*time.Millisecond, "取消等待应立即返回，不等前一次拉取结束")
	case <-time.After(time.Second):
		t.Fatal("等待中的调用取消后未及时返回")
	}

	unblock()
	select {
	case err := <-firstDone:
		require.NoError(t, err)
	case <-time.After(2 * time.Second):
		t.Fatal("首次拉取应在放行后完成")
	}
}

// 社区成功缓存 TTL 应明显长于官方 registry 缓存，才能真正减少 Search API 调用。
func TestCommunityMarketCache_TTLIsLongerThanOfficialMarket(t *testing.T) {
	require.Greater(t, communityMarketCacheTTL, marketCacheTTL)
	require.GreaterOrEqual(t, communityMarketCacheTTL, 30*time.Minute)
}

// 社区仓 registry 拉取退化失败（500/网络错误）时：不能把仓库占位条目当成功结果覆盖 last-known-good。
func TestCommunityMarketCache_DegradedRawKeepsLastKnownGoodAndCoolsDown(t *testing.T) {
	var rawHits atomic.Int32
	var failingRaw atomic.Bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/topic":
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
		case "/raw/alice/community/main/registry.json":
			rawHits.Add(1)
			if failingRaw.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"hello","name":"Hello","version":"1.0.0"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	client := ts.Client()
	storeDir := t.TempDir()
	svc := &pluginService{
		marketClient:   client,
		communityStore: newCommunityMarketCacheStore(storeDir),
	}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	items, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "hello", items[0].ID)

	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	state.fetched = time.Now().Add(-2 * communityMarketCacheTTL)
	state.mu.Unlock()
	failingRaw.Store(true)

	got, err := svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Equal(t, "hello", got[0].ID, "registry 退化失败时应保留旧条目")
	require.Eventually(t, func() bool {
		state.mu.Lock()
		defer state.mu.Unlock()
		return state.inflight == nil && state.refreshFailed && state.loaded
	}, 2*time.Second, 5*time.Millisecond)
	state.mu.Lock()
	cached := cloneMarketItems(state.items)
	state.mu.Unlock()
	require.Len(t, cached, 1)
	require.Equal(t, "hello", cached[0].ID, "退化失败不能用仓库占位覆盖内存缓存")

	persisted, ok := svc.communityStore.get(topicURL, rawBase)
	require.True(t, ok)
	require.Len(t, persisted.Items, 1)
	require.Equal(t, "hello", persisted.Items[0].ID, "退化失败不能覆盖磁盘 last-known-good")

	// 失败冷却期内不重复请求。
	hitsAfterFail := rawHits.Load()
	got, err = svc.loadCommunityPlugins(context.Background(), client, topicURL, "", rawBase)
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Equal(t, "hello", got[0].ID)
	time.Sleep(30 * time.Millisecond)
	require.Equal(t, hitsAfterFail, rawHits.Load())
}

// 冷启动时调用方在 raw registry 拉取阶段取消：必须返回错误，不缓存成功结果、不写盘、不进入失败冷却。
func TestCommunityMarketCache_RawStageCallerCancelDoesNotCacheOrCoolDown(t *testing.T) {
	rawStarted := make(chan struct{})
	var startOnce sync.Once
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/topic":
			_, _ = w.Write([]byte(topicRepoSearchJSON("alice/community")))
		case "/raw/alice/community/main/registry.json":
			startOnce.Do(func() { close(rawStarted) })
			<-r.Context().Done()
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()
	client := ts.Client()
	svc := &pluginService{
		marketClient:   client,
		communityStore: newCommunityMarketCacheStore(t.TempDir()),
	}
	topicURL, rawBase := ts.URL+"/topic", ts.URL+"/raw"

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := svc.loadCommunityPlugins(ctx, client, topicURL, "", rawBase)
		errCh <- err
	}()
	select {
	case <-rawStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("未发出 raw registry 请求")
	}
	cancel()
	select {
	case err := <-errCh:
		require.Error(t, err, "raw 阶段取消必须返回错误而不是空成功结果")
		require.ErrorIs(t, err, context.Canceled)
	case <-time.After(2 * time.Second):
		t.Fatal("取消后 loadCommunityPlugins 未及时返回")
	}
	state := svc.communityMarketCacheStateFor(topicURL, rawBase)
	state.mu.Lock()
	loaded, refreshFailed, inflight := state.loaded, state.refreshFailed, state.inflight
	state.mu.Unlock()
	require.False(t, loaded, "取消不能把结果写成成功缓存")
	require.False(t, refreshFailed, "调用方取消不应进入失败冷却")
	require.Nil(t, inflight)
	_, ok := svc.communityStore.get(topicURL, rawBase)
	require.False(t, ok, "取消不能落盘")
}

// 时钟回拨导致缓存年龄为负时按过期处理；落盘只保留当前 key，文件条目有界。
func TestCommunityMarketCache_ClockRollbackAndBoundedStore(t *testing.T) {
	require.False(t, withinCacheWindow(-time.Minute, communityMarketCacheTTL))
	require.False(t, withinCacheWindow(-time.Minute, communityMarketRefreshFailCooldown))
	store := newCommunityMarketCacheStore(t.TempDir())
	store.put("https://example.test/old-topic", "https://example.test/raw", []MarketItem{{ID: "old"}}, time.Now())
	store.put("https://example.test/new-topic", "https://example.test/raw", []MarketItem{{ID: "new"}}, time.Now())
	root, err := os.ReadFile(store.filePath)
	require.NoError(t, err)
	var disk communityMarketCacheDiskFile
	require.NoError(t, json.Unmarshal(root, &disk))
	require.Len(t, disk.Entries, 1)
	require.Equal(t, "https://example.test/new-topic", disk.Entries[0].TopicURL)
	_, ok := store.get("https://example.test/old-topic", "https://example.test/raw")
	require.False(t, ok)
}
