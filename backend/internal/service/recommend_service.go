package service

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
)

// 推荐视图 v1 · 候选与多样性边界（设计稿 §2.1 / §2.3）。
const (
	recommendCandidateWindow  = 7 * 24 * time.Hour
	recommendStatsWindow      = 30 * 24 * time.Hour
	recommendCandidateLimit   = 500
	recommendDiversityTopN    = 20
	recommendDiversityPerFeed = 5
	recommendListDfltLimit    = 50
	recommendListMaxLimit     = 100
)

// 打分权重（设计稿 §2.2）：集中一处，前后端不要另造数字。
const (
	recommendFreshnessDecayHours = 36
	recommendFreshnessWeight     = 0.18
	recommendSourceWeight        = 0.18
	recommendStateWeight         = 0.04
	recommendWantWeight          = 0.40
	recommendSkipWeight          = 0.15
	recommendNegSkipThreshold    = 0.62
	recommendNegWeight           = 0.45
	recommendNoJudgmentFreshness = 0.55
	recommendSourceRawDivisor    = 20
	recommendSourceClearDivisor  = 10
	recommendSourcePosThreshold  = 0.05
	recommendSourceNegThreshold  = -0.05
)

// 来源分每类反馈的系数（§2.2 来源分 + 感兴趣/不感兴趣变更）。
const (
	recommendPerStarred       = 6
	recommendPerReadCompleted = 4
	recommendPerInterested    = 4
	recommendPerMuted         = -3.5
	recommendPerNotInterested = -6
	recommendPerFolded        = -1.5
)

// RecommendReason 单条推荐理由：type 取 interest/source/freshness/feedback/fallback；
// impact 取 positive/negative/neutral。
type RecommendReason struct {
	Type   string `json:"type"`
	Label  string `json:"label"`
	Impact string `json:"impact"`
}

// RecommendReadFilter 推荐视图阅读状态过滤：未读候选 / 已读历史 / 未读+已读合并。
type RecommendReadFilter string

const (
	RecommendReadFilterUnread RecommendReadFilter = "unread"
	RecommendReadFilterRead   RecommendReadFilter = "read"
	RecommendReadFilterAll    RecommendReadFilter = "all"
)

// ParseRecommendReadFilter 解析 query 参数 readFilter；空值按未读处理。
func ParseRecommendReadFilter(raw string) (RecommendReadFilter, bool) {
	switch strings.TrimSpace(raw) {
	case "", string(RecommendReadFilterUnread):
		return RecommendReadFilterUnread, true
	case string(RecommendReadFilterRead):
		return RecommendReadFilterRead, true
	case string(RecommendReadFilterAll):
		return RecommendReadFilterAll, true
	default:
		return RecommendReadFilterUnread, false
	}
}

// RecommendResult 推荐列表结果：entries 已分页，reasons 按 entryID 挂载；
// Total 为当前过滤下的条目总数，CandidateTotal 为未读候选总数（切换器角标 / 未读数口径）；
// ProfileEmpty/Basic 为画像空时的基础排序标记。
type RecommendResult struct {
	Entries        []model.Entry
	Reasons        map[int64][]RecommendReason
	Decided        int
	Total          int
	CandidateTotal int
	ProfileEmpty   bool
	Basic          bool
}

// recommendEntryRepository 推荐服务对条目仓储的窄接口。
type recommendEntryRepository interface {
	ListRecommendedCandidates(ctx context.Context, since time.Time, limit int) ([]repository.RecommendedCandidate, error)
	ListRecommendedReadEntries(ctx context.Context, since time.Time, limit int) ([]repository.RecommendedCandidate, error)
	FeedFeedbackStats(ctx context.Context, since time.Time) (map[int64]repository.FeedFeedbackStat, error)
}

// recommendDecisionRepository 推荐服务对判定仓储的窄接口。
type recommendDecisionRepository interface {
	GetByEntryIDs(ctx context.Context, ids []int64) (map[int64]model.EntryAIDecision, error)
}

