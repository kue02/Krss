package service

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/kue02/krss/sdk/plugin"
	"github.com/stretchr/testify/require"
	"krss/backend/internal/service/ai"
)

// —— rubric v2：分类归一 / 证据落地 / 护栏 / 截断 / 概率口径 内部单测 ——

func TestNormalizeQualityCategory(t *testing.T) {
	cases := []struct {
		raw      string
		category string
		rawOut   string
	}{
		{"教程", "教程", ""},
		{" 评测 ", "评测", ""},
		{"", "未分类", ""},
		{"推广软文", "未分类", "推广软文"},
		{"不知道是啥", "未分类", "不知道是啥"},
	}
	for _, tc := range cases {
		category, rawOut := normalizeQualityCategory(tc.raw)
		require.Equal(t, tc.category, category, "raw=%q", tc.raw)
		require.Equal(t, tc.rawOut, rawOut, "raw=%q", tc.raw)
	}
}

func TestGroundQualityEvidence(t *testing.T) {
	title := "实测：RealWorld 客户端体验"
	body := "我在广州排了两小时队，实测了 37 家店。客户端启动很快，交互流畅。"

	// 逐字引文命中。
	_, rejected, total, sup, rej := groundQualityEvidence(
		[]string{"我在广州排了两小时队，实测了 37 家店"}, title, body)
	require.Equal(t, 1, total)
	require.Equal(t, 1, sup)
	require.Equal(t, 0, rej)
	require.Empty(t, rejected)

	// 空格 / 标点 / 大小写差异仍命中。
	_, rejected, total, sup, _ = groundQualityEvidence(
		[]string{"real world", "实测了 37 家店"}, title, body)
	require.Equal(t, 2, total)
	require.Equal(t, 2, sup)
	require.Empty(t, rejected)

	// 编造引文被拒。
	_, rejected, _, sup, rej = groundQualityEvidence(
		[]string{"完全不存在的胡编乱造句子"}, title, body)
	require.Equal(t, 0, sup)
	require.Equal(t, 1, rej)
	require.Contains(t, rejected, "完全不存在的胡编乱造句子")
}

func TestApplyQualityGuards_ClickbaitRelevance(t *testing.T) {
	// 标题党命中但 relevance=4（标题正文高度一致）→ relevance 降到 2。
	scores := map[string]float64{"value": 4, "originality": 4, "readability": 4, "relevance": 4, "promotion": 0}
	guards, adjusted, weighted, final := applyQualityGuards(scores, nil, false, true)
	require.Contains(t, guards, "relevance-lowered-clickbait")
	require.Equal(t, float64(2), adjusted["relevance"])
	// relevance 被降到 2 后 weighted 应低于满分。
	require.Less(t, weighted, 100)
	require.Equal(t, weighted, final)
}

func TestApplyQualityGuards_AdCap(t *testing.T) {
	// 广告且 promotion=3（纯推广）→ final 上限 40。
	scores := map[string]float64{"value": 4, "originality": 4, "readability": 4, "relevance": 4, "promotion": 3}
	overall := 100
	guards, _, _, final := applyQualityGuards(scores, &overall, true, false)
	require.Contains(t, guards, "promotion-ad-final-cap")
	require.NotContains(t, guards, "promotion-raised-ad")
	require.LessOrEqual(t, final, 40)
}

func TestTruncateQualityBody_TailPreserved(t *testing.T) {
	// 构造超长正文：开头若干段 + 末尾独有结论短语。
	body := make([]rune, 0, qualityTruncateRunes*2)
	for i := 0; i < 260; i++ {
		body = append(body, []rune("这是中间段落的填充内容，重复多次以撑长正文篇幅。")...)
	}
	body = append(body, []rune("最终结论：本方案在压测下达到了预期的稳定性目标。")...)
	truncated, truncatedOK, _ := truncateQualityBody(string(body), qualityTruncateRunes)
	require.True(t, truncatedOK)
	require.NotEmpty(t, truncated)
	require.LessOrEqual(t, utf8.RuneCountInString(truncated), qualityTruncateRunes)
	require.Contains(t, truncated, "最终结论：本方案在压测下达到了预期的稳定性目标")

	// 单段无标点超长正文：头尾都保留且不超预算。
	longSingle := strings.Repeat("甲", 4000) + "末尾结论标记" + strings.Repeat("乙", 2000)
	outSingle, okSingle, strategySingle := truncateQualityBody(longSingle, qualityTruncateRunes)
	require.True(t, okSingle)
	require.NotEqual(t, "full", strategySingle)
	require.LessOrEqual(t, utf8.RuneCountInString(outSingle), qualityTruncateRunes)
	require.Contains(t, outSingle, "甲")
	require.Contains(t, outSingle, "末尾结论标记")

	// 短文全文保留。
	short := "一段很短的正文，不需要截断。"
	out, ok, strategy := truncateQualityBody(short, qualityTruncateRunes)
	require.False(t, ok)
	require.Equal(t, "full", strategy)
	require.Equal(t, short, out)
}

