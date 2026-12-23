package service

import (
	"context"
	"fmt"
	"strings"
	"time"

	"krss/backend/internal/repository"
)

// 行为偏好归纳（推荐视图 v1 · P）的边界：两类样本各取 ≤20；归纳结果 ≤200 字（learned 设置键 ≤300 字上限）；
// learned 超过 24h 且有更新信号才重学；归纳失败不动旧值。
const (
	profileLearnSampleLimit = 20
	profileLearnMaxChars    = 200
	profileLearnMaxLines    = 5
	profileLearnFreshness   = 24 * time.Hour
)

// LearnProfileResult 一次行为偏好归纳的结果。
type LearnProfileResult struct {
	Learned   string
	LearnedAt string
	Positive  int
	Negative  int
}

// ProfileLearner 从阅读行为归纳偏好短句。
type ProfileLearner interface {
	// LearnReadingProfile 带 24h / 新信号门槛（rescore 自动学习 best-effort 用）。
	LearnReadingProfile(ctx context.Context) (*LearnProfileResult, error)
	// LearnReadingProfileNow 绕过门槛强制归纳（手动触发 /ai/reading-profile/learn 用）。
	LearnReadingProfileNow(ctx context.Context) (*LearnProfileResult, error)
}

// profileStore 画像设置窄接口（手写段 + learned 段分开读写）。
type profileStore interface {
	GetReadingProfile(ctx context.Context) (*ReadingProfile, error)
	SetReadingProfileLearned(ctx context.Context, learned, learnedAt string) error
}

// profileCompleter 聊天模型窄接口（复用现有 AIService.Complete）。
type profileCompleter interface {
	Complete(ctx context.Context, systemPrompt, content string) (string, error)
}

// profileEntryRepository 归纳样本与最新信号的窄接口。
type profileEntryRepository interface {
	ListRecentFeedbackSamples(ctx context.Context, positiveLimit, negativeLimit int) ([]repository.FeedbackSample, error)
	LatestFeedbackSignalAt(ctx context.Context) (*time.Time, error)
}

type profileLearnerService struct {
	store     profileStore
	entries   profileEntryRepository
	completer profileCompleter
}

// NewProfileLearner 建行为偏好归纳器；依赖都用窄接口，便于黑盒单测替身。
func NewProfileLearner(store profileStore, entries profileEntryRepository, completer profileCompleter) ProfileLearner {
	return &profileLearnerService{store: store, entries: entries, completer: completer}
}

// LearnReadingProfile 按门槛判断是否需要重学；不需要重学时原样返回当前 learned；
// 需要则取样本 → 模型归纳 → 落库 learned 段。归纳 / 落库失败返回错误，不动旧值。
func (s *profileLearnerService) LearnReadingProfile(ctx context.Context) (*LearnProfileResult, error) {
	profile, err := s.store.GetReadingProfile(ctx)
	if err != nil {
		return nil, err
	}
	latest, err := s.entries.LatestFeedbackSignalAt(ctx)
	if err != nil {
		return nil, err
	}
	if !profileNeedsLearning(profile, latest) {
		return &LearnProfileResult{Learned: profile.Learned, LearnedAt: profile.LearnedAt}, nil
	}
	return s.runLearn(ctx)
}

// LearnReadingProfileNow 绕过 24h / 新信号门槛，立即取样本归纳并落库。
func (s *profileLearnerService) LearnReadingProfileNow(ctx context.Context) (*LearnProfileResult, error) {
	return s.runLearn(ctx)
}

