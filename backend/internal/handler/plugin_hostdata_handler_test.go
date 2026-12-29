package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/handler"
	"krss/backend/internal/service"
)

// fakeHostDataAPI 嵌入 PluginService 接口（仅类型满足，未实现的方法不会被调用），只覆盖 host 数据四端点。
type fakeHostDataAPI struct {
	service.PluginService
	feedsErr, foldersErr, filtersErr, entriesErr error
	feeds                                        []plugin.HostFeed
	folders                                      []plugin.HostFolder
	filters                                      []plugin.HostFilter
	entries                                      []plugin.HostEntry
	gotPluginID                                  string
	gotQuery                                     plugin.HostEntriesQuery
	entriesCalled                                bool
}

func (f *fakeHostDataAPI) PluginHostFeeds(_ context.Context, pluginID string) ([]plugin.HostFeed, error) {
	f.gotPluginID = pluginID
	return f.feeds, f.feedsErr
}
func (f *fakeHostDataAPI) PluginHostFolders(_ context.Context, pluginID string) ([]plugin.HostFolder, error) {
	f.gotPluginID = pluginID
	return f.folders, f.foldersErr
}
func (f *fakeHostDataAPI) PluginHostFilters(_ context.Context, pluginID string) ([]plugin.HostFilter, error) {
	f.gotPluginID = pluginID
	return f.filters, f.filtersErr
}
func (f *fakeHostDataAPI) PluginHostEntries(_ context.Context, pluginID string, q plugin.HostEntriesQuery) ([]plugin.HostEntry, error) {
	f.gotPluginID = pluginID
	f.gotQuery = q
	f.entriesCalled = true
	return f.entries, f.entriesErr
}

func newHostDataHTTP(fake *fakeHostDataAPI) *echo.Echo {
	e := echo.New()
	handler.NewPluginHandler(fake).RegisterRoutes(e.Group("/api"))
	return e
}

func TestPluginHostDataHandler_ListEndpoints(t *testing.T) {
	fake := &fakeHostDataAPI{
		feeds:   []plugin.HostFeed{{ID: "1", Title: "Feed A"}},
		folders: []plugin.HostFolder{{ID: "2", Name: "Tech"}},
		filters: []plugin.HostFilter{{ID: "3", Name: "Smart", Kind: "view", Enabled: true}},
	}
	e := newHostDataHTTP(fake)

	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/feeds", nil))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "share-links", fake.gotPluginID)
	require.JSONEq(t, `{"feeds":[{"id":"1","title":"Feed A"}]}`, rec.Body.String())

	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/folders", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	require.JSONEq(t, `{"folders":[{"id":"2","name":"Tech"}]}`, rec.Body.String())

	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/filters", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	require.JSONEq(t, `{"filters":[{"id":"3","name":"Smart","kind":"view","enabled":true}]}`, rec.Body.String())

	// 空结果输出 [] 不是 null（插件侧可直接遍历）。
	empty := newHostDataHTTP(&fakeHostDataAPI{})
	rec = httptest.NewRecorder()
	empty.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/x/host/feeds", nil))
	require.JSONEq(t, `{"feeds":[]}`, rec.Body.String())

	// 未知 host 端点不注册路由。
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/nope", nil))
	require.Equal(t, http.StatusNotFound, rec.Code)
}

