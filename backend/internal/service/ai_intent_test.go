package service_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"krss/backend/internal/model"
	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"

	"github.com/stretchr/testify/require"
)

// TypeSafe（Jev）意图判定阈值：noul 0.59 不命中、0.6 命中（边界锁定）。
func TestJudgeIntent_TypeSafeThreshold(t *testing.T) {
	for _, tc := range []struct {
		noul    float64
		matched bool
	}{
		{0.59, false},
		{0.60, true},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"answers":{"match":{"type":"noul","noul":` +
				strconv.FormatFloat(tc.noul, 'f', -1, 64) + `,"confidence":0.8}}}`))
		}))
		providers, err := json.Marshal([]service.AIProviderConfig{{
			ID: "p1", Name: "TS", Provider: "typesafe", BaseURL: srv.URL, Model: "jev", APIKey: "k",
		}})
		require.NoError(t, err)
		repo := newSettingsRepoStub()
		repo.data["ai.providers"] = string(providers)
		repo.data["ai.scene_quality"] = "provider:p1"
		svc := service.NewAIService(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			repo, ai.NewRateLimiter(100),
		)

		matched, confidence, err := svc.JudgeIntent(context.Background(), "标题", "正文内容", "关于天气")
		require.NoError(t, err)
		require.Equal(t, tc.matched, matched)
		require.InDelta(t, 0.8, confidence, 1e-9)
		srv.Close()
	}
}

// 回退普通聊天模型（openai 协议 Responses API）：YES / NO 正常解析；解析不出来返回 err（不猜）。
func TestJudgeIntent_ModelFallbackParse(t *testing.T) {
	for _, tc := range []struct {
		answer  string
		matched bool
		wantErr bool
	}{
		{"YES", true, false},
		{"NO", false, false},
		{"也许吧", false, true},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			resp := map[string]any{
				"id": "resp_1", "object": "response", "status": "completed",
				"output": []map[string]any{{
					"type": "message", "id": "msg_1", "status": "completed", "role": "assistant",
					"content": []map[string]any{{"type": "output_text", "text": tc.answer, "annotations": []any{}}},
				}},
			}
			_ = json.NewEncoder(w).Encode(resp)
		}))
		repo := newSettingsRepoStub()
		repo.data["ai.provider"] = "openai"
		repo.data["ai.api_key"] = "k"
		repo.data["ai.base_url"] = srv.URL
		repo.data["ai.model"] = "gpt-4o-mini"
		svc := service.NewAIService(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			repo, ai.NewRateLimiter(100),
		)

		matched, _, err := svc.JudgeIntent(context.Background(), "标题", "正文内容", "关于天气")
		if tc.wantErr {
			require.Error(t, err)
			require.False(t, matched)
		} else {
			require.NoError(t, err)
			require.Equal(t, tc.matched, matched)
		}
		srv.Close()
	}
}

// 模型调用失败/超时 → err 返回，规则侧按不命中处理（fail open，不阻塞入库）。
func TestJudgeIntent_ModelFailureReturnsErr(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	repo := newSettingsRepoStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "k"
	repo.data["ai.base_url"] = srv.URL
	repo.data["ai.model"] = "gpt-4o-mini"
	svc := service.NewAIService(
		&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
		repo, ai.NewRateLimiter(100),
	)

	matched, _, err := svc.JudgeIntent(context.Background(), "标题", "正文内容", "关于天气")
	require.Error(t, err)
	require.False(t, matched)
	srv.Close()
}

// 缓存键：同一段文本，intent 与 ai_relevance 必须落到不同键上，不能串。
func TestJudgeIntent_CacheKeysDoNotCollide(t *testing.T) {
	relevanceHash := service.AIJudgementHashForTest(model.FilterFieldAIRelevance, "天气")
	intentHash := service.AIJudgementHashForTest(model.FilterFieldIntent, "天气")
	require.NotEqual(t, relevanceHash, intentHash)

	// 两条不同的意图句，键也不同
	otherIntentHash := service.AIJudgementHashForTest(model.FilterFieldIntent, "体育")
	require.NotEqual(t, intentHash, otherIntentHash)
}
