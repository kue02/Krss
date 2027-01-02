package service_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"
)

// —— rubric v2：输入清洗 / 无信号 / 概率 / 证据落地 端到端回归 ——

func newQualityServiceStub(t *testing.T, baseURL string) service.AIService {
	t.Helper()
	repo := newSettingsRepoStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "k"
	repo.data["ai.model"] = "gpt-4o-mini"
	repo.data["ai.scene_quality"] = ""
	if baseURL != "" {
		repo.data["ai.base_url"] = baseURL
	}
	return service.NewAIService(
		&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
		repo, ai.NewRateLimiter(100),
	)
}

// fakeModelServer 兼容 OpenAI Responses 与 chat/completions 两种形状，记录系统提示词与最后一条请求体。
type fakeModelServer struct {
	srv      *httptest.Server
	system   string
	lastBody string
}

func newFakeModelServer(t *testing.T, content string) *fakeModelServer {
	t.Helper()
	f := &fakeModelServer{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		body, _ := io.ReadAll(r.Body)
		_ = r.Body.Close()
		f.lastBody = string(body)
		if strings.HasSuffix(r.URL.Path, "/responses") {
			var req struct {
				Instructions string `json:"instructions"`
			}
			_ = json.Unmarshal(body, &req)
			f.system = req.Instructions
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "resp_1", "object": "response", "status": "completed",
				"output": []map[string]any{{
					"type": "message", "id": "msg_1", "status": "completed", "role": "assistant",
					"content": []map[string]any{{"type": "output_text", "text": content, "annotations": []any{}}},
				}},
			})
			return
		}
		var req struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(body, &req)
		for _, m := range req.Messages {
			if m.Role == "system" {
				f.system = m.Content
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"index": 0, "message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	f.srv = srv
	t.Cleanup(srv.Close)
	return f
}

// TestQualityModel_NoSignal rubric 形态但无有效维度分且无整体分 → ErrQualityNoValidSignal（未打分，不落 0 分）。
func TestQualityModel_NoSignal(t *testing.T) {
	srv := newFakeModelServer(t, `{"dimensions":{},"category":"教程"}`)
	svc := newQualityServiceStub(t, srv.srv.URL)
	_, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容。")
	require.ErrorIs(t, err, service.ErrQualityNoValidSignal)
}

// TestQualityModel_ProbInvalidFallsBack 越界概率回退布尔，记 invalid，不写假证据。
func TestQualityModel_ProbInvalidFallsBack(t *testing.T) {
	content := `{
		"dimensions":{"value":{"score":4},"originality":{"score":4},"readability":{"score":4},"relevance":{"score":4},"promotion":{"score":0}},
		"category":"教程","is_ad":true,"is_clickbait":true,
		"ad_prob":50,"clickbait_prob":-1
	}`
	srv := newFakeModelServer(t, content)
	svc := newQualityServiceStub(t, srv.srv.URL)
	score, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容。")
	require.NoError(t, err)
	require.True(t, score.IsAd)
	require.InDelta(t, 1, score.AdProb, 1e-9)
	require.True(t, score.IsClickbait)
	require.InDelta(t, 1, score.ClickbaitProb, 1e-9)
	probSource, ok := score.Details["probSource"].(map[string]string)
	require.True(t, ok)
	require.Equal(t, "invalid", probSource["is_ad"])
	require.Equal(t, "invalid", probSource["is_clickbait"])
	_, hasAdEv := score.Details["adEvidence"]
	require.False(t, hasAdEv)
	_, hasCbEv := score.Details["clickbaitEvidence"]
	require.False(t, hasCbEv)
}

// TestQualityModel_EvidenceCapAllFabricated 证据全部未落地时，overall 不能把 final 抬到 weighted 之上。
func TestQualityModel_EvidenceCapAllFabricated(t *testing.T) {
	content := `{
		"dimensions":{"value":{"score":3},"originality":{"score":2},"readability":{"score":3},"relevance":{"score":3},"promotion":{"score":1}},
		"overall":5,"category":"教程",
		"evidence":["这段完全不存在于正文里的胡编引文 ABCXYZ"]
	}`
	srv := newFakeModelServer(t, content)
	svc := newQualityServiceStub(t, srv.srv.URL)
	score, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容，包含具体细节。")
	require.NoError(t, err)
	require.Equal(t, true, score.Details["evidenceCapApplied"])
	require.Equal(t, score.Details["weighted"], score.Details["final"])
	require.Equal(t, false, score.Details["evidenceGrounded"])
}

// TestQuality_NoiseContent 纯噪声 / 空内容走共享护栏，返回 ErrEntryContentUnavailable，不落 0 分。
func TestQuality_NoiseContent(t *testing.T) {
	svc := newQualityServiceStub(t, "")
	for _, content := range []string{
		"",
		"https://example.com/article/123",
		"点击这里 阅读原文 关注我们 扫码领取优惠码",
		"🎉🎉🎉 👍👍  ",
	} {
		_, err := svc.JudgeQuality(context.Background(), "标题", content)
		require.ErrorIs(t, err, service.ErrEntryContentUnavailable)
	}
}

// TestQualityModel_EvidenceMixed 部分引文落地、部分编造：只保留落地引文，剔除编造项。
func TestQualityModel_EvidenceMixed(t *testing.T) {
	content := `{
		"dimensions":{"value":{"score":3},"originality":{"score":3},"readability":{"score":3},"relevance":{"score":3},"promotion":{"score":0}},
		"category":"教程",
		"evidence":["包含具体细节","完全编造不存在的句子XYZ"]
	}`
	srv := newFakeModelServer(t, content)
	svc := newQualityServiceStub(t, srv.srv.URL)
	score, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容，包含具体细节。")
	require.NoError(t, err)
	ev, _ := score.Details["evidence"].([]string)
	require.Equal(t, []string{"包含具体细节"}, ev)
	rej, _ := score.Details["evidenceRejected"].([]string)
	require.Equal(t, []string{"完全编造不存在的句子XYZ"}, rej)
	require.Equal(t, true, score.Details["evidenceGrounded"])
	_, capped := score.Details["evidenceCapApplied"]
	require.False(t, capped)
}

// TestQualityModel_LegacyZeroQualityIsNoSignal 旧最小 JSON {"quality":0} 视为无有效信号（未打分 ≠ 0 分）。
func TestQualityModel_LegacyZeroQualityIsNoSignal(t *testing.T) {
	srv := newFakeModelServer(t, `{"quality":0,"category":"教程"}`)
	svc := newQualityServiceStub(t, srv.srv.URL)
	_, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容。")
	require.ErrorIs(t, err, service.ErrQualityNoValidSignal)
}

// TestQualityModel_OverallOnlySource 普通模型只有 overall 时标明 source=overall-only。
func TestQualityModel_OverallOnlySource(t *testing.T) {
	srv := newFakeModelServer(t, `{"overall":4,"category":"教程"}`)
	svc := newQualityServiceStub(t, srv.srv.URL)
	score, err := svc.JudgeQuality(context.Background(), "标题", "一段足以构成正文的真实内容。")
	require.NoError(t, err)
	require.Equal(t, 80, score.Quality)
	require.Equal(t, "overall-only", score.Details["source"])
}

// TestQualityModel_InputCleanedAndTruncated 送模型的正文经过清洗；details.input 记录字符数与截断策略。
func TestQualityModel_InputCleanedAndTruncated(t *testing.T) {
	content := `{
		"dimensions":{"value":{"score":4},"originality":{"score":4},"readability":{"score":4},"relevance":{"score":4},"promotion":{"score":0}},
		"category":"教程"
	}`
	srv := newFakeModelServer(t, content)
	svc := newQualityServiceStub(t, srv.srv.URL)
	html := `<script>bad()</script><nav>导航 首页</nav><p>真实正文：这篇文章讲了一个完整的实践过程。</p><footer>版权所有 © 2026</footer>`
	score, err := svc.JudgeQuality(context.Background(), "真实标题", html)
	require.NoError(t, err)
	require.NotContains(t, srv.lastBody, "<script>")
	require.NotContains(t, srv.lastBody, "bad()")
	require.Contains(t, srv.lastBody, "真实正文")
	in, ok := score.Details["input"].(map[string]any)
	require.True(t, ok)
	require.NotZero(t, in["rawChars"])
	require.NotZero(t, in["cleanedChars"])
	require.NotZero(t, in["inputChars"])
	require.Equal(t, "full", in["truncation"])
}

// TestTypeSafe_PromotionInstructionDirection promotion 指令方向与锚点一致：分越高=推广越重。
func TestTypeSafe_PromotionInstructionDirection(t *testing.T) {
	runRubricCase(t, rubricCase{
		name:    "promotion-direction",
		title:   "标题",
		content: "真实正文内容，足以构成一条可读条目。",
		response: `{"answers":{
			"quality":{"type":"score","score":3.0},
			"value":{"type":"score","score":4.0},
			"originality":{"type":"score","score":3.0},
			"readability":{"type":"score","score":4.0},
			"relevance":{"type":"score","score":4.0},
			"promotion":{"type":"score","score":1.0},
			"category":{"type":"choice","choice":"教程"},
			"is_ad":{"type":"noul","noul":0.1},
			"is_clickbait":{"type":"noul","noul":0.1}
		}}`,
		check: func(t *testing.T, score *service.QualityScore, questions map[string]rubricQuestion, _ map[string]any) {
			promo, ok := questions["promotion"]
			require.True(t, ok)
			require.Contains(t, promo.Instructions, "分越高=推广越重")
			require.NotContains(t, promo.Instructions, "越不像推广")
			_, hasGuards := score.Details["guardrails"]
			require.False(t, hasGuards)
		},
	})
}