func TestPluginHostDataHandler_EntriesQueryParsing(t *testing.T) {
	fake := &fakeHostDataAPI{entries: []plugin.HostEntry{{ID: "9", FeedID: "1", Title: "E"}}}
	e := newHostDataHTTP(fake)

	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?feedIds=1,2&feedIds=3&limit=25", nil))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.True(t, fake.entriesCalled)
	require.Equal(t, "share-links", fake.gotPluginID)
	require.Equal(t, []string{"1", "2", "3"}, fake.gotQuery.FeedIDs)
	require.Equal(t, 25, fake.gotQuery.Limit)
	require.Equal(t, "", fake.gotQuery.View)
	require.JSONEq(t, `{"entries":[{"id":"9","feedId":"1","title":"E"}]}`, rec.Body.String())

	fake.gotQuery = plugin.HostEntriesQuery{}
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?view=article&folderId=4&filterId=5", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "article", fake.gotQuery.View)
	require.Equal(t, "4", fake.gotQuery.FolderID)
	require.Equal(t, "5", fake.gotQuery.FilterID)
	require.Empty(t, fake.gotQuery.FeedIDs)
	require.Equal(t, 0, fake.gotQuery.Limit, "未传 limit 由 service 取默认值")

	// 追加查询维度（未读状态三态 / 星标 / 关键词 / 时间区间 / 分页偏移）必须传进 HostEntriesQuery。
	fake.gotQuery = plugin.HostEntriesQuery{}
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?view=article&unread=true&starred=true&q=hello&before=2026-01-02T03:04:05Z&after=2025-01-02T03:04:05Z&offset=20&limit=10", nil))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NotNil(t, fake.gotQuery.UnreadOnly)
	require.True(t, *fake.gotQuery.UnreadOnly)
	require.True(t, fake.gotQuery.StarredOnly)
	require.Equal(t, "hello", fake.gotQuery.Keyword)
	require.Equal(t, "2026-01-02T03:04:05Z", fake.gotQuery.Before)
	require.Equal(t, "2025-01-02T03:04:05Z", fake.gotQuery.After)
	require.Equal(t, 20, fake.gotQuery.Offset)
	require.Equal(t, 10, fake.gotQuery.Limit)

	// unread=false 是显式「只看已读」，不是未设置。
	fake.gotQuery = plugin.HostEntriesQuery{}
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?view=article&unread=false", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	require.NotNil(t, fake.gotQuery.UnreadOnly)
	require.False(t, *fake.gotQuery.UnreadOnly)

	// 非法追加维度：400 且不调 service。
	for _, bad := range []string{"unread=maybe", "starred=yes", "offset=-1", "offset=abc"} {
		fake.entriesCalled = false
		rec = httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?view=article&"+bad, nil))
		require.Equal(t, http.StatusBadRequest, rec.Code, bad)
		require.False(t, fake.entriesCalled, bad)
	}

	// 非法 limit：400 且不调 service。
	fake.entriesCalled = false
	for _, q := range []string{"limit=abc", "limit=0", "limit=-1"} {
		rec = httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/plugins/share-links/host/entries?view=article&"+q, nil))
		require.Equal(t, http.StatusBadRequest, rec.Code, q)
		require.False(t, fake.entriesCalled, q)
	}
}

func TestPluginHostDataHandler_ErrorMapping(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want int
	}{
		{"plugin not found", service.ErrPluginNotFound, http.StatusNotFound},
		{"plugin disabled", service.ErrPluginDisabled, http.StatusForbidden},
		{"permission denied", service.ErrPluginCapabilityNotGranted, http.StatusForbidden},
		{"target not found", service.ErrNotFound, http.StatusNotFound},
		{"invalid query", service.ErrInvalid, http.StatusBadRequest},
		{"recommend unavailable", service.ErrPluginHostDataRecommendUnavailable, http.StatusServiceUnavailable},
		{"host data unavailable", service.ErrPluginHostDataUnavailable, http.StatusServiceUnavailable},
		{"unexpected", errors.New("db exploded"), http.StatusInternalServerError},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := &fakeHostDataAPI{
				feedsErr: tc.err, foldersErr: tc.err, filtersErr: tc.err, entriesErr: tc.err,
			}
			e := newHostDataHTTP(fake)
			for _, target := range []string{
				"/api/plugins/p/host/feeds",
				"/api/plugins/p/host/folders",
				"/api/plugins/p/host/filters",
				"/api/plugins/p/host/entries?view=article",
			} {
				rec := httptest.NewRecorder()
				e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
				require.Equal(t, tc.want, rec.Code, target)
				var body map[string]string
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), target)
				require.NotEmpty(t, body["error"], target)
				require.NotContains(t, body["error"], "db exploded", "内部错误不泄露细节")
			}
		})
	}
}