// recommendProfileSource 推荐服务对画像设置的窄接口。
type recommendProfileSource interface {
	GetReadingProfile(ctx context.Context) (*ReadingProfile, error)
}

// RecommendService 推荐视图 v1：候选过滤 → 打分 → 多样性 rerank → 理由生成。
type RecommendService interface {
	ListRecommended(ctx context.Context, limit, offset int, filter RecommendReadFilter) (*RecommendResult, error)
	CountRecommended(ctx context.Context, filter RecommendReadFilter) (int, error)
}

type recommendService struct {
	entries   recommendEntryRepository
	decisions recommendDecisionRepository
	profiles  recommendProfileSource
	now       func() time.Time
}

// NewRecommendService 建推荐服务；依赖都用窄接口，便于黑盒单测替身。
func NewRecommendService(entries recommendEntryRepository, decisions recommendDecisionRepository, profiles recommendProfileSource) RecommendService {
	return &recommendService{entries: entries, decisions: decisions, profiles: profiles, now: time.Now}
}

// scoredEntry 打分过程中的中间结构。
type scoredEntry struct {
	cand        repository.RecommendedCandidate
	score       float64
	source      float64
	hasDecision bool
	decision    model.EntryAIDecision
}

// ListRecommended 按阅读状态过滤取条目 → 打分 → 排序 → 多样性 rerank → 分页。
func (s *recommendService) ListRecommended(ctx context.Context, limit, offset int, filter RecommendReadFilter) (*RecommendResult, error) {
	if limit <= 0 {
		limit = recommendListDfltLimit
	}
	if limit > recommendListMaxLimit {
		limit = recommendListMaxLimit
	}
	if offset < 0 {
		offset = 0
	}
	now := s.now()
	since := now.Add(-recommendCandidateWindow)

	profile, err := s.profiles.GetReadingProfile(ctx)
	if err != nil {
		return nil, err
	}
	profileEmpty := profile.IsEmpty()
	// 画像为空且无 learned：强制基础排序公式（§2.2）。
	basic := profileEmpty
	profileHash := HashReadingProfile(profile)

	candidates, err := s.entries.ListRecommendedCandidates(ctx, since, recommendCandidateLimit)
	if err != nil {
		return nil, err
	}
	candidateTotal := len(candidates)

	var listed []repository.RecommendedCandidate
	switch filter {
	case RecommendReadFilterRead:
		readEntries, readErr := s.entries.ListRecommendedReadEntries(ctx, since, recommendCandidateLimit)
		if readErr != nil {
			return nil, readErr
		}
		listed = readEntries
	case RecommendReadFilterAll:
		readEntries, readErr := s.entries.ListRecommendedReadEntries(ctx, since, recommendCandidateLimit)
		if readErr != nil {
			return nil, readErr
		}
		listed = mergeRecommendCandidates(candidates, readEntries)
	default:
		listed = candidates
	}

	stats, err := s.entries.FeedFeedbackStats(ctx, now.Add(-recommendStatsWindow))
	if err != nil {
		return nil, err
	}

	ids := make([]int64, len(listed))
	for i, cand := range listed {
		ids[i] = cand.Entry.ID
	}
	decisionMap, err := s.decisions.GetByEntryIDs(ctx, ids)
	if err != nil {
		return nil, err
	}

	scored := make([]scoredEntry, 0, len(listed))
	decided := 0
	for _, cand := range listed {
		d, hasDecision := decisionMap[cand.Entry.ID]
		// 自动画像重新生成后旧 hash 的判定视为过期：回退基础排序，并让 Decided 反映当前画像已判数。
		if hasDecision && d.ProfileHash != profileHash {
			hasDecision = false
		}
		if hasDecision {
			decided++
		}
		stat := stats[cand.Entry.FeedID]
		source := sourceScore(stat)
		score := s.scoreEntry(cand.Entry, d, hasDecision, source, now, basic)
		scored = append(scored, scoredEntry{
			cand:        cand,
			score:       score,
			source:      source,
			hasDecision: hasDecision,
			decision:    d,
		})
	}

	sort.Slice(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return publishedAt(scored[i].cand.Entry).After(publishedAt(scored[j].cand.Entry))
	})

	scored = diversifyRecommend(scored)

	total := len(scored)
	var page []scoredEntry
	if offset < total {
		page = scored[offset:]
		if len(page) > limit {
			page = page[:limit]
		}
	}

	entries := make([]model.Entry, len(page))
	reasons := make(map[int64][]RecommendReason, len(page))
	for i, se := range page {
		entries[i] = se.cand.Entry
		reasons[se.cand.Entry.ID] = buildRecommendReasons(se, stats[se.cand.Entry.FeedID], now)
	}

	return &RecommendResult{
		Entries:        entries,
		Reasons:        reasons,
		Decided:        decided,
		Total:          total,
		CandidateTotal: candidateTotal,
		ProfileEmpty:   profileEmpty,
		Basic:          basic,
	}, nil
}

