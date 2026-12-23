package service

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"krss/backend/internal/service/ai"
)

// 阅读判定（阅读判定层 v1 §1.3）：正文截断 ≤4000 rune，单次调用 30s 超时。
const (
	decisionTruncateRunes = 4000
	decisionCallTimeout    = 30 * time.Second
)

// ReadingDecisionScore 一次阅读判定的归一结果：want 阅读价值 0..1；skipProb 命中「不想看」概率 0..1；
// Confidence 两次答案里有值的那个；Model 判定所用模型；Topic 命中画像 interests 的主题原文（none/越界存空串）。
type ReadingDecisionScore struct {
	Want       float64 `json:"want"`
	SkipProb   float64 `json:"skipProb"`
	Confidence float64 `json:"confidence"`
	Model      string  `json:"model"`
	Topic      string  `json:"topic"`
}

// JudgeReadingDecision 见接口注释。画像（手写两段 + learned）都空、场景非 TypeSafe 都按 fail open 返回 (nil, nil)，
// 不写表、不报错；只有真正出请求 / 解析响应失败才返回 error。
func (s *aiService) JudgeReadingDecision(ctx context.Context, title, content, interests, skip, learned string) (*ReadingDecisionScore, error) {
	if strings.TrimSpace(interests) == "" && strings.TrimSpace(skip) == "" && strings.TrimSpace(learned) == "" {
		return nil, nil
	}
	cfg, err := s.getAIConfigForScene(ctx, SceneQuality)
	if err != nil {
		return nil, err
	}
	if cfg.Provider != ai.ProviderTypeSafe {
		return nil, nil
	}
	// 正文先去标签再截断：避免 HTML 标签噪声挤占 4000 rune 预算、干扰判定。
	// truncateRunes 会在截断时追加省略号，这里留 1 位余量，确保送判正文 ≤4000 rune。
	trimmed := truncateRunes(strings.TrimSpace(ai.HTMLToText(content)), decisionTruncateRunes-1)
	reqCtx, cancel := context.WithTimeout(ctx, decisionCallTimeout)
	defer cancel()

	target := aiTargetURL(cfg)
	httpClient := s.aiHTTPClient(ctx, target, 0)
	provider, err := ai.NewTypeSafeProvider(cfg.APIKey, cfg.BaseURL, cfg.Model, httpClient)
	if err != nil {
		return nil, err
	}
	provider.SetProxyLabel(s.aiProxyLabel(ctx, target, 0))

	// 画像三段必须都在请求里：并入 state，问题 instructions 再带一遍兴趣、排除边界与行为学到的偏好。
	state := map[string]any{
		"title":     title,
		"content":   trimmed,
		"interests": interests,
		"skip":      skip,
		"learned":   learned,
	}
	topics := SplitInterestTopics(interests)
	questions := buildDecisionTypeSafeQuestions(interests, skip, learned, topics)
	resp, err := provider.Ask(reqCtx, state, questions)
	if err != nil {
		return nil, err
	}
	if resp == nil {
		return nil, fmt.Errorf("TypeSafe 返回空响应")
	}
	return composeReadingDecision(resp.Answers, cfg.Model, topics), nil
}

// ReadingDecisionSceneReady 阅读判定场景是否解析得到 TypeSafe 提供商。画像是否为空由触发侧再判。
func (s *aiService) ReadingDecisionSceneReady(ctx context.Context) bool {
	cfg, err := s.getAIConfigForScene(ctx, SceneQuality)
	if err != nil {
		return false
	}
	return cfg.Provider == ai.ProviderTypeSafe
}

// listPrefixRe 行首列表前缀：数字编号（1. / 12)）或项目符号（- / •）。
var listPrefixRe = regexp.MustCompile(`^\d+\s*[.)]\s*`)

