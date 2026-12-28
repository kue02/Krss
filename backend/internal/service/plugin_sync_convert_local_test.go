package service_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"github.com/stretchr/testify/require"

	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
	"krss/backend/internal/service"
)

const convertPluginID = "fake-sync-source"

type convertFixture struct {
	t          *testing.T
	env        *syncTestEnv
	server     *httptest.Server
	feedURL    string
	entryURL   string
	feedID     int64
	entryID    int64
	folderID   int64
	otherFeed  int64
	refreshHit chan struct{}
	mu         sync.Mutex
	refreshCnt int
}

// newConvertFixture 搭一个非 Miniflux 的通用 sync.source fixture：本地托管 feed + 历史条目 +
// 四条额外字段 + 映射/outbox，本地 RSS 地址由 httptest 提供。
func newConvertFixture(t *testing.T) *convertFixture {
	t.Helper()
	ctx := context.Background()
	f := &convertFixture{t: t, refreshHit: make(chan struct{}, 8)}
	var serverURL string
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/feed.xml" {
			http.NotFound(w, r)
			return
		}
		f.mu.Lock()
		f.refreshCnt++
		f.mu.Unlock()
		select {
		case f.refreshHit <- struct{}{}:
		default:
		}
		w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
		_, _ = fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>本地原订阅</title>
<link>https://site.example</link>
<description>本地描述</description>
<item>
  <guid isPermaLink="false">local-guid-after-convert</guid>
  <title>本地刷新后的标题</title>
  <link>%s/post-1</link>
  <description>正文</description>
