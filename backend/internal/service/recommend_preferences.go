package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

const (
	recommendPrefsKey           = "recommend.preferences"
	recommendDefaultDailySource = 5
	recommendMinDailySource     = 1
	recommendMaxDailySource     = 50
	recommendMaxTopicLevels     = 8
	recommendMaxFeedLevels      = 500
	recommendTopicLevelLess     = "less"
	recommendTopicLevelMore     = "more"
	recommendTopicLevelNormal   = "normal"
	recommendFeedLevelLess      = "less"
	recommendFeedLevelMore      = "more"
	recommendFeedLevelNormal    = "normal"
)

var errInvalidRecommendPreferences = fmt.Errorf("%w: recommend preferences", ErrInvalid)

// RecommendPreferences 推荐视图的可调档位（迁移 95 / 设置→推荐）：
//   - topic_levels：画像主题行少看/多看，每个命中条目 −/+0.10；
//   - feed_levels：订阅读少/多看，最终分 ×0.75 / ×1.25（限幅 0.5–1.5）；
//   - 其余为探索槽、新源试用、回访槽、高产源日上限与排序会话稳定时长。
type RecommendPreferences struct {
	TopicLevels         map[string]string `json:"topicLevels"`
	FeedLevels          map[string]string `json:"feedLevels"`
	DailySourceCap      int               `json:"dailySourceCap"`
	ExplorationEnabled  bool              `json:"explorationEnabled"`
	NewSourceEnabled    bool              `json:"newSourceEnabled"`
	RevisitEnabled      bool              `json:"revisitEnabled"`
	SessionStableMinute int               `json:"sessionStableMinutes"`
}

func defaultRecommendPreferences() *RecommendPreferences {
	return &RecommendPreferences{
		TopicLevels:         map[string]string{},
		FeedLevels:          map[string]string{},
		DailySourceCap:      recommendDefaultDailySource,
		ExplorationEnabled:  true,
		NewSourceEnabled:    true,
		RevisitEnabled:      true,
		SessionStableMinute: recommendSessionStableMinutes,
	}
}

func (s *settingsService) GetRecommendPreferences(ctx context.Context) (*RecommendPreferences, error) {
	defaults := defaultRecommendPreferences()
	item, err := s.repo.Get(ctx, recommendPrefsKey)
	if err != nil {
		return nil, err
	}
	if item == nil || strings.TrimSpace(item.Value) == "" {
		return defaults, nil
	}
	stored := *defaults
	if err := json.Unmarshal([]byte(item.Value), &stored); err != nil {
		return defaults, nil
	}
	out, err := sanitizeRecommendPreferences(&stored)
	if err != nil {
		return defaults, nil
	}
	return out, nil
}

func (s *settingsService) SetRecommendPreferences(ctx context.Context, prefs *RecommendPreferences) error {
	if prefs == nil {
		return errInvalidRecommendPreferences
	}
	clean, err := sanitizeRecommendPreferences(prefs)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(clean)
	if err != nil {
		return err
	}
	return s.repo.Set(ctx, recommendPrefsKey, string(raw))
}

func sanitizeRecommendPreferences(in *RecommendPreferences) (*RecommendPreferences, error) {
	out := defaultRecommendPreferences()
	if in == nil {
		return out, nil
	}
	topics := make(map[string]string)
	for rawTopic, rawLevel := range in.TopicLevels {
		topic := strings.TrimSpace(rawTopic)
		if topic == "" || len([]rune(topic)) > 80 {
			return nil, errInvalidRecommendPreferences
		}
		level := strings.ToLower(strings.TrimSpace(rawLevel))
		switch level {
		case "", recommendTopicLevelNormal:
			continue
		case recommendTopicLevelLess, recommendTopicLevelMore:
		default:
			return nil, errInvalidRecommendPreferences
		}
		if len(topics) >= recommendMaxTopicLevels {
			return nil, errInvalidRecommendPreferences
		}
		topics[topic] = level
	}
	out.TopicLevels = topics

	feeds := make(map[string]string)
	for rawFeed, rawLevel := range in.FeedLevels {
		id, err := strconv.ParseInt(strings.TrimSpace(rawFeed), 10, 64)
		if err != nil || id <= 0 {
			return nil, errInvalidRecommendPreferences
		}
		level := strings.ToLower(strings.TrimSpace(rawLevel))
		switch level {
		case "", recommendFeedLevelNormal:
			continue
		case recommendFeedLevelLess, recommendFeedLevelMore:
		default:
			return nil, errInvalidRecommendPreferences
		}
		if len(feeds) >= recommendMaxFeedLevels {
			return nil, errInvalidRecommendPreferences
		}
		feeds[strconv.FormatInt(id, 10)] = level
	}
	out.FeedLevels = feeds

	if in.DailySourceCap == 0 {
		out.DailySourceCap = recommendDefaultDailySource
	} else if in.DailySourceCap < recommendMinDailySource || in.DailySourceCap > recommendMaxDailySource {
		return nil, errInvalidRecommendPreferences
	} else {
		out.DailySourceCap = in.DailySourceCap
	}
	out.ExplorationEnabled = in.ExplorationEnabled
	out.NewSourceEnabled = in.NewSourceEnabled
	out.RevisitEnabled = in.RevisitEnabled
	if in.SessionStableMinute == 0 {
		out.SessionStableMinute = recommendSessionStableMinutes
	} else if in.SessionStableMinute < 1 || in.SessionStableMinute > 240 {
		return nil, errInvalidRecommendPreferences
	} else {
		out.SessionStableMinute = in.SessionStableMinute
	}
	return out, nil
}