func TestQualityProbResult(t *testing.T) {
	// 有效 0-1 概率采信为 model。
	p := qualityModelPayload{AdProb: ptrFloat(0.83), IsAd: false}
	prob, source, ev := p.probResult("is_ad", false)
	require.InDelta(t, 0.83, prob, 1e-9)
	require.Equal(t, "model", source)
	require.NotNil(t, ev)

	// 越界 50 回退布尔，source=invalid，不带证据。
	p = qualityModelPayload{AdProb: ptrFloat(50), IsAd: true}
	prob, source, ev = p.probResult("is_ad", true)
	require.InDelta(t, 1, prob, 1e-9)
	require.Equal(t, "invalid", source)
	require.Nil(t, ev)

	// 越界 -1 同样 invalid。
	p = qualityModelPayload{ClickbaitPr: ptrFloat(-1), IsClickbait: true}
	prob, source, ev = p.probResult("is_clickbait", true)
	require.InDelta(t, 1, prob, 1e-9)
	require.Equal(t, "invalid", source)
	require.Nil(t, ev)

	// NaN 按 invalid 处理。
	p = qualityModelPayload{AdProb: ptrFloat(math.NaN()), IsAd: false}
	prob, source, _ = p.probResult("is_ad", false)
	require.InDelta(t, 0, prob, 1e-9)
	require.Equal(t, "invalid", source)

	// 缺省回退布尔 boolean-only。
	p = qualityModelPayload{IsAd: true, IsClickbait: false}
	prob, source, ev = p.probResult("is_ad", true)
	require.InDelta(t, 1, prob, 1e-9)
	require.Equal(t, "boolean-only", source)
	require.Nil(t, ev)
}

func ptrFloat(v float64) *float64 { return &v }

// —— 插件协议：scoreScale 量纲 / 分类归一 / 清洗输入 / 非法结果回落 ——

type qualityV2Invoker struct {
	selected bool
	payload  plugin.CapabilityResult
	err      error
	captured plugin.QualityRequest
}

func (f *qualityV2Invoker) HasSelected(_ context.Context, _ string) bool { return f.selected }
func (f *qualityV2Invoker) Invoke(_ context.Context, _ string, payload any) (plugin.CapabilityResult, error) {
	if req, ok := payload.(plugin.QualityRequest); ok {
		f.captured = req
	}
	return f.payload, f.err
}

func newQualityV2Service() *aiService {
	svc := NewAIService(nil, nil, nil, nil, ai.NewRateLimiter(100))
	return svc.(*aiService)
}

func TestQualityPlugin_ScoreScale(t *testing.T) {
	cases := []struct {
		name      string
		resp      plugin.QualityResponse
		expect    int
		scaleDump string
	}{
		{"0-100 原样", plugin.QualityResponse{Score: 1, ScoreScale: "0-100"}, 1, "0-100"},
		{"0-1 乘 100", plugin.QualityResponse{Score: 0.85, ScoreScale: "0-1"}, 85, "0-1"},
		{"缺省按 0-100", plugin.QualityResponse{Score: 1}, 1, "default-0-100"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			payload, _ := json.Marshal(tc.resp)
			inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{Payload: payload}}
			SetProviderInvoker(inv)
			defer SetProviderInvoker(nil)

			svc := newQualityV2Service()
			score, err := svc.JudgeQuality(context.Background(), "标题", "正文")
			require.NoError(t, err)
			require.Equal(t, tc.expect, score.Quality)
			require.Equal(t, tc.scaleDump, score.Details["scoreScale"])
			require.Equal(t, "plugin", score.Details["provider"])
			require.Equal(t, "krss-quality-rubric-v2", score.Details["rubric"])
			require.NotEmpty(t, score.Details["scoreVersion"])
		})
	}
}

