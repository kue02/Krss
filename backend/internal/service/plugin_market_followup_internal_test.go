package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

// 官方源与 topic 社区仓并行拉取：官方优先、同 id 不覆盖、社区补缺。
func TestFetchMarketRegistryAndTopic_MergesTopicAndPrefersOfficial(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"dup","name":"Dup","version":"1.0.0"},{"id":"official-only","name":"O","version":"1.0.0"}]}`))
		case "/topic":
			_, _ = w.Write([]byte(`{"items":[{"full_name":"alice/community","default_branch":"main","name":"community","html_url":"https://github.com/alice/community"}]}`))
		case "/raw/alice/community/main/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"dup","name":"Dup community","version":"9.9.9"},{"id":"community-only","name":"C","version":"2.0.0"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	svc := &pluginService{marketClient: ts.Client(), marketRawBase: ts.URL + "/raw", topicURL: ts.URL + "/topic"}
	items, err := svc.fetchMarketRegistryAndTopic(context.Background(), ts.Client(), []string{ts.URL + "/registry.json"})
	require.NoError(t, err)
	byID := make(map[string]MarketItem, len(items))
	order := make([]string, 0, len(items))
	for _, it := range items {
		byID[it.ID] = it
		order = append(order, it.ID)
	}
	require.Equal(t, []string{"dup", "official-only", "community-only"}, order)
	require.Equal(t, tierOfficial, byID["dup"].Tier)
	require.Equal(t, "1.0.0", byID["dup"].Version, "同 id 条目官方优先，不被社区条目覆盖")
	require.Equal(t, tierCommunity, byID["community-only"].Tier)
}

// mergeTopicMarketItems 纯合并规则：社区补缺、同 id 跳过、空 id 跳过。
func TestMergeTopicMarketItems(t *testing.T) {
	base := []MarketItem{{ID: "a", Version: "1"}, {ID: "b", Version: "1"}}
	merged := mergeTopicMarketItems(base, []MarketItem{{ID: "b", Version: "9"}, {ID: ""}, {ID: "c", Version: "2"}})
	require.Len(t, merged, 3)
	require.Equal(t, "a", merged[0].ID)
	require.Equal(t, "1", merged[1].Version)
	require.Equal(t, "c", merged[2].ID)
	require.Equal(t, base, mergeTopicMarketItems(base, nil))
}

// 官方源失败时立刻返回错误，不等挂起的 topic 请求。
func TestFetchMarketRegistryAndTopic_OfficialFailureDoesNotWaitTopic(t *testing.T) {
	release := make(chan struct{})
	topicSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		<-release
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer func() {
		close(release)
		topicSrv.Close()
		badSrv.Close()
	}()

	svc := &pluginService{marketClient: topicSrv.Client(), topicURL: topicSrv.URL}
	start := time.Now()
	_, err := svc.fetchMarketRegistryAndTopic(context.Background(), topicSrv.Client(), []string{badSrv.URL + "/registry.json"})
	require.Error(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond, "官方源失败应立即返回，不等 topic")
}

// topic 失败不影响官方清单返回。
func TestFetchMarketRegistryAndTopic_TopicFailureIgnored(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"official-only","name":"O","version":"1.0.0"}]}`))
		case "/topic":
			w.WriteHeader(http.StatusInternalServerError)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	svc := &pluginService{marketClient: ts.Client(), marketRawBase: ts.URL + "/raw", topicURL: ts.URL + "/topic"}
	items, err := svc.fetchMarketRegistryAndTopic(context.Background(), ts.Client(), []string{ts.URL + "/registry.json"})
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "official-only", items[0].ID)
}

