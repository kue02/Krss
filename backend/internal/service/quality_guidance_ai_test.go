package service_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"
)

func testGuidance() *service.QualityCorrectionGuidance {
	return &service.QualityCorrectionGuidance{
		Version:           service.QualityCorrectionGuidanceVersion,
		Count:             1,
		IDs:               []int64{7},
		EntryIDs:          []int64{2139283823848853504},
		PromptBlock:       "【本地人工纠错参考】引导版本 " + service.QualityCorrectionGuidanceVersion + "\n- 来源「数码评测站」标题「机械键盘实测」：AI 原判 61分/评测/非广告/非标题党；人工纠正 分数 61→51；原因：信息量低(low_info)",
		SkippedDuplicates: 0,
		SkippedConflicts:  0,
	}
}

func TestAIService_JudgeQualityWithGuidance_TypeSafeInjectsStateAndRecordsTrace(t *testing.T) {
	var mu sync.Mutex
	var gotQuestions map[string]rubricQuestion
	var gotState map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Questions map[string]rubricQuestion `json:"questions"`
			State     map[string]any            `json:"state"`
		}
		_ = json.Unmarshal(body, &req)
		mu.Lock()
		gotQuestions, gotState = req.Questions, req.State
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers":{
			"quality":{"type":"score","score":3.0,"confidence":0.8},
			"value":{"type":"score","score":3.0},
			"originality":{"type":"score","score":3.0},
			"readability":{"type":"score","score":3.0},
			"relevance":{"type":"score","score":3.0},
			"promotion":{"type":"score","score":1.0},
			"category":{"type":"choice","choice":"评测"},
			"is_ad":{"type":"noul","noul":0.05},
			"is_clickbait":{"type":"noul","noul":0.05}
		}}`))
	}))
	defer srv.Close()

	providers, err := json.Marshal([]service.AIProviderConfig{{
		ID: "p1", Name: "TS", Provider: "typesafe", BaseURL: srv.URL, Model: "jev-latest", APIKey: "k",
	}})
	require.NoError(t, err)
	repo := newSettingsRepoStub()
	repo.data["ai.providers"] = string(providers)
	repo.data["ai.scene_quality"] = "provider:p1"
	svc := service.NewAIService(&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{}, repo, ai.NewRateLimiter(100))

	guidance := testGuidance()
	score, err := service.JudgeQualityWithGuidance(context.Background(), svc, "机械键盘实测", "我们实测了十款机械键盘的轴体手感、延迟与做工，并给出购买建议。", guidance)
	require.NoError(t, err)
	require.NotNil(t, score)

	mu.Lock()
	questions, state := gotQuestions, gotState
	mu.Unlock()
	require.Equal(t, guidance.PromptBlock, state["local_corrections_guidance"], "TypeSafe 的 state 应带上本地纠错引导")
	require.Equal(t, "机械键盘实测", state["title"])
	require.NotEmpty(t, state["content"])
	for key, q := range questions {
		require.Contains(t, q.Instructions, "state.local_corrections_guidance", "问题 %s 应提示可参考 state 里的引导", key)
	}
	// 样例只放在 state 一次，不把长引导重复塞进每个 question 的 instructions（控制 token）。
	for _, q := range questions {
		require.NotContains(t, q.Instructions, "机械键盘实测")
	}

	trace, ok := score.Details["correctionGuidance"].(map[string]any)
	require.True(t, ok, "details 必须记录本地纠错引导回溯信息")
	require.Equal(t, service.QualityCorrectionGuidanceVersion, trace["version"])
	require.Equal(t, true, trace["applied"])
	require.Equal(t, "typesafe", trace["mode"])
	require.Equal(t, 1, trace["count"])
	require.Equal(t, []int64{7}, trace["ids"])
	require.Equal(t, []int64{2139283823848853504}, trace["entryIds"])
	require.Greater(t, trace["promptChars"], 0)
}

func TestAIService_JudgeQuality_TypeSafeWithoutGuidanceRecordsZeroTrace(t *testing.T) {
	var gotState map[string]any
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			State map[string]any `json:"state"`
		}
		_ = json.Unmarshal(body, &req)
		mu.Lock()
		gotState = req.State
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers":{
			"quality":{"type":"score","score":3.0,"confidence":0.8},
			"value":{"type":"score","score":3.0},"originality":{"type":"score","score":3.0},
			"readability":{"type":"score","score":3.0},"relevance":{"type":"score","score":3.0},
			"promotion":{"type":"score","score":1.0},"category":{"type":"choice","choice":"评测"},
			"is_ad":{"type":"noul","noul":0.05},"is_clickbait":{"type":"noul","noul":0.05}
		}}`))
	}))
	defer srv.Close()
	providers, _ := json.Marshal([]service.AIProviderConfig{{ID: "p1", Name: "TS", Provider: "typesafe", BaseURL: srv.URL, Model: "jev-latest", APIKey: "k"}})
	repo := newSettingsRepoStub()
	repo.data["ai.providers"] = string(providers)
	repo.data["ai.scene_quality"] = "provider:p1"
	svc := service.NewAIService(&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{}, repo, ai.NewRateLimiter(100))

	score, err := svc.JudgeQuality(context.Background(), "普通文章", "一段足够长的正常正文内容，用于验证没有本地纠错时请求不携带引导。")
	require.NoError(t, err)
	mu.Lock()
	state := gotState
	mu.Unlock()
	_, hasGuidance := state["local_corrections_guidance"]
	require.False(t, hasGuidance, "无本地纠错时不能凭空注入 state 字段")
	trace, ok := score.Details["correctionGuidance"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, service.QualityCorrectionGuidanceVersion, trace["version"])
	require.Equal(t, false, trace["applied"])
	require.Equal(t, 0, trace["count"])
	require.Equal(t, "no-similar-active-corrections", trace["reason"])
	require.Equal(t, []int64{}, trace["ids"])
}

func TestAIService_JudgeQualityWithGuidance_ModelPromptAndTrace(t *testing.T) {
	payload := `{
		"dimensions":{"value":{"score":3},"originality":{"score":3},"readability":{"score":3},"relevance":{"score":3},"promotion":{"score":1}},
		"category":"评测","is_ad":false,"is_clickbait":false,"reason":"实测"
	}`
	srv := newFakeModelServer(t, payload)
	svc := newQualityServiceStub(t, srv.srv.URL)
	guidance := testGuidance()
	score, err := service.JudgeQualityWithGuidance(context.Background(), svc, "机械键盘实测", "我们实测了十款机械键盘的轴体手感、延迟与做工，并给出购买建议。", guidance)
	require.NoError(t, err)
	require.Contains(t, srv.system, guidance.PromptBlock, "普通模型系统提示词应追加本地纠错引导块")
	require.Contains(t, srv.system, service.QualityCorrectionGuidanceVersion)
	// 引导只追加一次，不重复拼接。
	require.Equal(t, 1, strings.Count(srv.system, "【本地人工纠错参考】"))
	trace, ok := score.Details["correctionGuidance"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, service.QualityCorrectionGuidanceVersion, trace["version"])
	require.Equal(t, true, trace["applied"])
	require.Equal(t, "model", trace["mode"])
	require.Equal(t, 1, trace["count"])
	require.Equal(t, []int64{7}, trace["ids"])
}