</item>
</channel></rss>`, serverURL)
	}))
	t.Cleanup(f.server.Close)
	serverURL = f.server.URL

	env := newSyncTestEnv(t, nil)
	f.env = env
	require.NoError(t, env.settings.Set(ctx, syncProviderKey, `{"kind":"sync.source","pluginId":"`+convertPluginID+`","id":"default"}`))

	f.folderID = testutil.SeedFolder(t, env.db, "技术", nil, "article")
	f.feedURL = serverURL + "/feed.xml"
	f.entryURL = serverURL + "/post-1"

	title := "本地原订阅"
	site := "https://site.example"
	desc := "本地描述"
	icon := "icons/local-original.png"
	etag := `"old-etag"`
	lastMod := "Mon, 01 Jan 2024 00:00:00 GMT"
	f.feedID = testutil.SeedFeed(t, env.db, model.Feed{
		FolderID: &f.folderID, Title: title, URL: f.feedURL, SiteURL: &site, Description: &desc,
		Type: "picture", IconPath: &icon, ETag: &etag, LastModified: &lastMod,
	})
	_, err := env.db.ExecContext(ctx, `UPDATE feeds SET source_type = ?, sync_fields = ? WHERE id = ?`,
		model.FeedSourcePlugin, `{"scraper_rules":"scrape-a","keeplist_rules":"keep-b","blocklist_rules":"block-c","rewrite_rules":"rewrite-d"}`, f.feedID)
	require.NoError(t, err)
	// 本地展示覆盖：自动翻译开启（转换与刷新都必须保留）。
	_, err = env.db.ExecContext(ctx, `UPDATE feeds SET auto_translate = 1, auto_summary = 0, reader_mode = 1, quality_auto_score = 1 WHERE id = ?`, f.feedID)
	require.NoError(t, err)

	entryTitle := "原有历史条目"
	f.entryID = testutil.SeedEntry(t, env.db, model.Entry{
		FeedID: f.feedID, Hash: "legacy-remote-guid-hash", Title: &entryTitle, URL: &f.entryURL,
		Read: true, Starred: true,
	})
	require.NoError(t, env.syncRepo.UpsertFeedLink(ctx, convertPluginID, "remote-1", f.feedID, "2026-01-01T00:00:00Z"))
	require.NoError(t, env.syncRepo.UpsertEntryLink(ctx, convertPluginID, "remote-entry-1", f.entryID, f.feedID, true, true, "2026-01-01T00:00:00Z"))
	ok, err := env.syncRepo.EnqueueOutbox(ctx, convertPluginID, f.entryID, "read", "2026-01-01T00:00:00Z")
	require.NoError(t, err)
	require.True(t, ok)

	// 第二个仍在托管的订阅：用于验证脱离是逐订阅的，不影响其它订阅同步。
	otherURL := "https://other.example/feed.xml"
	otherTitle := "仍在托管的订阅"
	f.otherFeed = testutil.SeedFeed(t, env.db, model.Feed{Title: otherTitle, URL: otherURL})
	_, err = env.db.ExecContext(ctx, `UPDATE feeds SET source_type = ? WHERE id = ?`, model.FeedSourcePlugin, f.otherFeed)
	require.NoError(t, err)
	require.NoError(t, env.syncRepo.UpsertFeedLink(ctx, convertPluginID, "remote-keep", f.otherFeed, "2026-01-01T00:00:00Z"))
	return f
}

func (f *convertFixture) waitLocalRefresh() {
	f.t.Helper()
	select {
	case <-f.refreshHit:
	case <-time.After(3 * time.Second):
		f.t.Fatal("转换后没有触发本地 RSS 刷新")
	}
	require.Eventually(f.t, func() bool {
		entry, err := f.env.entries.GetByID(context.Background(), f.entryID)
		return err == nil && entry.Title != nil && *entry.Title == "本地刷新后的标题"
	}, 3*time.Second, 20*time.Millisecond, "等待本地刷新完成")
}

func (f *convertFixture) count(query string, args ...interface{}) int {
	f.t.Helper()
	var n int
	require.NoError(f.t, f.env.db.QueryRowContext(context.Background(), query, args...).Scan(&n))
	return n
}

func TestSyncSource_ConvertManagedFeedToLocal_DetachesWithoutRemoteCallAndKeepsData(t *testing.T) {
	f := newConvertFixture(t)
	ctx := context.Background()
	env := f.env

	// 转换本身零远端调用：清空此前请求记录后再调用。
	env.plugin.mu.Lock()
	env.plugin.requests = nil
	env.plugin.mu.Unlock()

	updated, err := env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, convertPluginID)
	require.NoError(t, err)
	require.Equal(t, f.feedID, updated.ID)
	require.Equal(t, model.FeedSourceRSS, updated.SourceType)
	require.Empty(t, updated.SyncFields, "四条规则不迁移，syncFields 必须清空")

	// 转换只做本地事务：没有任何插件请求（尤其没有远端 delete/unsubscribe）。
	env.plugin.mu.Lock()
	requests := append([]plugin.SyncRequest(nil), env.plugin.requests...)
	env.plugin.mu.Unlock()
	require.Empty(t, requests, "转换为本地订阅不得访问或取消远端同步源")

	// 本地字段/展示设置/文件夹/标题/siteUrl/描述/类型/图标保留。
	got, err := env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	require.Equal(t, "本地原订阅", got.Title)
	require.Equal(t, f.feedURL, got.URL)
	require.Equal(t, "https://site.example", *got.SiteURL)
	require.Equal(t, "本地描述", *got.Description)
	require.Equal(t, "picture", got.Type)
	require.Equal(t, "icons/local-original.png", *got.IconPath)
	require.Equal(t, f.folderID, *got.FolderID)
	require.NotNil(t, got.AutoTranslate)
	require.True(t, *got.AutoTranslate)
	require.NotNil(t, got.AutoSummary)
	require.False(t, *got.AutoSummary)
	require.NotNil(t, got.ReaderMode)
	require.True(t, *got.ReaderMode)
	require.NotNil(t, got.QualityAutoScore)
	require.True(t, *got.QualityAutoScore)
	require.Nil(t, got.ETag, "条件请求缓存需清空，转换后按原始 RSS 重新抓取")
	require.Nil(t, got.LastModified)

	// 映射/条目映射/outbox 清理 + durable exclusion 写入；事务后无残留。
	link, err := env.syncRepo.GetFeedLinkByFeedID(ctx, f.feedID)
	require.NoError(t, err)
	require.Nil(t, link)
	require.Equal(t, 0, f.count(`SELECT COUNT(*) FROM plugin_sync_entries WHERE feed_id = ?`, f.feedID))
	require.Equal(t, 0, f.count(`SELECT COUNT(*) FROM plugin_sync_outbox WHERE entry_id = ?`, f.entryID))
	detached, err := env.syncRepo.GetDetachedFeedByFeedID(ctx, f.feedID)
	require.NoError(t, err)
	require.NotNil(t, detached)
	require.Equal(t, convertPluginID, detached.PluginID)
	require.Equal(t, "remote-1", detached.RemoteFeedKey)
	// 另一托管订阅未被波及。
	keepLink, err := env.syncRepo.GetFeedLinkByFeedID(ctx, f.otherFeed)
	require.NoError(t, err)
	require.NotNil(t, keepLink)

	// 转换后触发本地刷新：历史条目按 URL 兜底就地升级 hash，不产生重复且保留已读/星标。
	f.waitLocalRefresh()
	entry, err := env.entries.GetByID(ctx, f.entryID)
	require.NoError(t, err)
	require.True(t, entry.Read)
	require.True(t, entry.Starred)
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ?`, f.feedID), "本地刷新不得产生重复条目")
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ? AND url = ?`, f.feedID, f.entryURL))
	entryLink, err := env.syncRepo.GetEntryLink(ctx, convertPluginID, "remote-entry-1")
	require.NoError(t, err)
	require.Nil(t, entryLink, "entry 映射应已清理")
	// 转换后 outbox 不再写回（entry 映射已清，EnqueueOutbox 返回 false）。
	queued, err := env.syncRepo.EnqueueOutbox(ctx, convertPluginID, f.entryID, "star", "2026-01-01T00:00:00Z")
	require.NoError(t, err)
	require.False(t, queued)

	// 幂等：再次转换同一托管订阅（同一插件）仍成功、不新增重复订阅/重复脱离记录。
	again, err := env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, convertPluginID)
	require.NoError(t, err)
	require.Equal(t, f.feedID, again.ID)
	require.Equal(t, model.FeedSourceRSS, again.SourceType)
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM plugin_sync_detached_feeds WHERE feed_id = ?`, f.feedID))
	require.Equal(t, 2, f.count(`SELECT COUNT(*) FROM feeds`), "不得新建重复订阅")
}