// CountRecommended 返回当前过滤下的条目总数（切换器角标用；不传过滤=未读候选）；不打分、不 rerank。
func (s *recommendService) CountRecommended(ctx context.Context, filter RecommendReadFilter) (int, error) {
	now := s.now()
	since := now.Add(-recommendCandidateWindow)
	candidates, err := s.entries.ListRecommendedCandidates(ctx, since, recommendCandidateLimit)
	if err != nil {
		return 0, err
	}
	if filter == RecommendReadFilterUnread || filter == "" {
		return len(candidates), nil
	}
	readEntries, err := s.entries.ListRecommendedReadEntries(ctx, since, recommendCandidateLimit)
	if err != nil {
		return 0, err
	}
	if filter == RecommendReadFilterRead {
		return len(readEntries), nil
	}
	return len(mergeRecommendCandidates(candidates, readEntries)), nil
}

// mergeRecommendCandidates 合并未读候选与已读条目，按条目 ID 去重并保持输入顺序。
func mergeRecommendCandidates(unread, read []repository.RecommendedCandidate) []repository.RecommendedCandidate {
	out := make([]repository.RecommendedCandidate, 0, len(unread)+len(read))
	seen := make(map[int64]struct{}, len(unread)+len(read))
	for _, group := range [][]repository.RecommendedCandidate{unread, read} {
		for _, cand := range group {
			if _, ok := seen[cand.Entry.ID]; ok {
				continue
			}
			seen[cand.Entry.ID] = struct{}{}
			out = append(out, cand)
		}
	}
	return out
}

// scoreEntry 单条打分（§2.2）：画像空走基础公式；有判定走判定公式；无判定走无判定公式。
func (s *recommendService) scoreEntry(entry model.Entry, d model.EntryAIDecision, hasDecision bool, source float64, now time.Time, basic bool) float64 {
	ageHours := recommendAgeHours(entry, now)
	freshness := math.Exp(-ageHours/recommendFreshnessDecayHours) * recommendFreshnessWeight
	state := 0.0
	if entry.Starred {
		state = recommendStateWeight
	}

	if basic {
		return clamp01(recommendNoJudgmentFreshness*math.Exp(-ageHours/recommendFreshnessDecayHours) + source + state)
	}
	if hasDecision {
		interest := recommendWantWeight*d.Want + recommendSkipWeight*(1-d.SkipProb)
		neg := 0.0
		if d.SkipProb >= recommendNegSkipThreshold {
			neg = (d.SkipProb - recommendNegSkipThreshold) / (1 - recommendNegSkipThreshold) * recommendNegWeight
		}
		return clamp01(interest + freshness + source + state - neg)
	}
	return clamp01(recommendNoJudgmentFreshness*math.Exp(-ageHours/recommendFreshnessDecayHours) + source + state)
}

