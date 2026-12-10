package service_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"

	"github.com/stretchr/testify/require"
)

// TestAIService_JudgeQuality_TypeSafeScene 走真实 JudgeQuality 路径（场景 quality → typesafe 提供商），
// 用官方文档形状的 Score 响应（legend 是 object），断言 quality≈85、confidence=0.8，
// 且请求体里 Score 的 criteria 是长度 5 的 JSON 数组。
func TestAIService_JudgeQuality_TypeSafeScene(t *testing.T) {
	var gotQuestions map[string]struct {
		Type     string      `json:"type"`
		Criteria interface{} `json:"criteria"`
	}
	var gotCriteria []interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Questions map[string]struct {
				Type     string      `json:"type"`
				Criteria interface{} `json:"criteria"`
			} `json:"questions"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		gotQuestions = body.Questions
		if c, ok := body.Questions["quality"].Criteria.([]interface{}); ok {
			gotCriteria = c
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers":{
			"quality":{"type":"score","score":3.4,"confidence":0.8,
				"legend":{"0":"a","1":"b","2":"c","3":"d","4":"e"},
				"probabilities":{"0":0.0,"1":0.0,"2":0.1,"3":0.5,"4":0.4}},
			"category":{"type":"choice","choice":"教程"},
			"is_ad":{"type":"noul","noul":0.05},
			"is_clickbait":{"type":"noul","noul":0.1}
		}}`))
	}))
	defer srv.Close()

	providers, err := json.Marshal([]service.AIProviderConfig{{
		ID:       "p1",
		Name:     "TS",
		Provider: "typesafe",
		BaseURL:  srv.URL,
		Model:    "jev-latest",
		APIKey:   "k",
	}})
	require.NoError(t, err)

	repo := newSettingsRepoStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "flat-key"
	repo.data["ai.model"] = "gpt-4o-mini"
	repo.data["ai.providers"] = string(providers)
	repo.data["ai.scene_quality"] = "provider:p1"

	svc := service.NewAIService(
		&summaryRepoStub{},
		&translationRepoStub{},
		&listTranslationRepoStub{},
		repo,
		ai.NewRateLimiter(100),
	)

	score, err := svc.JudgeQuality(context.Background(), "标题", "正文内容")
	require.NoError(t, err)
	require.NotNil(t, score)
	require.Equal(t, 85, score.Quality)
	require.InDelta(t, 0.8, score.Confidence, 1e-9)
	require.Equal(t, "教程", score.Category)
	require.False(t, score.IsAd)
	require.Equal(t, "TS", score.ProviderName)

	// 请求体里 quality 的 criteria 必须是有序数组（长度 5），而不是 map。
	require.NotNil(t, gotQuestions)
	require.Equal(t, "score", gotQuestions["quality"].Type)
	require.Len(t, gotCriteria, 5)
}
