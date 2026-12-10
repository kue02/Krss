package service

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/pkg/logger"
)

// 入库自动质量打分（issue #12 阶段二 A）的边界：
// 异步、不阻塞入库主流程；有界并发 + 单次上限 + 整体超时；失败只记日志。
const (
	qualityAutoScoreConcurrency = 3
	qualityAutoScoreMaxEntries  = 20
	qualityAutoScoreTimeout     = 30 * time.Second
)

// qualityJudgeAI 是打分对 AI 服务的最小依赖，便于黑盒测试用小替身（不实现整个 AIService）。
type qualityJudgeAI interface {
	JudgeQuality(ctx context.Context, title, content string) (*QualityScore, error)
	QualitySceneReady(ctx context.Context) bool
}

// qualitySettingsReader 读取 AI 设置（判断 qualityAutoScore 开关）。
type qualitySettingsReader interface {
	GetAISettings(ctx context.Context) (*AISettings, error)
}

// qualityIDResolver 把条目 hash 映射成条目 id（新入库的条目入参还没有 id）。
type qualityIDResolver interface {
	GetIDsByHashes(ctx context.Context, feedID int64, hashes []string) (map[string]int64, error)
}

// QualityRuleReapplier 打分成功后回调：对这批已成功打分的条目补跑含 ai_quality_* 条件的规则动作。
// 由 filterService 实现（ReapplyQualityRules），装配时经 WithQualityRuleReapplier 注入。
type QualityRuleReapplier interface {
	ReapplyQualityRules(ctx context.Context, entryIDs []int64) (int, error)
}

// ScoreEntryToRepo 对单条条目打分并落库。抽出来供「质量打分 handler（手动 batch/recent）」
// 与「入库自动打分（QualityAutoScorer）」共用，避免两处各写一份算分 + 落库。
//
// 算分失败时返回 (nil, err)；落库失败只记警告、仍返回算好的 score（与 handler 旧行为一致：
// 算出的分可展示，只是没持久化）。
func ScoreEntryToRepo(ctx context.Context, ai qualityJudgeAI, repo repository.EntryAIQualityRepository, entry model.Entry) (*QualityScore, error) {
	title := ""
	if entry.Title != nil {
		title = *entry.Title
	}
	content := ""
	if entry.Content != nil {
		content = *entry.Content
	}
	score, err := ai.JudgeQuality(ctx, title, content)
	if err != nil {
		return nil, err
	}
	details := ""
	if len(score.Details) > 0 {
		if raw, marshalErr := json.Marshal(score.Details); marshalErr == nil {
			details = string(raw)
		}
	}
	if repo != nil {
		if saveErr := repo.Save(ctx, model.EntryAIQuality{
			EntryID:       entry.ID,
			Quality:       score.Quality,
			Category:      score.Category,
			IsAd:          score.IsAd,
			AdProb:        score.AdProb,
			IsClickbait:   score.IsClickbait,
			ClickbaitProb: score.ClickbaitProb,
			Confidence:    score.Confidence,
			Model:         score.Model,
			ProviderName:  score.ProviderName,
			Details:       details,
		}); saveErr != nil {
			logger.Warn("ai quality save failed", "module", "service", "action", "save", "resource", "ai_quality", "result", "failed", "entry_id", entry.ID, "error", saveErr)
		}
	}
	return score, nil
}

// QualityAutoScorer 在入库后对新条目异步质量打分（issue #12 阶段二 A）。
type QualityAutoScorer interface {
	// ScoreNewEntriesAsync 在后台对刚入库的条目打分，立即返回，不阻塞入库主流程。
	// 仅当 qualityAutoScore=true 且质量打分场景能解析到可用提供商时才会真的打分。
	ScoreNewEntriesAsync(ctx context.Context, feedID int64, entries []model.Entry)
}

type qualityAutoScorer struct {
	ai        qualityJudgeAI
	quality   repository.EntryAIQualityRepository
	resolver  qualityIDResolver
	settings  qualitySettingsReader
	reapplier QualityRuleReapplier
}

// NewQualityAutoScorer 建自动打分器。依赖都用窄接口，既方便接线也方便黑盒测试替身。
// 返回具体类型（未导出），便于 main 再串 WithQualityRuleReapplier；同时仍实现 QualityAutoScorer 接口。
func NewQualityAutoScorer(ai qualityJudgeAI, quality repository.EntryAIQualityRepository, resolver qualityIDResolver, settings qualitySettingsReader) *qualityAutoScorer {
	return &qualityAutoScorer{ai: ai, quality: quality, resolver: resolver, settings: settings}
}

// WithQualityRuleReapplier 注入「打分完成后补跑质量规则」的回调（filterService）。nil = 不补跑。
func (s *qualityAutoScorer) WithQualityRuleReapplier(reapplier QualityRuleReapplier) *qualityAutoScorer {
	s.reapplier = reapplier
	return s
}