// sourceScore 来源分：raw_feed 按六类反馈加权（感兴趣 +4、不感兴趣 -6），clear_signals 为六类计数之和。
func sourceScore(stat repository.FeedFeedbackStat) float64 {
	// 系数本身带符号（静音/折叠/不感兴趣为负），直接乘计数即可。
	raw := recommendPerStarred*float64(stat.Starred) +
		recommendPerReadCompleted*float64(stat.ReadCompleted) +
		recommendPerInterested*float64(stat.Interested) +
		recommendPerMuted*float64(stat.Muted) +
		recommendPerNotInterested*float64(stat.NotInterested) +
		recommendPerFolded*float64(stat.Folded)
	clear := stat.Starred + stat.ReadCompleted + stat.Interested + stat.Muted + stat.Folded + stat.NotInterested
	clearFactor := clamp01(float64(clear) / recommendSourceClearDivisor)
	return math.Tanh(raw/recommendSourceRawDivisor) * recommendSourceWeight * clearFactor
}

// diversifyRecommend 同 feed 前 20 名最多 5 条；超额条目顺延到后面，不删条目，保留原有相对顺序。
func diversifyRecommend(items []scoredEntry) []scoredEntry {
	counts := make(map[int64]int)
	out := make([]scoredEntry, 0, len(items))
	pending := make([]scoredEntry, 0)
	for i, item := range items {
		if i < recommendDiversityTopN && counts[item.cand.Entry.FeedID] >= recommendDiversityPerFeed {
			pending = append(pending, item)
			continue
		}
		out = append(out, item)
		counts[item.cand.Entry.FeedID]++
	}
	return append(out, pending...)
}

// buildRecommendReasons 按 §3 优先级生成理由：interest → source → freshness → feedback → fallback；
// 同类型不重复，最终 ≤3 条。
func buildRecommendReasons(se scoredEntry, stat repository.FeedFeedbackStat, now time.Time) []RecommendReason {
	var reasons []RecommendReason
	seen := make(map[string]bool)
	add := func(typ, label, impact string) {
		if seen[typ] {
			return
		}
		seen[typ] = true
		reasons = append(reasons, RecommendReason{Type: typ, Label: label, Impact: impact})
	}

	if se.hasDecision {
		d := se.decision
		if d.Want >= 0.5 {
			if topic := strings.TrimSpace(d.Topic); topic != "" {
				add("interest", "符合画像「"+topic+"」", "positive")
			} else {
				add("interest", "符合你的阅读画像：想读 / 必读", "positive")
			}
		}
		if d.SkipProb >= recommendNegSkipThreshold {
			add("interest_negative", "命中画像「不想看」· 已降权", "negative")
		}
	}

	sourceAdded := false
	if se.source >= recommendSourcePosThreshold {
		add("source", "来自「"+se.cand.FeedTitle+"」（你常读）", "positive")
		sourceAdded = true
	} else if se.source <= recommendSourceNegThreshold {
		add("source", "来自「"+se.cand.FeedTitle+"」· 互动偏少", "negative")
		sourceAdded = true
	}

	ageHours := recommendAgeHours(se.cand.Entry, now)
	hours := int(math.Round(ageHours))
	if hours < 0 {
		hours = 0
	}
	if ageHours < 12 {
		add("freshness", fmt.Sprintf("刚发布 · %d 小时前", hours), "neutral")
	} else if ageHours < 48 {
		add("freshness", fmt.Sprintf("%d 小时前", hours), "neutral")
	}

	// feed 无 source 理由时补位（设计 §3 第 4 条），不挤占已有来源理由的名额。
	if !sourceAdded && stat.Starred > 0 {
		add("feedback", fmt.Sprintf("你星标过该订阅 %d 篇文章", stat.Starred), "positive")
	}

	if !se.hasDecision {
		add("fallback", "还没判定 · 按新鲜度排序", "neutral")
	}

	if len(reasons) > 3 {
		reasons = reasons[:3]
	}
	return reasons
}

// recommendAgeHours 条目距现在的小时数（按 published_at，缺失用 created_at）。
func recommendAgeHours(entry model.Entry, now time.Time) float64 {
	age := now.Sub(publishedAt(entry))
	if age < 0 {
		return 0
	}
	return age.Hours()
}

// publishedAt 取发布时间，缺失回落到入库时间。
func publishedAt(e model.Entry) time.Time {
	if e.PublishedAt != nil {
		return *e.PublishedAt
	}
	return e.CreatedAt
}
