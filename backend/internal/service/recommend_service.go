package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/repository"
)

// 推荐视图 v1 · 候选与多样性边界（设计稿 §2.1 / §2.3）。
const (
	recommendCandidateWindow   = 7 * 24 * time.Hour
	recommendStatsWindow       = 30 * 24 * time.Hour
	recommendCandidateLimit    = 500
	recommendDiversityTopN     = 20
	recommendDiversityPerFeed  = 5
	recommendDiversityPerTopic = 4
	recommendListDfltLimit     = 50
	recommendListMaxLimit      = 100
	// 会话内排序稳定默认 30 分钟（NewsNest：列表进入时排一次，阅读期间不重排）。
	recommendSessionStableMinutes = 30

// removed = 30 * time.Minute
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
	// open 是弱行为：只给来源分加一点 raw，且没有明确反馈时置信度仅 0.1（借鉴 Dibao 的 open-only 处理）。
	recommendOpenOnlyConfidence = 0.1
)

// 质量轴、隐式反馈、档位与槽位权重（调研 §2.1–§2.5）：集中一处，前后端不要另造数字。
const (
	recommendQualityWeight     = 0.12
	recommendAdPenalty         = 0.10
	recommendClickbaitPenalty  = 0.08
	recommendQualityFloor      = 40
	recommendQualityFloorScore = 0.35
	recommendLowQualityAdFloor = 50
	recommendQualityExempt     = 70
	recommendShownDecayFactor  = 0.85
	recommendShownDecayMax     = 3
	recommendDwellBonus        = 0.5
	recommendDwellMinMs        = 3000
	recommendDwellMinSamples   = 200
	recommendTopicLevelDelta   = 0.10
	recommendFeedWeightLess    = 0.75
	recommendFeedWeightMore    = 1.25
	recommendFeedWeightMin     = 0.5
	recommendFeedWeightMax     = 1.5
	recommendExploreQualityMin = 60
	recommendExploreEveryN     = 10
	recommendNewSourceDays     = 14
	recommendNewSourceTopN     = 2
	recommendRevisitIdleDays   = 14
	recommendRevisitHighCount  = 2
	recommendQualityReasonMin  = 70
	recommendRecommendSlotTop  = 10
)

// 来源分每类反馈的系数（§2.2 来源分 + 感兴趣/不感兴趣变更）。
const (
	recommendPerStarred       = 6
	recommendPerReadCompleted = 4
	recommendPerInterested    = 4
	recommendPerMuted         = -3.5
	recommendPerNotInterested = -6
	recommendPerFolded        = -1.5
	// 打开过只算很弱的正信号，避免「点开又关」被当成强喜欢。
	recommendPerOpened = 0.5
)

// RecommendReason 单条推荐理由：type 取 interest/interest_negative/source/feedback/fallback；
// impact 取 positive/negative/neutral。时间（新鲜度）只参与打分，不生成理由 chip。
type RecommendReason struct {
	Type   string `json:"type"`
	Label  string `json:"label"`
	Impact string `json:"impact"`
}

// RecommendResult 推荐列表结果：entries 已分页，reasons 按 entryID 挂载；
// Total 为当前列表（未读 / 全部）的条目总数，CandidateTotal 为未读候选总数（侧栏角标 / 未读数口径）；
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

// RecommendFoldedResult 推荐折叠页脚结果：Entries 已分页；Total 为同口径总数（最多 500 条候选）。
type RecommendFoldedResult struct {
	Entries []model.Entry
	Total   int
}

// RecommendQuery 推荐列表/计数查询条件：unreadOnly 决定「未读候选 / 7 天全部」；
// FeedID / FolderID 来自第一栏选中订阅或文件夹（文件夹覆盖整棵子树），为空表示全量推荐。
type RecommendQuery struct {
	UnreadOnly bool
	FeedID     *int64
	FolderID   *int64
	// Refresh 显式刷新：跳过 30 分钟会话排序快照，立即按当前信号重排（下拉刷新 / 手动刷新）。
	Refresh bool
}

// RecommendCountResult 推荐计数结果：Total 为当前查询范围（含订阅/文件夹筛选）的条数；
// FeedCounts 为未叠加订阅/文件夹筛选时各订阅在推荐范围内的条数（第一栏「参与推荐的订阅」用）。
type RecommendCountResult struct {
	Total      int
	FeedCounts map[int64]int
}