func TestSyncSource_ConvertManagedFeedToLocal_RejectsOtherPluginAndLocalFeed(t *testing.T) {
	f := newConvertFixture(t)
	ctx := context.Background()
	env := f.env

	_, err := env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, "other-sync-plugin")
	require.ErrorIs(t, err, service.ErrFeedManagedByOtherPlugin)
	// 失败不留半转换状态：仍归原插件托管、字段/映射/outbox 全在。
	got, gerr := env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, gerr)
	require.Equal(t, model.FeedSourcePlugin, got.SourceType)
	require.Len(t, got.SyncFields, 4)
	link, lerr := env.syncRepo.GetFeedLinkByFeedID(ctx, f.feedID)
	require.NoError(t, lerr)
	require.NotNil(t, link)
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM plugin_sync_entries WHERE feed_id = ?`, f.feedID))
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM plugin_sync_outbox WHERE entry_id = ?`, f.entryID))

	// 普通本地订阅（从未被托管）拒绝转换。
	localID := testutil.SeedFeed(t, env.db, model.Feed{Title: "本地 RSS", URL: "https://local.example/feed.xml"})
	_, err = env.svc.ConvertManagedFeedToLocal(ctx, localID, convertPluginID)
	require.ErrorIs(t, err, service.ErrFeedNotManaged)
	// 不存在的订阅返回 ErrNotFound。
	_, err = env.svc.ConvertManagedFeedToLocal(ctx, 999999, convertPluginID)
	require.ErrorIs(t, err, service.ErrNotFound)
}

