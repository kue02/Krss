package service

import (
	"math"
	"strings"
	"time"

	"krss/backend/internal/repository"
)

// 推荐统一策略常量 —— 同一语义只在这里定义一次，打分 / 画像 / 诊断 / 影子规则都引用这一份。
const (
	// 长停留统一口径：样本 ≥20 取 P75，不足退回 30s，最低 3s（画像与推荐共用）。
	recommendLongDwellMinMs       = int64(3000)
	recommendLongDwellMinSamples  = 20
	recommendLongDwellFallbackMs  = int64(30000)
	recommendOriginDwellWindow    = 30 * 24 * time.Hour
	recommendSourceWindow         = 30 * 24 * time.Hour
	recommendRecentFeedbackWindow = 7 * 24 * time.Hour
	recommendStrongNegativeCap    = 0.25
	recommendAuthorWeightLess     = 0.75
	recommendAuthorWeightMore     = 1.25
	recommendMultiplierMin        = 0.5
	recommendMultiplierMax        = 1.5
	recommendFeedDecay            = 0.8
	recommendAuthorDecay          = 0.85
	recommendTopNAuthorCap        = 3
	recommendFallbackTagMaxWeight = 0.12
	recommendEngagedWeight        = 0.5
	recommendInterestMixBlock     = 10

	interestBucketFamiliar    = "familiar"
	interestBucketAdjacent    = "adjacent"
	interestBucketChallenging = "challenging"
	interestBucketUnfamiliar  = "unfamiliar"
)

// interestMixPattern 每 10 条目标配比：6 熟悉 / 2 相邻 / 1 挑战 / 1 陌生（替代原低占比分类探索槽）。
var interestMixPattern = [recommendInterestMixBlock]string{
	interestBucketFamiliar, interestBucketFamiliar, interestBucketAdjacent, interestBucketFamiliar, interestBucketChallenging,
	interestBucketFamiliar, interestBucketAdjacent, interestBucketFamiliar, interestBucketUnfamiliar, interestBucketFamiliar,
}

// ScoreTraceItem 一次打分拆解（诊断与画像校准共用；不参与持久化）。
type ScoreTraceItem struct {
	Key        string  `json:"key"`
	Label      string  `json:"label"`
	Delta      float64 `json:"delta,omitempty"`
	Multiplier float64 `json:"multiplier,omitempty"`
}

// RecommendDiagnostic 单条推荐诊断信息（列表响应内部/诊断接口共用）。
type RecommendDiagnostic struct {
	EntryID                int64             `json:"entryId"`
	Score                  float64           `json:"score"`
	Source                 float64           `json:"source"`
	Reasons                []RecommendReason `json:"reasons,omitempty"`
	Trace                  []ScoreTraceItem  `json:"trace,omitempty"`
	InterestBucket         string            `json:"interestBucket,omitempty"`
	Slot                   string            `json:"slot,omitempty"`
	StrongNegativeOverride bool              `json:"strongNegativeOverride,omitempty"`
}

// LongDwellThreshold 统一长停留阈值：样本数不足 20 用 30s，否则取 P75，最低 3s。
func LongDwellThreshold(sampleCount int, p75Ms float64) int64 {
	if sampleCount < recommendLongDwellMinSamples {
		return recommendLongDwellFallbackMs
	}
	threshold := int64(math.Round(p75Ms))
	if threshold < recommendLongDwellMinMs {
		return recommendLongDwellMinMs
	}
	return threshold
}

// buildInterestAffinity 把历史显式反馈转成兴趣桶分类数据（空/错误时返回空结构，不阻断推荐）。
func buildInterestAffinity(raw repository.InterestAffinity) repository.InterestAffinity {
	out := repository.InterestAffinity{
		PositiveTags:       make(map[int64]int, len(raw.PositiveTags)),
		NegativeTags:       make(map[int64]int, len(raw.NegativeTags)),
		PositiveCategories: make(map[string]bool, len(raw.PositiveCategories)),
		PositiveFeeds:      make(map[int64]bool, len(raw.PositiveFeeds)),
	}
	for id, weight := range raw.PositiveTags {
		if id > 0 && weight > 0 {
			out.PositiveTags[id] = weight
		}
	}
	for id, weight := range raw.NegativeTags {
		if id > 0 && weight > 0 {
			out.NegativeTags[id] = weight
		}
	}
	for category := range raw.PositiveCategories {
		if key := strings.TrimSpace(category); key != "" {
			out.PositiveCategories[key] = true
		}
	}
	for id := range raw.PositiveFeeds {
		if id > 0 {
			out.PositiveFeeds[id] = true
		}
	}
	return out
}

// classifyInterestBucket 按统一优先级分桶：熟悉 > 相邻 > 挑战 > 陌生。
// 负向标签（历史负反馈或 less 偏好）不进入非熟悉桶，只按正常分数排序。
func classifyInterestBucket(tagIDs []int64, feedID int64, category string, qualityScored bool, tagPref string, affinity repository.InterestAffinity, negativeTag bool) string {
	if negativeTag || tagPref == tagPrefLess {
		return interestBucketUnfamiliar
	}
	for _, id := range tagIDs {
		if affinity.PositiveTags[id] > 0 {
			return interestBucketFamiliar
		}
	}
	if affinity.PositiveFeeds[feedID] {
		return interestBucketAdjacent
	}
	if category != "" && affinity.PositiveCategories[category] {
		return interestBucketAdjacent
	}
	if qualityScored && category != "" && len(tagIDs) > 0 {
		return interestBucketChallenging
	}
	return interestBucketUnfamiliar
}

// fallbackTagOverlap 无模型冷启动（空画像 / 无 AI 判定）时，用历史显式正反馈标签重叠加权；负向标签不叠正分。
func fallbackTagOverlap(tagIDs []int64, affinity repository.InterestAffinity, tagPref string) float64 {
	if tagPref == tagPrefLess || tagPref == tagPrefIgnore {
		return 0
	}
	positive := 0
	negative := 0
	for _, id := range tagIDs {
		positive += affinity.PositiveTags[id]
		negative += affinity.NegativeTags[id]
	}
	if positive <= 0 || positive <= negative {
		return 0
	}
	// 两个正反馈权重即封顶，避免少数标签在冷启动时压过质量/新鲜度。
	overlap := math.Min(1, float64(positive)/2.0)
	return recommendFallbackTagMaxWeight * overlap
}

func matchesDislikeOverride(feedID int64, author string, tagIDs []int64, override repository.DislikeOverride) bool {
	if override.FeedIDs[feedID] {
		return true
	}
	if authorKey := repository.NormalizeAuthorKey(author); authorKey != "" && override.Authors[authorKey] {
		return true
	}
	for _, id := range tagIDs {
		if override.TagIDs[id] {
			return true
		}
	}
	return false
}

func calcAuthorWeight(level string) (float64, string) {
	switch level {
	case recommendAuthorLevelMore:
		return recommendAuthorWeightMore, "常看作者"
	case recommendAuthorLevelLess:
		return recommendAuthorWeightLess, "少看作者"
	default:
		return 1, ""
	}
}

func calcFeedWeight(level string) (float64, string) {
	switch level {
	case recommendFeedLevelMore:
		return 1.25, "常看订阅"
	case recommendFeedLevelLess:
		return 0.75, "少看订阅"
	default:
		return 1, ""
	}
}

func sanitizeScoreTrace(trace []ScoreTraceItem) []ScoreTraceItem {
	out := make([]ScoreTraceItem, 0, len(trace))
	for _, item := range trace {
		if item.Key == "" {
			continue
		}
		out = append(out, item)
	}
	return out
}