// runLearn 取样本 → 模型归纳 → 落库 learned 段；无样本返回 ErrInvalid；归纳 / 落库失败不动旧值。
func (s *profileLearnerService) runLearn(ctx context.Context) (*LearnProfileResult, error) {
	samples, err := s.entries.ListRecentFeedbackSamples(ctx, profileLearnSampleLimit, profileLearnSampleLimit)
	if err != nil {
		return nil, err
	}
	var positive, negative []repository.FeedbackSample
	for _, sample := range samples {
		if sample.Positive {
			positive = append(positive, sample)
		} else {
			negative = append(negative, sample)
		}
	}
	if len(positive) == 0 && len(negative) == 0 {
		return nil, ErrInvalid
	}

	learned, err := s.summarize(ctx, positive, negative)
	if err != nil {
		return nil, err
	}
	learnedAt := time.Now().UTC().Format(time.RFC3339)
	if err := s.store.SetReadingProfileLearned(ctx, learned, learnedAt); err != nil {
		return nil, err
	}
	return &LearnProfileResult{Learned: learned, LearnedAt: learnedAt, Positive: len(positive), Negative: len(negative)}, nil
}

// profileNeedsLearning 重学门槛：无任何反馈信号不学；learned_at 为空 / 不可解析直接学；
// 24h 内不学；超过 24h 且最新信号晚于 learned_at 才重学。
func profileNeedsLearning(profile *ReadingProfile, latest *time.Time) bool {
	if latest == nil {
		return false
	}
	if strings.TrimSpace(profile.LearnedAt) == "" {
		return true
	}
	t, err := time.Parse(time.RFC3339, profile.LearnedAt)
	if err != nil {
		return true
	}
	if time.Since(t) < profileLearnFreshness {
		return false
	}
	return latest.After(t)
}

// summarize 把两类样本拼成提示词，调聊天模型归纳偏好短句；返回规范化后的文本（≤300 字）。
func (s *profileLearnerService) summarize(ctx context.Context, positive, negative []repository.FeedbackSample) (string, error) {
	system := "你是读者阅读画像助手。根据用户最近星标/读完的文章（正例）与静音/折叠/不感兴趣的文章（负例），" +
		"归纳 3–5 条中文偏好短句，描述用户爱看什么类型的内容；每条一行、不超过 20 字，总字数 ≤200 字。" +
		"只输出短句清单，不要解释、不要标题、不要 markdown 编号以外的格式。"
	content := buildSamplesPrompt(positive, negative)
	raw, err := s.completer.Complete(ctx, system, content)
	if err != nil {
		return "", err
	}
	learned := normalizeLearned(raw)
	if learned == "" {
		return "", ErrInvalid
	}
	return learned, nil
}

// buildSamplesPrompt 拼正例 / 负例清单；负例附命中规则名（能拿到 filter_name 就拿）。
func buildSamplesPrompt(positive, negative []repository.FeedbackSample) string {
	var b strings.Builder
	b.WriteString("【喜欢 / 读完】\n")
	if len(positive) == 0 {
		b.WriteString("（无）\n")
	}
	for i, sample := range positive {
		fmt.Fprintf(&b, "%d. 《%s》%s\n", i+1, sample.Title, sample.FeedTitle)
	}
	b.WriteString("\n【不喜欢】\n")
	if len(negative) == 0 {
		b.WriteString("（无）\n")
	}
	for i, sample := range negative {
		fmt.Fprintf(&b, "%d. 《%s》%s", i+1, sample.Title, sample.FeedTitle)
		if strings.TrimSpace(sample.FilterName) != "" {
			fmt.Fprintf(&b, "（规则：%s）", sample.FilterName)
		}
		b.WriteString("\n")
	}
	return b.String()
}

// normalizeLearned 清洗模型输出：去前缀/编号、去空去重、最多 5 行、总字数 ≤300。
func normalizeLearned(raw string) string {
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	out := make([]string, 0, profileLearnMaxLines)
	seen := make(map[string]struct{})
	for _, line := range lines {
		t := strings.TrimSpace(line)
		t = listPrefixRe.ReplaceAllString(t, "")
		t = strings.TrimPrefix(t, "-")
		t = strings.TrimPrefix(t, "•")
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
		if len(out) >= profileLearnMaxLines {
			break
		}
	}
	joined := strings.Join(out, "\n")
	if runes := []rune(joined); len(runes) > profileLearnMaxChars {
		joined = string(runes[:profileLearnMaxChars])
	}
	return joined
}