// recommendEntryRepository 推荐服务对条目仓储的窄接口。
type recommendEntryRepository interface {
	ListRecommendedCandidates(ctx context.Context, since time.Time, limit int) ([]repository.RecommendedCandidate, error)
	ListRecommendedAll(ctx context.Context, since time.Time, limit int) ([]repository.RecommendedCandidate, error)
	ListRecommendedFoldedCandidates(ctx context.Context, since time.Time, limit int) ([]repository.RecommendedCandidate, error)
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

// recommendFolderFeedLister 可选能力：按文件夹子树取订阅 id（用于推荐列表按文件夹筛选的
// 内存回退路径；具体仓储实现了 SQL 下推时不会再走这里）。
// 不放进 recommendEntryRepository 主接口，避免只为推荐视图改动仓储接口与既有替身。
type recommendFolderFeedLister interface {
	ListFeedIDsByFolderSubtree(ctx context.Context, folderID int64) ([]int64, error)
}

// recommendScopedCandidateRepository 可选能力：在 SQL 层先按订阅/文件夹过滤再 LIMIT 取候选，
// 避免全站前 500 条截断把目标订阅挤出推荐列表；未实现的替身仍走 filterCandidates 内存过滤回退。
type recommendScopedCandidateRepository interface {
	ListRecommendedCandidatesScoped(ctx context.Context, since time.Time, limit int, feedID, folderID *int64) ([]repository.RecommendedCandidate, error)
	ListRecommendedAllScoped(ctx context.Context, since time.Time, limit int, feedID, folderID *int64) ([]repository.RecommendedCandidate, error)
}

// RecommendService 推荐视图 v1：候选过滤 → 打分 → 多样性 rerank → 理由生成。
type RecommendService interface {
	ListRecommended(ctx context.Context, limit, offset int, query RecommendQuery) (*RecommendResult, error)
	CountRecommended(ctx context.Context, query RecommendQuery) (*RecommendCountResult, error)
	// ListRecommendedFolded / CountRecommendedFolded：推荐折叠页脚（与推荐候选同 7 天窗、排除静音/已反馈）。
	ListRecommendedFolded(ctx context.Context, limit, offset int) (*RecommendFoldedResult, error)
	CountRecommendedFolded(ctx context.Context) (int, error)
}

type recommendService struct {
	entries    recommendEntryRepository
	decisions  recommendDecisionRepository
	profiles   recommendProfileSource
	now        func() time.Time
	quality    recommendQualityRepository
	tags       recommendTagRepository
	recSignals recommendSignalRepository

	cacheMu    sync.Mutex
	orderCache map[string]recommendOrderCacheEntry
}

// recommendQualityRepository 质量打分只读来源（可选）：接入后质量轴才参与推荐。
type recommendQualityRepository interface {
	GetBatch(ctx context.Context, entryIDs []int64) (map[int64]model.EntryAIQuality, error)
}

// recommendTagRepository 标签只读来源（可选）：接入后按标签做多样性、关注/忽略偏好与探索分类。
type recommendTagRepository interface {
	ListEntryTags(ctx context.Context, entryIDs []int64) (map[int64][]repository.EntryTag, error)
}

// recommendSignalRepository 推荐信号与辅助查询（可选；由 RecommendationRepository 实现）。
type recommendSignalRepository interface {
	GetEntrySignals(ctx context.Context, entryIDs []int64) (map[int64]repository.EntrySignal, error)
	DwellSampleStats(ctx context.Context) (sampleCount int, p75Ms float64, err error)
	FeedCreatedAts(ctx context.Context, feedIDs []int64) (map[int64]time.Time, error)
	TopicActivityStats(ctx context.Context) ([]repository.TopicActivityStat, error)
	DislikedQualityCategories(ctx context.Context) (map[string]bool, error)
}

// recommendPrefsSource 推荐设置来源（可选；SettingsService 实现）。
type recommendPrefsSource interface {
	GetRecommendPreferences(ctx context.Context) (*RecommendPreferences, error)
}

// WithRecommendationRepository 注入曝光/停留/新源/回访信号仓储（main 装配用；不扩 RecommendService 接口）。
func (s *recommendService) WithRecommendationRepository(repo repository.RecommendationRepository) RecommendService {
	if repo != nil {
		s.recSignals = repo
	}
	return s
}

// WithQualityRepository 注入 AI 质量分仓储（质量轴参与打分）。
func (s *recommendService) WithQualityRepository(repo repository.EntryAIQualityRepository) RecommendService {
	if repo != nil {
		s.quality = repo
	}
	return s
}

// WithTagRepository 注入受控标签仓储（按标签多样性 / 偏好）。
func (s *recommendService) WithTagRepository(repo repository.TagRepository) RecommendService {
	if repo != nil {
		s.tags = repo
	}
	return s
}

// InvalidateOrderCache 显式刷新时清空会话排序快照。
func (s *recommendService) InvalidateOrderCache() {
	s.cacheMu.Lock()
	s.orderCache = nil
	s.cacheMu.Unlock()
}

// NewRecommendService 建推荐服务；依赖都用窄接口，便于黑盒单测替身。
func NewRecommendService(entries recommendEntryRepository, decisions recommendDecisionRepository, profiles recommendProfileSource) RecommendService {
	return &recommendService{entries: entries, decisions: decisions, profiles: profiles, now: time.Now}
}

// scoredEntry 打分过程中的中间结构。
type scoredEntry struct {
	cand          repository.RecommendedCandidate
	score         float64
	source        float64
	hasDecision   bool
	staleDecision bool
	basic         bool
	decision      model.EntryAIDecision
	quality       model.EntryAIQuality
	qualityScored bool
	signal        repository.EntrySignal
	shownDecay    bool
	dwellBoost    bool
	slot          string
	topicLevel    string
	feedLevel     string
	tagID         int64
	tagPref       string
}

// recommendOrderCacheEntry 会话内排序快照：同一画像 / 范围 / 设置下 30 分钟内保持顺序稳定。
type recommendOrderCacheEntry struct {
	ids       []int64
	expiresAt time.Time
}

// ListRecommended 取条目（unreadOnly=true 未读候选；false 返回 7 天窗内未读+已读全部）→ 打分 → 排序 → 多样性 rerank → 分页。
func (s *recommendService) ListRecommended(ctx context.Context, limit, offset int, query RecommendQuery) (*RecommendResult, error) {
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
	prefs := defaultRecommendPreferences()
	if source, ok := s.profiles.(recommendPrefsSource); ok {
		if loaded, prefErr := source.GetRecommendPreferences(ctx); prefErr == nil && loaded != nil {
			prefs = loaded
		}
	}

	candidates, preFiltered, err := s.loadRecommendedCandidates(ctx, since, recommendCandidateLimit, query, false)
	if err != nil {
		return nil, err
	}
	if !preFiltered {
		candidates, err = s.filterCandidates(ctx, candidates, query)
		if err != nil {
			return nil, err
		}
	}
	candidateTotal := len(candidates)

	listed := candidates
	if !query.UnreadOnly {
		// 对齐普通视图「全部」语义：7 天窗内未读+已读全部（仅排除 muted/folded；
		// interested / not_interested 只是标记，保留在列表里）。
		allEntries, allPreFiltered, allErr := s.loadRecommendedCandidates(ctx, since, recommendCandidateLimit, query, true)
		if allErr != nil {
			return nil, allErr
		}
		if !allPreFiltered {
			allEntries, allErr = s.filterCandidates(ctx, allEntries, query)
			if allErr != nil {
				return nil, allErr
			}
		}
		listed = allEntries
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

	qualityMap := s.loadRecommendQuality(ctx, ids)
	signalMap, dwellP75, dwellP75Enabled := s.loadRecommendSignals(ctx, ids)
	tagMap := s.loadRecommendTags(ctx, ids)

	var (
		feedCreated  map[int64]time.Time
		topicStats   []repository.TopicActivityStat
		dislikedCats map[string]bool
	)
	if s.recSignals != nil {
		feedIDs := make([]int64, 0, len(listed))
		for _, cand := range listed {
			feedIDs = append(feedIDs, cand.Entry.FeedID)
		}
		// 辅助信号是增强项：任一查询失败都按空信号继续，不能因瞬时 DB 抖动让整个推荐视图 500。
		if loaded, loadErr := s.recSignals.FeedCreatedAts(ctx, feedIDs); loadErr == nil {
			feedCreated = loaded
		}
		if loaded, loadErr := s.recSignals.TopicActivityStats(ctx); loadErr == nil {
			topicStats = loaded
		}
		if loaded, loadErr := s.recSignals.DislikedQualityCategories(ctx); loadErr == nil {
			dislikedCats = loaded
		}
	}

	scored := make([]scoredEntry, 0, len(listed))
	decided := 0
	for _, cand := range listed {
		d, hasDecision := decisionMap[cand.Entry.ID]
		// 自动画像重新生成后旧 hash 的判定视为过期：回退基础排序，并让 Decided 反映当前画像已判数。
		staleDecision := false
		if hasDecision && d.ProfileHash != profileHash {
			hasDecision = false
			staleDecision = true
		}
		if hasDecision {
			decided++
		}
		stat := stats[cand.Entry.FeedID]
		source := sourceScore(stat)
		base := scoredEntry{
			cand:          cand,
			source:        source,
			hasDecision:   hasDecision,
			staleDecision: staleDecision,
			basic:         basic,
			decision:      d,
			signal:        signalMap[cand.Entry.ID],
		}
		if q, ok := qualityMap[cand.Entry.ID]; ok {
			base.quality = q
			base.qualityScored = true
		}
		if hasDecision {
			if level := strings.ToLower(strings.TrimSpace(prefs.TopicLevels[strings.TrimSpace(d.Topic)])); level != "" {
				base.topicLevel = level
			}
		}
		if level := strings.ToLower(strings.TrimSpace(prefs.FeedLevels[strconv.FormatInt(cand.Entry.FeedID, 10)])); level != "" {
			base.feedLevel = level
		}
		if dwellP75Enabled && base.signal.DwellMs >= recommendDwellMinMs && float64(base.signal.DwellMs) >= dwellP75 {
			base.dwellBoost = true
		}
		ignored := false
		for _, item := range tagMap[cand.Entry.ID] {
			if base.tagID == 0 && item.Tag.Status == tagStatusActive {
				base.tagID = item.Tag.ID
			}
			if item.Tag.Preference != "" {
				switch item.Tag.Preference {
				case tagPrefIgnore:
					ignored = true
				case tagPrefFocus:
					base.tagPref = tagPrefFocus
				case tagPrefMore:
					if base.tagPref == "" {
						base.tagPref = tagPrefMore
					}
				case tagPrefLess:
					if base.tagPref == "" || base.tagPref == tagPrefMore {
						base.tagPref = tagPrefLess
					}
				}
			}
		}
		if ignored {
			continue
		}
		scored = append(scored, s.scoreEntryDetailed(cand.Entry, d, hasDecision, source, now, basic, base))
	}

	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		fi, fj := publishedAt(scored[i].cand.Entry), publishedAt(scored[j].cand.Entry)
		if !fi.Equal(fj) {
			return fi.After(fj)
		}
		return scored[i].cand.Entry.ID > scored[j].cand.Entry.ID
	})

	scored = diversifyRecommend(scored)
	scored = applyRecommendSlots(scored, prefs, qualityMap, feedCreated, topicStats, dislikedCats, now)
	scored = s.stabilizeRecommendOrder(scored, s.orderCacheKey(profileHash, query, prefs), time.Duration(prefs.SessionStableMinute)*time.Minute, now, query.Refresh)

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
		reasons[se.cand.Entry.ID] = buildRecommendReasons(se, stats[se.cand.Entry.FeedID])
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

// CountRecommended 返回与列表同口径的条目总数（unreadOnly=true 未读候选；false 7 天窗全部）；不打分、不 rerank。
// 同时返回各订阅的参与条数（不叠加 FeedID/FolderID 筛选），供第一栏只展示「当前有推荐的订阅」。
func (s *recommendService) CountRecommended(ctx context.Context, query RecommendQuery) (*RecommendCountResult, error) {
	now := s.now()
	since := now.Add(-recommendCandidateWindow)
	var source []repository.RecommendedCandidate
	var err error
	if query.UnreadOnly {
		source, err = s.entries.ListRecommendedCandidates(ctx, since, recommendCandidateLimit)
	} else {
		source, err = s.entries.ListRecommendedAll(ctx, since, recommendCandidateLimit)
	}
	if err != nil {
		return nil, err
	}
	feedCounts := make(map[int64]int)
	for _, cand := range source {
		feedCounts[cand.Entry.FeedID]++
	}
	filtered := source
	if query.FeedID != nil || query.FolderID != nil {
		var preFiltered bool
		filtered, preFiltered, err = s.loadRecommendedCandidates(ctx, since, recommendCandidateLimit, query, !query.UnreadOnly)
		if err != nil {
			return nil, err
		}
		if !preFiltered {
			filtered, err = s.filterCandidates(ctx, source, query)
			if err != nil {
				return nil, err
			}
		}
	}
	return &RecommendCountResult{Total: len(filtered), FeedCounts: feedCounts}, nil
}

// loadRecommendedCandidates 取推荐候选；选中订阅/文件夹且仓储支持下推时在 SQL 里过滤后再 LIMIT
// （preFiltered=true，调用方无需再做内存过滤），否则返回全站候选由调用方 filterCandidates。
func (s *recommendService) loadRecommendedCandidates(ctx context.Context, since time.Time, limit int, query RecommendQuery, all bool) ([]repository.RecommendedCandidate, bool, error) {
	if query.FeedID != nil || query.FolderID != nil {
		if scoped, ok := s.entries.(recommendScopedCandidateRepository); ok {
			var (
				out []repository.RecommendedCandidate
				err error
			)
			if all {
				out, err = scoped.ListRecommendedAllScoped(ctx, since, limit, query.FeedID, query.FolderID)
			} else {
				out, err = scoped.ListRecommendedCandidatesScoped(ctx, since, limit, query.FeedID, query.FolderID)
			}
			return out, true, err
		}
	}
	var (
		out []repository.RecommendedCandidate
		err error
	)
	if all {
		out, err = s.entries.ListRecommendedAll(ctx, since, limit)
	} else {
		out, err = s.entries.ListRecommendedCandidates(ctx, since, limit)
	}
	return out, false, err
}

// filterCandidates 按第一栏选中的订阅/文件夹过滤推荐候选；文件夹展开为整棵子树内的订阅 id。
func (s *recommendService) filterCandidates(ctx context.Context, candidates []repository.RecommendedCandidate, query RecommendQuery) ([]repository.RecommendedCandidate, error) {
	if query.FeedID == nil && query.FolderID == nil {
		return candidates, nil
	}
	var allowed map[int64]bool
	if query.FolderID != nil {
		allowed = make(map[int64]bool)
		if lister, ok := s.entries.(recommendFolderFeedLister); ok {
			feedIDs, err := lister.ListFeedIDsByFolderSubtree(ctx, *query.FolderID)
			if err != nil {
				return nil, err
			}
			for _, id := range feedIDs {
				allowed[id] = true
			}
		}
	}
	out := make([]repository.RecommendedCandidate, 0, len(candidates))
	for _, cand := range candidates {
		if query.FeedID != nil && cand.Entry.FeedID != *query.FeedID {
			continue
		}
		if allowed != nil && !allowed[cand.Entry.FeedID] {
			continue
		}
		out = append(out, cand)
	}
	return out, nil
}

// ListRecommendedFolded 返回推荐折叠页脚：推荐候选口径（7 天窗、未静音、未标 interested/not_interested）
// 下被自动化规则折叠的条目（folded=1，不要求 read=0），按发布时间倒序分页；limit 沿用推荐列表上限（默认 50、最多 100），
// 候选上限与推荐候选一致取 500。
func (s *recommendService) ListRecommendedFolded(ctx context.Context, limit, offset int) (*RecommendFoldedResult, error) {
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
	candidates, err := s.entries.ListRecommendedFoldedCandidates(ctx, since, recommendCandidateLimit)
	if err != nil {
		return nil, err
	}
	total := len(candidates)
	entries := make([]model.Entry, 0)
	if offset < total {
		end := offset + limit
		if end > total {
			end = total
		}
		for _, c := range candidates[offset:end] {
			entries = append(entries, c.Entry)
		}
	}
	return &RecommendFoldedResult{Entries: entries, Total: total}, nil
}

// CountRecommendedFolded 与 ListRecommendedFolded 同口径：同样取 500 条候选后计数，避免 SQL 与列表口径漂移。
func (s *recommendService) CountRecommendedFolded(ctx context.Context) (int, error) {
	now := s.now()
	since := now.Add(-recommendCandidateWindow)
	candidates, err := s.entries.ListRecommendedFoldedCandidates(ctx, since, recommendCandidateLimit)
	if err != nil {
		return 0, err
	}
	return len(candidates), nil
}

// scoreEntry 单条打分（§2.2）：画像空走基础公式；有判定走判定公式；无判定走无判定公式。
// 保持旧签名给既有单测用：不叠加质量轴 / 曝光 / 停留 / 档位（List 走 scoreEntryDetailed）。
func (s *recommendService) scoreEntry(entry model.Entry, d model.EntryAIDecision, hasDecision bool, source float64, now time.Time, basic bool) float64 {
	return s.scoreEntryDetailed(entry, d, hasDecision, source, now, basic, scoredEntry{}).score
}

// scoreEntryDetailed 推荐完整打分：基础公式 + 质量轴 + 曝光衰减 + 停留奖励 + 主题/订阅档位。
// 质量硬底：quality<40 或「广告且 quality<50」时最终分压到 0.35 以内（不进前列）。
func (s *recommendService) scoreEntryDetailed(entry model.Entry, d model.EntryAIDecision, hasDecision bool, source float64, now time.Time, basic bool, ctx scoredEntry) (out scoredEntry) {
	out = ctx
	ageHours := recommendAgeHours(entry, now)
	freshness := math.Exp(-ageHours/recommendFreshnessDecayHours) * recommendFreshnessWeight
	state := 0.0
	if entry.Starred {
		state = recommendStateWeight
	}

	var final float64
	if basic || !hasDecision {
		final = recommendNoJudgmentFreshness*math.Exp(-ageHours/recommendFreshnessDecayHours) + source + state
	} else {
		interest := recommendWantWeight*d.Want + recommendSkipWeight*(1-d.SkipProb)
		neg := 0.0
		if d.SkipProb >= recommendNegSkipThreshold {
			neg = (d.SkipProb - recommendNegSkipThreshold) / (1 - recommendNegSkipThreshold) * recommendNegWeight
		}
		final = interest + freshness + source + state - neg
	}
	final = clamp01(final)

	// 质量轴（NewsNest：个人相关与内容质量分轴，避免「想看但软文 / 标题党」霸榜）。
	if out.qualityScored {
		q := out.quality
		final += recommendQualityWeight * float64(q.Quality) / 100
		if q.IsAd {
			final -= recommendAdPenalty
		}
		if q.IsClickbait {
			final -= recommendClickbaitPenalty
		}
		final = clamp01(final)
		if q.Quality < recommendQualityFloor || (q.IsAd && q.Quality < recommendLowQualityAdFloor) {
			final = math.Min(final, recommendQualityFloorScore)
		}
	}

	// 隐式反馈：多次展示但从未打开 → 每次 ×0.85（最多 3 次，星标 / 高质豁免）；
	// 停留达到个人 P75 且 ≥3s → +0.5 engagement。
	shownDecay := false
	neverOpened := entry.OpenCount == 0 && entry.OpenedAt == nil
	highQuality := out.qualityScored && out.quality.Quality >= recommendQualityExempt
	if out.signal.ShownCount >= 2 && neverOpened && !entry.Starred && !highQuality {
		steps := out.signal.ShownCount - 1
		if steps > recommendShownDecayMax {
			steps = recommendShownDecayMax
		}
		for i := 0; i < steps; i++ {
			final *= recommendShownDecayFactor
		}
		shownDecay = true
	}
	out.shownDecay = shownDecay
	if out.dwellBoost {
		final += recommendDwellBonus
	}

	// 主题档位：画像主题少看/多看 −/+0.10。标签偏好优先叠加（ignore 在候选过滤阶段剔除）。
	switch out.topicLevel {
	case recommendTopicLevelLess:
		final -= recommendTopicLevelDelta
	case recommendTopicLevelMore:
		final += recommendTopicLevelDelta
	}
	switch out.tagPref {
	case tagPrefFocus:
		final += recommendTopicLevelDelta
	case tagPrefMore:
		final += recommendTopicLevelDelta / 2
	case tagPrefLess:
		final -= recommendTopicLevelDelta
	}

	// 订阅档位：少看 ×0.75 / 多看 ×1.25，乘数限幅 0.5–1.5。
	feedWeight := 1.0
	switch out.feedLevel {
	case recommendFeedLevelLess:
		feedWeight = recommendFeedWeightLess
	case recommendFeedLevelMore:
		feedWeight = recommendFeedWeightMore
	}
	if feedWeight < recommendFeedWeightMin {
		feedWeight = recommendFeedWeightMin
	}
	if feedWeight > recommendFeedWeightMax {
		feedWeight = recommendFeedWeightMax
	}
	final *= feedWeight
	if final < 0 {
		final = 0
	}
	if final > recommendFeedWeightMax {
		final = recommendFeedWeightMax
	}
	// 低质硬底必须在所有加分/乘数之后再次收敛，否则停留奖励、主题档位或订阅多看看会把
	// 质量分 <40 或低质广告的条目重新抬回高分（审查 P1-1）。
	if out.qualityScored {
		q := out.quality
		if q.Quality < recommendQualityFloor || (q.IsAd && q.Quality < recommendLowQualityAdFloor) {
			final = math.Min(final, recommendQualityFloorScore)
		}
	}
	out.score = final
	return out
}

// sourceScore 来源分：raw_feed 按明确反馈加权（星标 +6、读完 +4、感兴趣 +4、静音 -3.5、不感兴趣 -6、折叠 -1.5），
// 打开过的条目只给很弱的正权（+0.5），不进入 clear_signals 置信度；
// 没有任何明确反馈、只有打开记录时置信度固定 0.1，避免偶然点开被误判成强来源偏好（借鉴 Dibao 的来源分置信度）。
func sourceScore(stat repository.FeedFeedbackStat) float64 {
	// 系数本身带符号（静音/折叠/不感兴趣为负），直接乘计数即可。
	raw := recommendPerStarred*float64(stat.Starred) +
		recommendPerReadCompleted*float64(stat.ReadCompleted) +
		recommendPerInterested*float64(stat.Interested) +
		recommendPerMuted*float64(stat.Muted) +
		recommendPerNotInterested*float64(stat.NotInterested) +
		recommendPerFolded*float64(stat.Folded) +
		recommendPerOpened*float64(stat.Opened)
	clear := stat.Starred + stat.ReadCompleted + stat.Interested + stat.Muted + stat.Folded + stat.NotInterested
	clearFactor := clamp01(float64(clear) / recommendSourceClearDivisor)
	if clear == 0 && stat.Opened > 0 {
		clearFactor = recommendOpenOnlyConfidence
	}
	return math.Tanh(raw/recommendSourceRawDivisor) * recommendSourceWeight * clearFactor
}

// recommendTopic 取判定命中的主题（仅当前画像有效判定且非基础排序时参与多样性；没有则为空串）。
func recommendTopic(item scoredEntry) string {
	// 受控标签优先：同一 active 标签算一个主题（Syntopica 标签与画像解耦，换画像不会丢主题多样性）。
	if item.tagID > 0 {
		return "tag:" + strconv.FormatInt(item.tagID, 10)
	}
	if item.basic || !item.hasDecision {
		return ""
	}
	return strings.TrimSpace(item.decision.Topic)
}

// diversifyRecommend 前 20 名内：同 feed 最多 5 条、同一判定主题最多 4 条；超额条目顺延到后面，
// 不删条目，保留原有相对顺序（主题多样性借鉴 Dibao 的 cluster diversity，只有带主题的判定参与）。
func diversifyRecommend(items []scoredEntry) []scoredEntry {
	feedCounts := make(map[int64]int)
	topicCounts := make(map[string]int)
	out := make([]scoredEntry, 0, len(items))
	pending := make([]scoredEntry, 0)
	for i, item := range items {
		topic := recommendTopic(item)
		if i < recommendDiversityTopN {
			feedOver := feedCounts[item.cand.Entry.FeedID] >= recommendDiversityPerFeed
			topicOver := topic != "" && topicCounts[topic] >= recommendDiversityPerTopic
			if feedOver || topicOver {
				pending = append(pending, item)
				continue
			}
		}
		out = append(out, item)
		feedCounts[item.cand.Entry.FeedID]++
		if topic != "" {
			topicCounts[topic]++
		}
	}
	return append(out, pending...)
}

// buildRecommendReasons 按 §3 优先级生成理由：interest → source → feedback → fallback；
// 同类型不重复，最终 ≤3 条。硬要求：返回至少 1 条非空理由，且每条都对应真实打分依据：
//   - interest / interest_negative ↔ want / skip 判定分；basic（画像为空）时不输出判定理由；
//   - source ↔ sourceScore 阈值（来源分由六类反馈 + open 弱信号计算）；
//   - feedback ↔ 该订阅有星标（仅无 source 理由时补位）；
//   - fallback ↔ 其余分支的真实排序依据（基础排序 / 未判定 / 旧判定过期 / 已判定中性），
//     新鲜度只参与打分，不再生成「N 小时前」「刚发布」时间 chip。
func buildRecommendReasons(se scoredEntry, stat repository.FeedFeedbackStat) []RecommendReason {
	var reasons []RecommendReason
	seen := make(map[string]bool)
	add := func(typ, label, impact string) {
		if seen[typ] || strings.TrimSpace(label) == "" {
			return
		}
		seen[typ] = true
		reasons = append(reasons, RecommendReason{Type: typ, Label: label, Impact: impact})
	}

	if !se.basic && se.hasDecision {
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

	if se.qualityScored {
		q := se.quality
		switch {
		case q.IsAd:
			add("quality", "疑似推广 · 已降权", "negative")
		case q.IsClickbait:
			add("quality", "疑似标题党 · 已降权", "negative")
		case q.Quality >= recommendQualityReasonMin:
			label := fmt.Sprintf("内容质量 %d", q.Quality)
			if category := strings.TrimSpace(q.Category); category != "" {
				label += "｜" + category
			}
			add("quality", label, "positive")
		case q.Quality < recommendQualityFloor:
			add("quality", fmt.Sprintf("内容质量偏低（%d）· 已降权", q.Quality), "negative")
		}
	}
	if se.shownDecay {
		add("shown_decay", "多次展示未打开 · 已降权", "negative")
	}
	switch se.slot {
	case "exploration":
		add("explore", "探索新口味 · 换换阅读视角", "neutral")
	case "new_source":
		add("new_source", "新订阅试用 · 给新来源一个机会", "positive")
	case "revisit":
		add("revisit", "回访 · 久未互动的兴趣主题", "neutral")
	}

	feedTitle := strings.TrimSpace(se.cand.FeedTitle)
	if feedTitle == "" {
		feedTitle = "该订阅"
	}
	sourceAdded := false
	if se.source >= recommendSourcePosThreshold {
		add("source", "来自「"+feedTitle+"」（你常读）", "positive")
		sourceAdded = true
	} else if se.source <= recommendSourceNegThreshold {
		add("source", "来自「"+feedTitle+"」· 互动偏少", "negative")
		sourceAdded = true
	}

	// feed 无 source 理由时补位（设计 §3 第 4 条），不挤占已有来源理由的名额。
	if !sourceAdded && stat.Starred > 0 {
		add("feedback", fmt.Sprintf("你星标过该订阅 %d 篇文章", stat.Starred), "positive")
	}

	// 兜底理由必须覆盖所有分支：基础排序 / 未判定 / 旧判定过期 / 已判定中性。
	switch {
	case se.basic:
		add("fallback", "画像学习中 · 按新鲜度与订阅分排序", "neutral")
	case !se.hasDecision:
		if se.staleDecision {
			add("fallback", "画像已更新 · 旧判定已过期，按新鲜度与订阅分排序", "neutral")
		} else {
			add("fallback", "还没判定 · 按新鲜度与订阅分排序", "neutral")
		}
	case len(reasons) == 0:
		add("fallback", "已判定 · 综合画像、新鲜度与订阅分排序", "neutral")
	}

	// 防御性保证：任何条目都至少有一条非空理由。
	if len(reasons) == 0 {
		add("fallback", "综合推荐分排序", "neutral")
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

// —— 推荐信号加载、槽位 rerank 与会话排序稳定（NewsNest 借鉴，调研 §2.2–§2.5） ——

func (s *recommendService) loadRecommendQuality(ctx context.Context, ids []int64) map[int64]model.EntryAIQuality {
	out := make(map[int64]model.EntryAIQuality)
	if s.quality == nil || len(ids) == 0 {
		return out
	}
	for start := 0; start < len(ids); start += 200 {
		end := start + 200
		if end > len(ids) {
			end = len(ids)
		}
		batch, err := s.quality.GetBatch(ctx, ids[start:end])
		if err != nil {
			break
		}
		for id, q := range batch {
			out[id] = q
		}
	}
	return out
}

func (s *recommendService) loadRecommendSignals(ctx context.Context, ids []int64) (map[int64]repository.EntrySignal, float64, bool) {
	out := make(map[int64]repository.EntrySignal)
	if s.recSignals == nil || len(ids) == 0 {
		return out, 0, false
	}
	for start := 0; start < len(ids); start += 200 {
		end := start + 200
		if end > len(ids) {
			end = len(ids)
		}
		batch, err := s.recSignals.GetEntrySignals(ctx, ids[start:end])
		if err != nil {
			return out, 0, false
		}
		for id, sig := range batch {
			out[id] = sig
		}
	}
	samples, p75, err := s.recSignals.DwellSampleStats(ctx)
	if err != nil || samples < recommendDwellMinSamples || p75 < recommendDwellMinMs {
		return out, 0, false
	}
	return out, p75, true
}

func (s *recommendService) loadRecommendTags(ctx context.Context, ids []int64) map[int64][]repository.EntryTag {
	out := make(map[int64][]repository.EntryTag)
	if s.tags == nil || len(ids) == 0 {
		return out
	}
	for start := 0; start < len(ids); start += 200 {
		end := start + 200
		if end > len(ids) {
			end = len(ids)
		}
		batch, err := s.tags.ListEntryTags(ctx, ids[start:end])
		if err != nil {
			return out
		}
		for id, tags := range batch {
			out[id] = tags
		}
	}
	return out
}

// applyRecommendSlots 在多样性 rerank 之后执行：高产源日上限 → 探索槽 → 新源试用 → 回访槽。
// 已见过的条目在后续槽位保持唯一（按 entry ID 去重），不改原始分数，只改最终展示顺序。
func applyRecommendSlots(items []scoredEntry, prefs *RecommendPreferences, quality map[int64]model.EntryAIQuality, feedCreated map[int64]time.Time, topicStats []repository.TopicActivityStat, dislikedCats map[string]bool, now time.Time) []scoredEntry {
	if len(items) == 0 || prefs == nil {
		return items
	}

	// 高产源每日上限：同一 feed 最多 N 条进推荐，超额条目当日不进推荐（留待明天窗口）。
	capN := prefs.DailySourceCap
	if capN <= 0 {
		capN = recommendDefaultDailySource
	}
	feedCount := make(map[int64]int)
	capped := make([]scoredEntry, 0, len(items))
	for _, item := range items {
		feedID := item.cand.Entry.FeedID
		if feedCount[feedID] >= capN {
			continue
		}
		feedCount[feedID]++
		capped = append(capped, item)
	}
	items = capped

	// 探索槽：每 10 条插入 1 条「占比低于均分一半」的低占比分类条目，要求质量 ≥60 且未被点过 👎。
	if prefs.ExplorationEnabled && len(items) > recommendExploreEveryN {
		catCounts := make(map[string]int)
		totalCategorized := 0
		for _, item := range items {
			q, ok := quality[item.cand.Entry.ID]
			if !ok || strings.TrimSpace(q.Category) == "" {
				continue
			}
			catCounts[q.Category]++
			totalCategorized++
		}
		if totalCategorized > 0 && len(catCounts) >= 2 {
			avgShare := 1.0 / float64(len(catCounts))
			used := make(map[int64]bool, len(items))
			pickExplore := func(start int) (int, bool) {
				best := -1
				for i := start; i < len(items); i++ {
					item := items[i]
					if used[item.cand.Entry.ID] || item.slot != "" {
						continue
					}
					q, ok := quality[item.cand.Entry.ID]
					if !ok || q.Quality < recommendExploreQualityMin || strings.TrimSpace(q.Category) == "" {
						continue
					}
					if dislikedCats[q.Category] {
						continue
					}
					share := float64(catCounts[q.Category]) / float64(totalCategorized)
					if share >= avgShare*0.5 {
						continue
					}
					if best == -1 || item.score > items[best].score {
						best = i
					}
				}
				return best, best >= 0
			}
			result := make([]scoredEntry, 0, len(items)+2)
			normalSince := 0
			for i, item := range items {
				if used[item.cand.Entry.ID] {
					continue
				}
				used[item.cand.Entry.ID] = true
				result = append(result, item)
				normalSince++
				if normalSince >= recommendExploreEveryN {
					normalSince = 0
					if idx, ok := pickExplore(i + 1); ok {
						picked := items[idx]
						used[picked.cand.Entry.ID] = true
						picked.slot = "exploration"
						result = append(result, picked)
					}
				}
			}
			items = result
		}
	}

	// 新源试用：订阅创建 14 天内，最高分的 1–2 条提到前列（即使它们本来排得很后）。
	if prefs.NewSourceEnabled && len(feedCreated) > 0 && len(items) > 1 {
		promoted := make([]scoredEntry, 0, recommendNewSourceTopN)
		remaining := make([]scoredEntry, 0, len(items))
		for idx, item := range items {
			created, ok := feedCreated[item.cand.Entry.FeedID]
			if idx >= recommendRecommendSlotTop && len(promoted) < recommendNewSourceTopN && ok && !created.IsZero() && now.Sub(created) <= recommendNewSourceDays*24*time.Hour && now.Sub(created) >= 0 {
				item.slot = "new_source"
				promoted = append(promoted, item)
				continue
			}
			remaining = append(remaining, item)
		}
		if len(promoted) > 0 {
			items = append(promoted, remaining...)
		}
	}

	// 回访槽：14 天无互动、此前高互动（≥2 次星标/读完/感兴趣）的主题，取 1 条放进前 10。
	if prefs.RevisitEnabled && len(topicStats) > 0 && len(items) > 1 {
		revisitTopics := make(map[string]bool)
		for _, stat := range topicStats {
			if stat.HighInteractions < recommendRevisitHighCount || stat.LastInteractionAt == nil {
				continue
			}
			if now.Sub(*stat.LastInteractionAt) >= recommendRevisitIdleDays*24*time.Hour {
				revisitTopics[stat.Topic] = true
			}
		}
		if len(revisitTopics) > 0 {
			moveIdx := -1
			for i := recommendRecommendSlotTop; i < len(items); i++ {
				item := items[i]
				if item.basic || !item.hasDecision || item.slot != "" {
					continue
				}
				if revisitTopics[strings.TrimSpace(item.decision.Topic)] {
					moveIdx = i
					break
				}
			}
			if moveIdx >= 0 {
				picked := items[moveIdx]
				picked.slot = "revisit"
				rest := append(append([]scoredEntry{}, items[:moveIdx]...), items[moveIdx+1:]...)
				insertAt := 2
				if insertAt > len(rest) {
					insertAt = len(rest)
				}
				rest = append(rest[:insertAt], append([]scoredEntry{picked}, rest[insertAt:]...)...)
				items = rest
			}
		}
	}
	return items
}

// orderCacheKey 会话排序快照 key：画像 hash + 范围 + 未读口径 + 设置指纹。
func (s *recommendService) orderCacheKey(profileHash string, query RecommendQuery, prefs *RecommendPreferences) string {
	var scope string
	if query.FolderID != nil {
		scope = fmt.Sprintf("folder:%d", *query.FolderID)
	} else if query.FeedID != nil {
		scope = fmt.Sprintf("feed:%d", *query.FeedID)
	} else {
		scope = "all"
	}
	prefsRaw, _ := json.Marshal(prefs)
	return fmt.Sprintf("%s|%s|unread=%t|%s", profileHash, scope, query.UnreadOnly, string(prefsRaw))
}

// stabilizeRecommendOrder 在 TTL 内保持同一 key 的排序快照；新进入候选池的条目追加在末尾，
// 已被快照记住的条目按上次顺序排；Refresh=true 时强制重建快照。
func (s *recommendService) stabilizeRecommendOrder(items []scoredEntry, key string, ttl time.Duration, now time.Time, refresh bool) []scoredEntry {
	if len(items) == 0 || ttl <= 0 {
		return items
	}
	currentIDs := make([]int64, len(items))
	for i, item := range items {
		currentIDs[i] = item.cand.Entry.ID
	}
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.orderCache == nil {
		s.orderCache = make(map[string]recommendOrderCacheEntry)
	}
	if len(s.orderCache) > 64 {
		for k, entry := range s.orderCache {
			if !now.Before(entry.expiresAt) {
				delete(s.orderCache, k)
			}
		}
	}
	cached, ok := s.orderCache[key]
	if refresh || !ok || !now.Before(cached.expiresAt) {
		s.orderCache[key] = recommendOrderCacheEntry{ids: append([]int64(nil), currentIDs...), expiresAt: now.Add(ttl)}
		return items
	}
	rank := make(map[int64]int, len(cached.ids))
	for i, id := range cached.ids {
		rank[id] = i
	}
	ranked := make([]scoredEntry, 0, len(items))
	unranked := make([]scoredEntry, 0)
	for _, item := range items {
		if _, seen := rank[item.cand.Entry.ID]; seen {
			ranked = append(ranked, item)
		} else {
			unranked = append(unranked, item)
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		return rank[ranked[i].cand.Entry.ID] < rank[ranked[j].cand.Entry.ID]
	})
	result := append(ranked, unranked...)
	nextIDs := make([]int64, len(result))
	for i, item := range result {
		nextIDs[i] = item.cand.Entry.ID
	}
	cached.ids = nextIDs
	s.orderCache[key] = cached
	return result
}