func TestQualityPlugin_LabelNormalization(t *testing.T) {
	resp := plugin.QualityResponse{Score: 60, ScoreScale: "0-100", Label: "推广软文", Reason: "旧分类"}
	payload, _ := json.Marshal(resp)
	inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{Payload: payload}}
	SetProviderInvoker(inv)
	defer SetProviderInvoker(nil)

	svc := newQualityV2Service()
	score, err := svc.JudgeQuality(context.Background(), "标题", "正文")
	require.NoError(t, err)
	require.Equal(t, "未分类", score.Category)
	require.Equal(t, "推广软文", score.Details["categoryRaw"])
	require.Equal(t, "旧分类", score.Details["reason"])
}

func TestQualityPlugin_GetsCleanedContent(t *testing.T) {
	html := `<html><body><nav>首页 订阅 关于我们</nav><script>alert('x')</script>` +
		`<article><h2>实测标题</h2><p>这是一段真实的正文内容，讲了具体的产品使用感受。</p></article>` +
		`<footer>Copyright © 2026 本站版权所有</footer></body></html>`
	inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{
		Payload: json.RawMessage(`{"score":70,"scoreScale":"0-100"}`),
	}}
	SetProviderInvoker(inv)
	defer SetProviderInvoker(nil)

	svc := newQualityV2Service()
	score, err := svc.JudgeQuality(context.Background(), "实测标题", html)
	require.NoError(t, err)
	require.NotNil(t, score)
	require.NotContains(t, inv.captured.Content, "<script>")
	require.NotContains(t, inv.captured.Content, "nav")
	require.NotContains(t, inv.captured.Content, "Copyright")
	require.Contains(t, inv.captured.Content, "真实的正文内容")
}

func TestQualityPlugin_RejectsBadResult(t *testing.T) {
	cases := []struct {
		name string
		resp plugin.QualityResponse
	}{
		{"未知量纲", plugin.QualityResponse{Score: 50, ScoreScale: "1-10"}},
		{"越界 150", plugin.QualityResponse{Score: 150, ScoreScale: "0-100"}},
		{"0-1 越界 1.5", plugin.QualityResponse{Score: 1.5, ScoreScale: "0-1"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			payload, _ := json.Marshal(tc.resp)
			inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{Payload: payload}}
			SetProviderInvoker(inv)
			defer SetProviderInvoker(nil)

			svc := newQualityV2Service()
			score, ok := svc.judgeQualityViaProvider(context.Background(), "标题", "正文", qualityPreparedInput{Title: "标题", Content: "正文"})
			require.False(t, ok)
			require.Nil(t, score)
		})
	}
}

func TestQualityPlugin_RejectsNonNumericPayload(t *testing.T) {
	inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{
		Payload: json.RawMessage(`{"score":1e999,"scoreScale":"0-100"}`),
	}}
	SetProviderInvoker(inv)
	defer SetProviderInvoker(nil)
	svc := newQualityV2Service()
	score, ok := svc.judgeQualityViaProvider(context.Background(), "标题", "正文", qualityPreparedInput{Title: "标题", Content: "正文"})
	require.False(t, ok)
	require.Nil(t, score)
}

// TestQualityPlugin_DoesNotInjectGuidance 插件质量 Provider 协议只收 title/content，不能注入提示词：
// 不改协议、仍按原方式打分，只在 details.correctionGuidance 明确记录未应用的边界。
func TestQualityPlugin_DoesNotInjectGuidance(t *testing.T) {
	payload, _ := json.Marshal(plugin.QualityResponse{Score: 60, ScoreScale: "0-100", Label: "评测"})
	inv := &qualityV2Invoker{selected: true, payload: plugin.CapabilityResult{Payload: payload}}
	SetProviderInvoker(inv)
	defer SetProviderInvoker(nil)

	svc := newQualityV2Service()
	guidance := &QualityCorrectionGuidance{
		Version: QualityCorrectionGuidanceVersion, Count: 1, IDs: []int64{7},
		PromptBlock: "【本地人工纠错参考】插件协议里绝不存在的引导",
	}
	score, err := svc.JudgeQualityWithGuidance(context.Background(), "标题", "正文", guidance)
	require.NoError(t, err)
	require.Equal(t, 60, score.Quality)
	require.Equal(t, "标题", inv.captured.Title)
	require.Equal(t, "正文", inv.captured.Content)
	require.NotContains(t, inv.captured.Content, "本地人工纠错参考")
	trace, ok := score.Details["correctionGuidance"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, QualityCorrectionGuidanceVersion, trace["version"])
	require.Equal(t, false, trace["applied"])
	require.Equal(t, "plugin", trace["mode"])
	require.Equal(t, 0, trace["count"])
	require.Equal(t, "plugin-provider-has-no-guidance-input", trace["reason"])
}