func TestSyncSource_ConvertManagedFeedToLocal_NextSyncDoesNotReattachOrDelete(t *testing.T) {
	f := newConvertFixture(t)
	ctx := context.Background()
	env := f.env

	_, err := env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, convertPluginID)
	require.NoError(t, err)
	f.waitLocalRefresh()
	// 记录本地转换后的快照（URL 被改成远端新 URL 也不得被 apply）。
	before, err := env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	entryCountBefore := f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ?`, f.feedID)

	pullWith := func(pull plugin.SyncPullResult) {
		env.plugin.setHandler(func(_ context.Context, _ plugin.SyncRequest) (plugin.SyncResponse, error) {
			return syncResp(pull), nil
		})
		_, err := env.svc.SyncIfConfigured(ctx)
		require.NoError(t, err)
	}
	assertConvertedLocal := func(expectedFeedCount int) {
		t.Helper()
		got, gerr := env.feeds.GetByID(ctx, f.feedID)
		require.NoError(t, gerr)
		require.Equal(t, model.FeedSourceRSS, got.SourceType)
		require.Empty(t, got.SyncFields)
		require.Equal(t, before.URL, got.URL)
		require.Equal(t, before.Title, got.Title)
		require.Equal(t, expectedFeedCount, f.count(`SELECT COUNT(*) FROM feeds`), "不得因远端订阅产生重复本地订阅")
		require.Equal(t, 0, f.count(`SELECT COUNT(*) FROM plugin_sync_feeds WHERE feed_id = ?`, f.feedID))
		require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM plugin_sync_detached_feeds WHERE feed_id = ?`, f.feedID))
	}
	syncBoth := func(remoteFeed plugin.SyncFeed, entries []plugin.SyncEntry) plugin.SyncPullResult {
		keepURL := "https://other.example/feed.xml"
		keepTitle := "仍在托管的订阅-远端改名"
		feeds := []plugin.SyncFeed{remoteFeed, {Key: "remote-keep", URL: keepURL, Title: keepTitle}}
		return plugin.SyncPullResult{ReplaceFeeds: true, Feeds: feeds, Entries: entries, Done: true}
	}

	// 1) 同 remote key、同 URL 再次拉到 + 远端改标题/字段/URL + 带新条目：忽略该 key，不 apply、不入库；
	//    另一条仍在托管的订阅照常更新/入库。
	pullWith(syncBoth(plugin.SyncFeed{
		Key: "remote-1", URL: "https://changed.example/feed.xml", Title: "远端改名", Fields: map[string]string{"scraper_rules": "new"},
	}, []plugin.SyncEntry{
		{Key: "remote-entry-new", FeedKey: "remote-1", URL: "https://changed.example/new", Title: "不应入库"},
		{Key: "keep-entry-new", FeedKey: "remote-keep", URL: "https://other.example/new", Title: "托管订阅新条目"},
	}))
	assertConvertedLocal(2)
	require.Equal(t, entryCountBefore, f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ?`, f.feedID), "已脱离订阅的远端条目不得入库")
	require.Equal(t, 0, f.count(`SELECT COUNT(*) FROM plugin_sync_entries WHERE feed_id = ?`, f.feedID))
	keep, err := env.feeds.GetByID(ctx, f.otherFeed)
	require.NoError(t, err)
	require.Equal(t, "仍在托管的订阅-远端改名", keep.Title)
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ?`, f.otherFeed), "其它托管订阅仍应正常同步")
	st, err := env.svc.Status(ctx)
	require.NoError(t, err)
	require.Empty(t, st.LastWarning, "已脱离订阅的条目/对账应静默跳过，不产生异常 warning")

	// 2) 同 URL 的新 remote key：不得接管已转换的本地订阅（按冲突跳过）。
	pullWith(plugin.SyncPullResult{
		ReplaceFeeds: true,
		Feeds: []plugin.SyncFeed{
			{Key: "remote-2-new-key", URL: before.URL, Title: "同 URL 新 key"},
			{Key: "remote-keep", URL: "https://other.example/feed.xml", Title: "仍在托管的订阅-远端改名"},
		},
		Done: true,
	})
	assertConvertedLocal(2)
	st, err = env.svc.Status(ctx)
	require.NoError(t, err)
	require.Contains(t, st.LastWarning, "已脱离同步源")
	require.Equal(t, 1, f.count(`SELECT COUNT(*) FROM feeds WHERE url = ?`, before.URL))

	// 3) 远端修改字段（同 key，标题/字段/分类变化）：仍忽略，本地字段原样保留。
	pullWith(syncBoth(plugin.SyncFeed{
		Key: "remote-1", URL: before.URL, Title: "再次改名", Folder: "远端新分类",
		Fields: map[string]string{"keeplist_rules": "keep-new", "blocklist_rules": "block-new"},
	}, nil))
	assertConvertedLocal(2)

	// 4) 远端删除该订阅（ReplaceFeeds=true 且远端没有它）：已转换的本地订阅不得被删除；
	//    仍在托管的订阅（远端也缺失）按原语义被清理。
	pullWith(plugin.SyncPullResult{ReplaceFeeds: true, Feeds: nil, Done: true})
	assertConvertedLocal(1)
	require.Equal(t, entryCountBefore, f.count(`SELECT COUNT(*) FROM entries WHERE feed_id = ?`, f.feedID))
	_, err = env.feeds.GetByID(ctx, f.otherFeed)
	require.ErrorIs(t, err, sql.ErrNoRows, "未脱离的远端缺失订阅仍按原逻辑删除")

	// 5) 同步源状态/统计仍正常，且不再把已脱离订阅计入映射。
	st, err = env.svc.Status(ctx)
	require.NoError(t, err)
	require.Equal(t, 0, st.PendingChanges)
}

