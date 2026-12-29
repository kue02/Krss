package service

import (
	"context"
	"sort"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/pkg/logger"
)

// resolveFeedBadges 询问已启用的通用 FeedBadgeProvider 插件，返回这条订阅命中的 manifest.badges 徽标键
// （"<pluginId>:<badgeId>"）。只接受插件在 manifest.badges 里声明过的 id；返回顺序按插件 id、徽标 id 稳定排序。
// 单个插件出错只记日志并跳过，不影响主流程。
func (s *iconService) resolveFeedBadges(ctx context.Context, feed model.Feed) []string {
	if s.plugins == nil || feed.ID == 0 {
		return nil
	}
	providers := s.plugins.FeedBadgeProviders()
	if len(providers) == 0 {
		return nil
	}
	keys := make([]string, 0)
	seen := make(map[string]struct{})
	for _, np := range providers {
		meta, ok := s.plugins.Meta(np.PluginID)
		if !ok || len(meta.Badges) == 0 {
			continue
		}
		declared := make(map[string]struct{}, len(meta.Badges))
		for _, spec := range meta.Badges {
			declared[spec.ID] = struct{}{}
		}
		pctx, cancel := context.WithTimeout(ctx, providerIconTimeout)
		ids, err := np.Provider.FeedBadges(pctx, feed.BadgeContext())
		cancel()
		if err != nil {
			logger.Debug("feed badge provider failed", "module", "service", "action", "fetch", "resource", "feed_badge", "plugin", np.PluginID, "feed_id", feed.ID, "error", err)
			continue
		}
		for _, id := range ids {
			if _, ok := declared[id]; !ok {
				continue
			}
			key := np.PluginID + ":" + id
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	return keys
}

// updateFeedBadges 解析并持久化这条订阅的通用插件徽标键；只在结果变化时写库。
func (s *iconService) updateFeedBadges(ctx context.Context, feed model.Feed) {
	if s.plugins == nil || s.feeds == nil || feed.ID == 0 {
		return
	}
	// 没有任何声明了 badges 的启用插件时，也把旧的残留键清掉（插件停用/卸载后的清理）。
	hasDeclared := false
	for _, np := range s.plugins.FeedBadgeProviders() {
		if meta, ok := s.plugins.Meta(np.PluginID); ok && len(meta.Badges) > 0 {
			hasDeclared = true
			break
		}
	}
	if !hasDeclared {
		if len(feed.PluginBadges) > 0 {
			if err := s.feeds.UpdatePluginBadges(ctx, feed.ID, nil); err != nil {
				logger.Warn("clear feed plugin badges failed", "module", "service", "action", "update", "resource", "feed_badge", "feed_id", feed.ID, "error", err)
			}
		}
		return
	}
	keys := s.resolveFeedBadges(ctx, feed)
	if equalStringSlices(keys, feed.PluginBadges) {
		return
	}
	if err := s.feeds.UpdatePluginBadges(ctx, feed.ID, keys); err != nil {
		logger.Warn("update feed plugin badges failed", "module", "service", "action", "update", "resource", "feed_badge", "feed_id", feed.ID, "error", err)
	}
}

func equalStringSlices(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