// topic 关闭时只返回官方清单，不发起任何 topic 请求。
func TestFetchMarketRegistryAndTopic_TopicDisabled(t *testing.T) {
	var topicHits int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			_, _ = w.Write([]byte(`{"version":1,"plugins":[{"id":"official-only","name":"O","version":"1.0.0"}]}`))
		case "/topic":
			atomic.AddInt32(&topicHits, 1)
			_, _ = w.Write([]byte(`{"items":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	svc := &pluginService{marketClient: ts.Client(), marketRawBase: ts.URL + "/raw", topicURL: "off"}
	items, err := svc.fetchMarketRegistryAndTopic(context.Background(), ts.Client(), []string{ts.URL + "/registry.json"})
	require.NoError(t, err)
	require.Len(t, items, 1)
	time.Sleep(30 * time.Millisecond)
	require.Equal(t, int32(0), atomic.LoadInt32(&topicHits), "topic 关闭时不应发起 topic 请求")
}

// 没有任何市场源时直接报错，并且不先起 topic goroutine 白跑出网。
func TestFetchMarketRegistryAndTopic_NoSourcesDoesNotStartTopic(t *testing.T) {
	var topicHits int32
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		atomic.AddInt32(&topicHits, 1)
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	defer ts.Close()

	svc := &pluginService{marketClient: ts.Client(), topicURL: ts.URL}
	_, err := svc.fetchMarketRegistryAndTopic(context.Background(), ts.Client(), []string{"  "})
	require.Error(t, err)
	time.Sleep(50 * time.Millisecond)
	require.Equal(t, int32(0), atomic.LoadInt32(&topicHits), "没有市场源时不应先发起 topic 请求")
}

// 成员来源后台刷新失败：保留旧成功值，fed 不动；冷却期内不重复打网络；冷却过后可重试成功。
func TestFetchMemberRegistry_RefreshFailureKeepsStale(t *testing.T) {
	var hits int32
	var failing atomic.Bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n := atomic.AddInt32(&hits, 1)
		if failing.Load() {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"version": 1,
			"plugins": []any{map[string]any{
				"id": fmt.Sprintf("p%d", n), "name": "P", "version": "1.0.0",
			}},
		})
	}))
	defer ts.Close()

	baseURL := ts.URL + "/registry.json"
	svc := &pluginService{marketClient: ts.Client()}
	first, err := svc.fetchMemberRegistry(context.Background(), baseURL)
	require.NoError(t, err)
	require.Equal(t, "p1", first[0].ID)

	// 手动过期 + 让远端失败：应返回旧值并在后台刷新失败后保留旧值。
	failing.Store(true)
	svc.memberRegistryMu.Lock()
	e := svc.memberRegistryCache[baseURL]
	e.fetched = time.Now().Add(-2 * time.Hour)
	svc.memberRegistryCache[baseURL] = e
	svc.memberRegistryMu.Unlock()

	got, err := svc.fetchMemberRegistry(context.Background(), baseURL)
	require.NoError(t, err)
	require.Equal(t, "p1", got[0].ID, "过期时应立即返回旧值")
	require.Eventually(t, func() bool {
		svc.memberRegistryMu.Lock()
		defer svc.memberRegistryMu.Unlock()
		cur := svc.memberRegistryCache[baseURL]
		return cur.refreshing == false && cur.refreshFailed && atomic.LoadInt32(&hits) == 2
	}, time.Second, 5*time.Millisecond)

	svc.memberRegistryMu.Lock()
	cur := svc.memberRegistryCache[baseURL]
	require.Equal(t, "p1", cur.items[0].ID, "后台刷新失败不能丢掉旧条目")
	require.False(t, cur.fail)
	require.True(t, cur.fetched.Before(time.Now().Add(-time.Hour)), "失败不能重置 fetched（保持上次成功时间）")
	svc.memberRegistryMu.Unlock()

	// 冷却期内再次过期查询：只返回旧值，不重复打网络。
	got, err = svc.fetchMemberRegistry(context.Background(), baseURL)
	require.NoError(t, err)
	require.Equal(t, "p1", got[0].ID)
	time.Sleep(40 * time.Millisecond)
	require.Equal(t, int32(2), atomic.LoadInt32(&hits), "失败冷却期内不应再重复打网络")

	// 冷却过后恢复后允许再次后台刷新成功。
	svc.memberRegistryMu.Lock()
	cur = svc.memberRegistryCache[baseURL]
	cur.refreshFailedAt = time.Now().Add(-memberRegistryFailTTL)
	svc.memberRegistryCache[baseURL] = cur
	svc.memberRegistryMu.Unlock()
	failing.Store(false)
	got, err = svc.fetchMemberRegistry(context.Background(), baseURL)
	require.NoError(t, err)
	require.Equal(t, "p1", got[0].ID)
	require.Eventually(t, func() bool {
		items, ferr := svc.fetchMemberRegistry(context.Background(), baseURL)
		return ferr == nil && len(items) == 1 && items[0].ID == "p3"
	}, time.Second, 5*time.Millisecond)
	require.Equal(t, int32(3), atomic.LoadInt32(&hits))
}

// 计数版设置 stub：验证清理快速路径不产生任何写操作。
type countingSettingsStub struct {
	*reviewSettingsStub
	sets   int32
	writes int32
}

func (s *countingSettingsStub) Set(ctx context.Context, key, value string) error {
	atomic.AddInt32(&s.sets, 1)
	atomic.AddInt32(&s.writes, 1)
	return s.reviewSettingsStub.Set(ctx, key, value)
}

func (s *countingSettingsStub) SetMany(ctx context.Context, values map[string]string) error {
	atomic.AddInt32(&s.writes, 1)
	return s.reviewSettingsStub.SetMany(ctx, values)
}

func (s *countingSettingsStub) Delete(ctx context.Context, key string) error {
	atomic.AddInt32(&s.writes, 1)
	return s.reviewSettingsStub.Delete(ctx, key)
}

func (s *countingSettingsStub) DeleteByPrefix(ctx context.Context, prefix string) (int64, error) {
	atomic.AddInt32(&s.writes, 1)
	return s.reviewSettingsStub.DeleteByPrefix(ctx, prefix)
}

// 旧默认包清理：无遗留时零写入快速返回；有记录无标记、有标记无记录的组合都能清干净。
func TestCleanupLegacyDefaultBundle(t *testing.T) {
	ctx := context.Background()

	t.Run("无遗留不写设置", func(t *testing.T) {
		st := &countingSettingsStub{reviewSettingsStub: newReviewSettingsStub()}
		svc := &pluginService{settings: st}
		svc.cleanupLegacyDefaultBundle(ctx)
		require.Zero(t, atomic.LoadInt32(&st.writes), "没有旧默认包记录与标记时不应写设置表")
	})

	t.Run("仅有旧记录时移除记录并保留其它包", func(t *testing.T) {
		st := &countingSettingsStub{reviewSettingsStub: newReviewSettingsStub()}
		records := []installedBundleRecord{
			{ID: legacyDefaultBundleID, Name: "旧默认包"},
			{ID: "pack-keep", Name: "保留包"},
		}
		body, err := json.Marshal(records)
		require.NoError(t, err)
		st.data[installedBundlesSettingKey] = model.Setting{Key: installedBundlesSettingKey, Value: string(body)}
		svc := &pluginService{settings: st}
		svc.cleanupLegacyDefaultBundle(ctx)
		left := svc.listInstalledBundleRecords(ctx)
		require.Len(t, left, 1)
		require.Equal(t, "pack-keep", left[0].ID)
		require.Equal(t, int32(1), atomic.LoadInt32(&st.sets))
	})

	t.Run("仅有旧标记时删除标记且不重写记录", func(t *testing.T) {
		st := &countingSettingsStub{reviewSettingsStub: newReviewSettingsStub()}
		st.data[legacyDefaultBundleHandledKey] = model.Setting{Key: legacyDefaultBundleHandledKey, Value: "1"}
		svc := &pluginService{settings: st}
		svc.cleanupLegacyDefaultBundle(ctx)
		got, err := st.Get(ctx, legacyDefaultBundleHandledKey)
		require.NoError(t, err)
		require.Nil(t, got)
		require.Zero(t, atomic.LoadInt32(&st.sets), "没有旧记录时不应重写已安装包列表")
	})

	t.Run("记录和标记都有时一并清理且幂等", func(t *testing.T) {
		st := &countingSettingsStub{reviewSettingsStub: newReviewSettingsStub()}
		body, _ := json.Marshal([]installedBundleRecord{{ID: legacyDefaultBundleID}})
		st.data[installedBundlesSettingKey] = model.Setting{Key: installedBundlesSettingKey, Value: string(body)}
		st.data[legacyDefaultBundleHandledKey] = model.Setting{Key: legacyDefaultBundleHandledKey, Value: "1"}
		svc := &pluginService{settings: st}
		svc.cleanupLegacyDefaultBundle(ctx)
		svc.cleanupLegacyDefaultBundle(ctx)
		require.Empty(t, svc.listInstalledBundleRecords(ctx))
		got, err := st.Get(ctx, legacyDefaultBundleHandledKey)
		require.NoError(t, err)
		require.Nil(t, got)
	})
}

// 服务级验证：Market 缓存过期后立即返回旧清单（不阻塞打开插件页），后台刷新完成后返回新清单。
func TestMarket_ExpiredCacheReturnsFastWhileRefreshing(t *testing.T) {
	var hits int32
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	var slow atomic.Bool
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/registry.json":
			n := atomic.AddInt32(&hits, 1)
			if slow.Load() {
				<-release
			}
			ver := "1.0.0"
			if n > 1 || slow.Load() {
				ver = "2.0.0"
			}
			_, _ = fmt.Fprintf(w, `{"version":1,"plugins":[{"id":"demo","name":"Demo","version":"%s"}]}`, ver)
		default:
			http.NotFound(w, r)
		}
	}))
	defer func() {
		unblock()
		ts.Close()
	}()

	db := testutil.NewTestDB(t)
	settings := newReviewSettingsStub()
	svc := NewPluginService(
		plugin.NewRegistry(),
		repository.NewPluginRepository(db),
		settings,
		WithPluginMarket(ts.URL+"/registry.json", ts.Client()),
		WithPluginTopic("off"),
	).(*pluginService)

	findDemo := func(items []MarketItem) MarketItem {
		for _, it := range items {
			if it.ID == "demo" {
				return it
			}
		}
		return MarketItem{}
	}

	first, err := svc.Market(context.Background())
	require.NoError(t, err)
	require.Equal(t, "1.0.0", findDemo(first).Version)

	// 手动模拟 5 分钟缓存过期，并让下一次远端拉取挂起。
	slow.Store(true)
	svc.market.mu.Lock()
	svc.market.fetched = time.Now().Add(-2 * time.Hour)
	svc.market.mu.Unlock()

	start := time.Now()
	got, err := svc.Market(context.Background())
	elapsed := time.Since(start)
	require.NoError(t, err)
	require.Less(t, elapsed, 500*time.Millisecond, "缓存过期后 Market 应立刻返回旧清单，不等后台刷新")
	require.Equal(t, "1.0.0", findDemo(got).Version)

	// 后台刷新进行中，调用 Market 仍立即返回旧值。
	require.Eventually(t, func() bool { return atomic.LoadInt32(&hits) == 2 }, time.Second, 5*time.Millisecond)
	start = time.Now()
	got, err = svc.Market(context.Background())
	require.NoError(t, err)
	require.Less(t, time.Since(start), 500*time.Millisecond)
	require.Equal(t, "1.0.0", findDemo(got).Version)

	unblock()
	require.Eventually(t, func() bool {
		items, merr := svc.Market(context.Background())
		return merr == nil && findDemo(items).Version == "2.0.0"
	}, 2*time.Second, 10*time.Millisecond, "后台刷新成功后应返回新清单")
	require.Equal(t, int32(2), atomic.LoadInt32(&hits))
}