// SplitInterestTopics 把手写 interests 段落拆成主题清单（判定多问一个 choice 用）。
// 按行拆：trim、去行首列表前缀（- / • / 数字编号）、每条 ≤40 字、最多 8 条、去空去重。
func SplitInterestTopics(interests string) []string {
	lines := strings.Split(interests, "\n")
	topics := make([]string, 0, 8)
	seen := make(map[string]struct{})
	for _, line := range lines {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		t = strings.TrimPrefix(t, "-")
		t = strings.TrimPrefix(t, "•")
		t = strings.TrimSpace(t)
		t = listPrefixRe.ReplaceAllString(t, "")
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if runes := []rune(t); len(runes) > 40 {
			t = string(runes[:40])
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		topics = append(topics, t)
		if len(topics) >= 8 {
			break
		}
	}
	return topics
}

// buildDecisionTypeSafeQuestions 阅读判定的类型化问题：
//   - want：score，4 档有序 criteria（不想看 / 可有可无 / 想读 / 必读）；
//   - skip：noul，是否命中画像「不想看」里描述的内容；
//   - topic：choice，仅当 interests 拆出 ≥2 条主题时多问一个，命中哪一条（none = 都不是）。
func buildDecisionTypeSafeQuestions(interests, skip, learned string, topics []string) map[string]ai.SystemOneQuestion {
	interestLine := "想看的内容：" + interests
	if learned = strings.TrimSpace(learned); learned != "" {
		interestLine += "。从行为学到的偏好：" + learned + "（可能有误，与手写画像冲突以手写为准）"
	}
	questions := map[string]ai.SystemOneQuestion{
		"want": {
			Type: "score",
			Instructions: "结合读者画像判断这篇文章的阅读价值。" + interestLine + "。不想看的内容：" + skip + "。" +
				"criteria 从低到高：不想看 / 可有可无 / 想读 / 必读；命中「不想看」排除边界的内容判低，兴趣与排除边界以画像两段为准。",
			Criteria: []string{"不想看", "可有可无", "想读", "必读"},
		},
		"skip": {
			Type: "noul",
			Instructions: "这篇内容是否命中画像『不想看』里描述的内容。电平越高=越命中；命中排除边界的内容判高。",
		},
	}
	if len(topics) >= 2 {
		criteria := make(map[string]string, len(topics)+1)
		for i, topic := range topics {
			criteria[fmt.Sprintf("t%d", i)] = topic
		}
		criteria["none"] = "以上都不是 / 主要是其他内容"
		questions["topic"] = ai.SystemOneQuestion{
			Type:         "choice",
			Instructions: "这篇文章最贴合画像里的哪一条主题？都不贴合选 none。",
			Criteria:     criteria,
		}
	}
	return questions
}

// composeReadingDecision 从 System One 答案归一出 want / skipProb / confidence / model / topic。
func composeReadingDecision(answers map[string]ai.SystemOneAnswer, model string, topics []string) *ReadingDecisionScore {
	wantAns := answers["want"]
	skipAns := answers["skip"]
	topicAns := answers["topic"]
	return &ReadingDecisionScore{
		Want:       clamp01(wantFromAnswer(wantAns)),
		SkipProb:   clamp01(noulOf(skipAns)),
		Confidence: decisionConfidence(wantAns, skipAns),
		Model:      model,
		Topic:      parseTopicChoice(topics, topicAns.Choice),
	}
}

// parseTopicChoice 解析 topic choice 答案：none / 越界 / 非法 key 都返回空串。
func parseTopicChoice(topics []string, choice string) string {
	choice = strings.TrimSpace(choice)
	if choice == "" || choice == "none" {
		return ""
	}
	if !strings.HasPrefix(choice, "t") {
		return ""
	}
	idx, err := strconv.Atoi(strings.TrimPrefix(choice, "t"))
	if err != nil || idx < 0 || idx >= len(topics) {
		return ""
	}
	return topics[idx]
}

// wantFromAnswer 取 want 分值：
//  1. 有 probabilities 时按 Σ p_i·i/(n-1) 概率加权（再按概率和归一）；
//  2. 取不到分布时按 score 归一兜底（score/(n-1)，n 取 legend 档位数，缺省 4）。
func wantFromAnswer(ans ai.SystemOneAnswer) float64 {
	if len(ans.Probabilities) > 0 {
		n := decisionCriteriaCount(ans)
		if n > 1 {
			var sum, weighted float64
			for k, p := range ans.Probabilities {
				idx, err := strconv.Atoi(k)
				if err != nil {
					continue
				}
				sum += p
				weighted += p * float64(idx) / float64(n-1)
			}
			if sum > 0 {
				return weighted / sum
			}
		}
	}
	if ans.Score != nil {
		n := decisionCriteriaCount(ans)
		if n > 1 {
			return clamp01(*ans.Score / float64(n-1))
		}
		return clamp01(*ans.Score)
	}
	return 0
}

// decisionCriteriaCount 从 legend 档位键推断档位数；legend 缺失按 want 问题的 4 档兜底。
func decisionCriteriaCount(ans ai.SystemOneAnswer) int {
	if len(ans.Legend) > 0 {
		n := 0
		for k := range ans.Legend {
			if idx, err := strconv.Atoi(k); err == nil && idx+1 > n {
				n = idx + 1
			}
		}
		if n > 1 {
			return n
		}
	}
	return 4
}

// decisionConfidence 取两次答案里有值的那个置信度：优先 want，其次 skip。
func decisionConfidence(want, skip ai.SystemOneAnswer) float64 {
	if want.Confidence != nil {
		return *want.Confidence
	}
	if skip.Confidence != nil {
		return *skip.Confidence
	}
	return 0
}

// clamp01 把概率/分值夹到 0..1。
func clamp01(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}