func TestSyncSource_ConvertManagedFeedToLocal_WaitsForRunningSyncAndBlocksNewSync(t *testing.T) {
	f := newConvertFixture(t)
	ctx := context.Background()
	env := f.env

	entered := make(chan struct{})
	release := make(chan struct{})
	var pulled atomic.Int32
	env.plugin.setHandler(func(_ context.Context, req plugin.SyncRequest) (plugin.SyncResponse, error) {
		if req.Op == plugin.SyncOpPull {
			if pulled.Add(1) == 1 {
				close(entered)
				<-release
			}
		}
		return syncResp(plugin.SyncPullResult{
			ReplaceFeeds: true,
			Feeds: []plugin.SyncFeed{
				{Key: "remote-1", URL: f.feedURL, Title: "同步中标题"},
				{Key: "remote-keep", URL: "https://other.example/feed.xml", Title: "仍在托管"},
			},
			Done: true,
		}), nil
	})

	started, err := env.svc.TriggerSync(ctx)
	require.NoError(t, err)
	require.True(t, started)
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("同步未进入 pull")
	}

	convertDone := make(chan error, 1)
	go func() {
		_, cerr := env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, convertPluginID)
		convertDone <- cerr
	}()

	// 同步仍在跑：转换必须等待，期间订阅仍是插件托管，新的同步触发被单飞拒绝。
	select {
	case cerr := <-convertDone:
		t.Fatalf("同步运行中转换不应提前完成: %v", cerr)
	case <-time.After(150 * time.Millisecond):
	}
	got, err := env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	require.Equal(t, model.FeedSourcePlugin, got.SourceType)
	startedAgain, err := env.svc.TriggerSync(ctx)
	require.NoError(t, err)
	require.False(t, startedAgain)

	close(release)
	select {
	case cerr := <-convertDone:
		require.NoError(t, cerr)
	case <-time.After(3 * time.Second):
		t.Fatal("同步结束后转换未完成")
	}
	got, err = env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	require.Equal(t, model.FeedSourceRSS, got.SourceType)
	require.Empty(t, got.SyncFields)
	f.waitLocalRefresh()
	// 同步期间插件的 pull 已经完成，转换没有发出任何额外的远端写操作（没有 delete/unsubscribe）。
	env.plugin.mu.Lock()
	for _, req := range env.plugin.requests {
		require.NotEqual(t, plugin.SyncOpFeedDelete, req.Op, "转换不得取消远端订阅")
	}
	env.plugin.mu.Unlock()
}