// ScoreNewEntriesAsync 见接口注释。整个流程（读设置、解析 id、去重、打分）都放到后台
// goroutine 里，入库调用只做一次浅拷贝就立刻返回，保证「异步、不阻塞」。
func (s *qualityAutoScorer) ScoreNewEntriesAsync(ctx context.Context, feedID int64, entries []model.Entry) {
	if s == nil || len(entries) == 0 {
		return
	}
	// 拷贝一份，避免调用方之后复用/改写这个切片。
	pending := make([]model.Entry, len(entries))
	copy(pending, entries)

	// 用脱离入库 ctx 的后台 context：入库请求可能先结束/被取消，这里要独立跑完，
	// 同时受整体超时约束，避免无界占用。
	bg, cancel := context.WithTimeout(context.WithoutCancel(ctx), qualityAutoScoreTimeout)
	go func() {
		defer cancel()
		s.scoreEntries(bg, feedID, pending)
	}()
}

// scoreEntries 是后台真正干活的部分：前置条件 → hash 解析 id → 去重 → 限量 → 有界并发打分。
func (s *qualityAutoScorer) scoreEntries(ctx context.Context, feedID int64, entries []model.Entry) {
	if s.ai == nil || s.quality == nil || s.resolver == nil || s.settings == nil {
		return
	}
	if !s.enabled(ctx) {
		return
	}

	hashes := make([]string, 0, len(entries))
	byHash := make(map[string]model.Entry, len(entries))
	for _, entry := range entries {
		if entry.Hash == "" {
			continue
		}
		if _, ok := byHash[entry.Hash]; ok {
			continue
		}
		byHash[entry.Hash] = entry
		hashes = append(hashes, entry.Hash)
	}
	if len(hashes) == 0 {
		return
	}

	idsByHash, err := s.resolver.GetIDsByHashes(ctx, feedID, hashes)
	if err != nil {
		logger.Warn("quality auto score resolve ids failed", "module", "service", "action", "resolve", "resource", "ai_quality", "result", "failed", "feed_id", feedID, "error", err)
		return
	}

	// 按 entries 顺序收敛成 (id, entry) 列表，丢弃解析不到 id 的。
	type target struct {
		id    int64
		entry model.Entry
	}
	targets := make([]target, 0, len(entries))
	ids := make([]int64, 0, len(entries))
	for _, hash := range hashes {
		id, ok := idsByHash[hash]
		if !ok || id <= 0 {
			continue
		}
		targets = append(targets, target{id: id, entry: byHash[hash]})
		ids = append(ids, id)
	}
	if len(targets) == 0 {
		return
	}

	// 去重：已经有质量记录的条目跳过，不再重复花钱。
	if existing, getErr := s.quality.GetBatch(ctx, ids); getErr != nil {
		logger.Warn("quality auto score load existing failed", "module", "service", "action", "load", "resource", "ai_quality", "result", "failed", "error", getErr)
	} else if len(existing) > 0 {
		filtered := targets[:0]
		for _, t := range targets {
			if _, ok := existing[t.id]; ok {
				continue
			}
			filtered = append(filtered, t)
		}
		targets = filtered
	}
	if len(targets) == 0 {
		return
	}
	if len(targets) > qualityAutoScoreMaxEntries {
		logger.Info("quality auto score truncated", "module", "service", "action", "score", "resource", "ai_quality", "result", "skipped", len(targets)-qualityAutoScoreMaxEntries, "limit", qualityAutoScoreMaxEntries)
		targets = targets[:qualityAutoScoreMaxEntries]
	}

	var mu sync.Mutex
	scoredIDs := make([]int64, 0, len(targets))
	group, gctx := errgroup.WithContext(ctx)
	group.SetLimit(qualityAutoScoreConcurrency)
	for _, t := range targets {
		t := t
		entry := t.entry
		entry.ID = t.id
		group.Go(func() error {
			if _, scoreErr := ScoreEntryToRepo(gctx, s.ai, s.quality, entry); scoreErr != nil {
				logger.Warn("quality auto score failed", "module", "service", "action", "score", "resource", "ai_quality", "result", "failed", "entry_id", t.id, "error", scoreErr)
				return nil
			}
			mu.Lock()
			scoredIDs = append(scoredIDs, t.id)
			mu.Unlock()
			return nil
		})
	}
	_ = group.Wait()

	// 打分成功后补跑「含 ai_quality_* 条件」的规则动作：入库时这些规则因未打分不命中，
	// 异步打分完成后需再给它们一次机会（否则 quality<40 → mute 这类规则永远不生效）。
	if s.reapplier != nil && len(scoredIDs) > 0 {
		if _, err := s.reapplier.ReapplyQualityRules(ctx, scoredIDs); err != nil {
			logger.Warn("quality auto score reapply rules failed", "module", "service", "action", "reapply", "resource", "filter", "result", "failed", "error", err)
		}
	}
}

// enabled 判断是否该自动打分：开关打开 + 质量打分场景能解析到可用提供商。
func (s *qualityAutoScorer) enabled(ctx context.Context) bool {
	settings, err := s.settings.GetAISettings(ctx)
	if err != nil {
		logger.Warn("quality auto score read settings failed", "module", "service", "action", "load", "resource", "ai_settings", "result", "failed", "error", err)
		return false
	}
	if settings == nil || !settings.QualityAutoScore {
		return false
	}
	return s.ai.QualitySceneReady(ctx)
}