func TestSyncSource_ConvertManagedFeedToLocal_RejectsStaleOrWrongOwnerRepositoryState(t *testing.T) {
	f := newConvertFixture(t)
	ctx := context.Background()
	env := f.env
	// 绕过服务层预检直接验证仓储事务归属校验：失败必须整体回滚（无半转换状态）。
	err := env.syncRepo.DetachFeedToLocal(ctx, "other-plugin", f.feedID, "2026-01-01T00:00:00Z")
	require.True(t, errors.Is(err, repository.ErrSyncFeedOwnershipMismatch))
	got, gerr := env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, gerr)
	require.Equal(t, model.FeedSourcePlugin, got.SourceType)
	link, lerr := env.syncRepo.GetFeedLinkByFeedID(ctx, f.feedID)
	require.NoError(t, lerr)
	require.NotNil(t, link)

	// 映射已不存在时转换返回 ErrFeedNotManaged，且不改订阅。
	require.NoError(t, env.syncRepo.DeleteFeedLink(ctx, convertPluginID, "remote-1"))
	_, err = env.svc.ConvertManagedFeedToLocal(ctx, f.feedID, convertPluginID)
	require.ErrorIs(t, err, service.ErrFeedNotManaged)
	got, err = env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	require.Equal(t, model.FeedSourcePlugin, got.SourceType)

	// 防脏映射：若脱离记录存在但映射表意外残留，下一次 pull 时 activeFeedLinks 清掉残留映射并忽略 key，
	// 不会重新 apply / 接管，也不会删除本地订阅。
	_, err = env.db.ExecContext(ctx, `UPDATE feeds SET source_type = ?, sync_fields = '{}' WHERE id = ?`, model.FeedSourceRSS, f.feedID)
	require.NoError(t, err)
	_, err = env.db.ExecContext(ctx, `INSERT INTO plugin_sync_detached_feeds (plugin_id, remote_feed_key, feed_id, detached_at) VALUES (?, ?, ?, ?)`, convertPluginID, "remote-1", f.feedID, "2026-01-01T00:00:00Z")
	require.NoError(t, err)
	require.NoError(t, env.syncRepo.UpsertFeedLink(ctx, convertPluginID, "remote-1", f.feedID, "2026-01-01T00:00:00Z"))
	env.plugin.setHandler(func(_ context.Context, _ plugin.SyncRequest) (plugin.SyncResponse, error) {
		return syncResp(plugin.SyncPullResult{
			ReplaceFeeds: true,
			Feeds:        []plugin.SyncFeed{{Key: "remote-1", URL: f.feedURL, Title: "脏映射回归"}},
			Done:         true,
		}), nil
	})
	_, err = env.svc.SyncIfConfigured(ctx)
	require.NoError(t, err)
	got, err = env.feeds.GetByID(ctx, f.feedID)
	require.NoError(t, err)
	require.Equal(t, model.FeedSourceRSS, got.SourceType)
	require.Equal(t, "本地原订阅", got.Title)
	require.Equal(t, 0, f.count(`SELECT COUNT(*) FROM plugin_sync_feeds WHERE feed_id = ?`, f.feedID))
}
