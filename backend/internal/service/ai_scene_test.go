package service

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/model"
)

// 本文件专用的最小 settings 仓储桩（settings_repo_stub_test.go 在 service_test 包，内部测试够不着）。
type sceneSettingsStub struct {
	mu   sync.Mutex
	data map[string]string
}

func newSceneSettingsStub() *sceneSettingsStub {
	return &sceneSettingsStub{data: make(map[string]string)}
}

func (s *sceneSettingsStub) Get(_ context.Context, key string) (*model.Setting, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	val, ok := s.data[key]
	if !ok {
		return nil, nil
	}
	return &model.Setting{Key: key, Value: val, UpdatedAt: time.Now().UTC()}, nil
}

func (s *sceneSettingsStub) Set(_ context.Context, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data[key] = value
	return nil
}

func (s *sceneSettingsStub) SetMany(_ context.Context, values map[string]string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range values {
		s.data[k] = v
	}
	return nil
}

func (s *sceneSettingsStub) GetByPrefix(_ context.Context, prefix string) ([]model.Setting, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []model.Setting
	for k, v := range s.data {
		if len(k) >= len(prefix) && k[:len(prefix)] == prefix {
			out = append(out, model.Setting{Key: k, Value: v, UpdatedAt: time.Now().UTC()})
		}
	}
	return out, nil
}

func (s *sceneSettingsStub) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data, key)
	return nil
}

func (s *sceneSettingsStub) DeleteByPrefix(_ context.Context, prefix string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var n int64
	for k := range s.data {
		if len(k) >= len(prefix) && k[:len(prefix)] == prefix {
			delete(s.data, k)
			n++
		}
	}
	return n, nil
}

// 50 批 1.2：分场景模型 —— getAIConfigForScene 按场景换 provider/key/model。
func TestGetAIConfigForScene_FollowByDefault(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.base_url"] = "https://main.example.com/v1"
	repo.data["ai.model"] = "main-model"
	svc := &aiService{settingsRepo: repo}

	for _, scene := range []AIScene{SceneDefault, SceneTranslate, SceneSummary, SceneAutomation, SceneRecommendProfile, SceneRecommendJudge} {
		cfg, err := svc.getAIConfigForScene(context.Background(), scene)
		require.NoError(t, err)
		require.Equal(t, "main-model", cfg.Model, "scene %q", scene)
		require.Equal(t, "{{SECRET_eyv549m1}}", cfg.APIKey, "scene %q", scene)
	}
}

func TestGetAIConfigForScene_ProviderOverride(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.model"] = "main-model"
	repo.data["ai.providers"] = `[{"id":"cheap","name":"Cheap","provider":"compatible","baseUrl":"https://cheap.example.com/v1","model":"cheap-model","apiKey":"sk-cheap-abcdef123456"}]`
	repo.data["ai.scene_translate"] = "provider:cheap"
	svc := &aiService{settingsRepo: repo}

	cfg, err := svc.getAIConfigForScene(context.Background(), SceneTranslate)
	require.NoError(t, err)
	require.Equal(t, "cheap-model", cfg.Model)
	require.Equal(t, "sk-cheap-abcdef123456", cfg.APIKey)
	require.Equal(t, "compatible", cfg.Provider)
	require.Equal(t, "https://cheap.example.com/v1", cfg.BaseURL)

	// 其它场景不受影响
	cfg, err = svc.getAIConfigForScene(context.Background(), SceneSummary)
	require.NoError(t, err)
	require.Equal(t, "main-model", cfg.Model)
}

func TestGetAIConfigForScene_BrokenOverrideFallsBack(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.model"] = "main-model"
	repo.data["ai.providers"] = `not-json`
	repo.data["ai.scene_translate"] = "provider:cheap"
	svc := &aiService{settingsRepo: repo}

	// 坏 JSON 当「没配」：退回跟随，别让整条翻译挂掉
	cfg, err := svc.getAIConfigForScene(context.Background(), SceneTranslate)
	require.NoError(t, err)
	require.Equal(t, "main-model", cfg.Model)
}

func TestGetAIConfigForScene_MissingProviderIDFallsBack(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.model"] = "main-model"
	repo.data["ai.providers"] = `[{"id":"cheap","name":"Cheap","provider":"compatible","model":"cheap-model"}]`
	repo.data["ai.scene_translate"] = "provider:gone"
	svc := &aiService{settingsRepo: repo}

	cfg, err := svc.getAIConfigForScene(context.Background(), SceneTranslate)
	require.NoError(t, err)
	require.Equal(t, "main-model", cfg.Model)
}

// 60 批：一个提供商下挂多个模型 —— provider:<id>#<model> 指定具体模型，其余连接字段沿用该提供商。
func TestGetAIConfigForScene_ModelOverride(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.model"] = "main-model"
	repo.data["ai.providers"] = `[{"id":"p1","name":"DeepSeek","provider":"compatible","baseUrl":"https://api.deepseek.com/v1","model":"deepseek-chat","models":["deepseek-chat","deepseek-reasoner"],"apiKey":"sk-cheap-abcdef123456"}]`
	repo.data["ai.scene_summary"] = "provider:p1#deepseek-reasoner"
	svc := &aiService{settingsRepo: repo}

	cfg, err := svc.getAIConfigForScene(context.Background(), SceneSummary)
	require.NoError(t, err)
	require.Equal(t, "deepseek-reasoner", cfg.Model, "指定模型优先于提供商默认模型")
	require.Equal(t, "compatible", cfg.Provider)
	require.Equal(t, "DeepSeek", cfg.ProviderName)
	require.Equal(t, "https://api.deepseek.com/v1", cfg.BaseURL)
	require.Equal(t, "sk-cheap-abcdef123456", cfg.APIKey)

	// 翻译场景没配覆盖 → 仍跟随当前使用
	cfg, err = svc.getAIConfigForScene(context.Background(), SceneTranslate)
	require.NoError(t, err)
	require.Equal(t, "main-model", cfg.Model)
}

// 场景键写入：provider:<id>#<model> 原样落库；id 不在清单里归空。
func TestSetAISettings_SceneModelKey(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.providers"] = `[{"id":"p1","name":"P1","provider":"compatible","model":"m1","models":["m1","m2"]}]`
	svc := NewSettingsService(repo, nil).(*settingsService)

	err := svc.SetAISettings(context.Background(), &AISettings{
		Provider:       "openai",
		APIKey:         "{{SECRET_eyv549m1}}",
		Model:          "main-model",
		SceneSummary:   "provider:p1#m2",
		SceneTranslate: "provider:p1#m1",
	})
	require.NoError(t, err)
	require.Equal(t, "provider:p1#m2", repo.data["ai.scene_summary"])
	require.Equal(t, "provider:p1#m1", repo.data["ai.scene_translate"])

	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider: "openai",
		APIKey:   "{{SECRET_eyv549m1}}",
		Model:    "main-model",
		// 提供商被删 → 归空（跟随），不报错
		SceneSummary: "provider:gone#m2",
	})
	require.NoError(t, err)
	require.Equal(t, "", repo.data["ai.scene_summary"])
}

// 推荐两个场景与「自动化 / 质量打分」解耦：各自解析自己的键，互不借用。
func TestGetAIConfigForScene_RecommendScenesDecoupled(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
	repo.data["ai.model"] = "main-model"
	repo.data["ai.providers"] = `[
		{"id":"chat","name":"Chat","provider":"compatible","baseUrl":"https://chat.example.com/v1","model":"chat-model","apiKey":"sk-chat-abcdef123456"},
		{"id":"auto","name":"Auto","provider":"compatible","baseUrl":"https://auto.example.com/v1","model":"auto-model","apiKey":"sk-auto-abcdef123456"},
		{"id":"ts","name":"TS","provider":"typesafe","baseUrl":"https://api.typesafe.ai","model":"jev-latest","apiKey":"k"}
	]`
	repo.data["ai.scene_automation"] = "provider:auto"
	repo.data["ai.scene_quality"] = "provider:ts"
	svc := &aiService{settingsRepo: repo}

	// 画像生成未单独配置 → 跟随当前使用，不跟随自动化场景。
	cfg, err := svc.getAIConfigForScene(context.Background(), SceneRecommendProfile)
	require.NoError(t, err)
	require.Equal(t, "main-model", cfg.Model)
	require.Equal(t, "{{SECRET_eyv549m1}}", cfg.APIKey)

	// 单独配置后按画像场景解析，自动化/质量打分保持不变。
	repo.data["ai.scene_recommend_profile"] = "provider:chat#chat-model-2"
	repo.data["ai.scene_recommend_judge"] = "provider:ts"
	cfg, err = svc.getAIConfigForScene(context.Background(), SceneRecommendProfile)
	require.NoError(t, err)
	require.Equal(t, "chat-model-2", cfg.Model)
	require.Equal(t, "sk-chat-abcdef123456", cfg.APIKey)

	cfg, err = svc.getAIConfigForScene(context.Background(), SceneRecommendJudge)
	require.NoError(t, err)
	require.Equal(t, "jev-latest", cfg.Model)
	require.Equal(t, "typesafe", cfg.Provider)

	cfg, err = svc.getAIConfigForScene(context.Background(), SceneAutomation)
	require.NoError(t, err)
	require.Equal(t, "auto-model", cfg.Model)

	cfg, err = svc.getAIConfigForScene(context.Background(), SceneQuality)
	require.NoError(t, err)
	require.Equal(t, "typesafe", cfg.Provider)
}

// 场景键写入：未知值拒绝；free 归一化；provider id 校验（不在清单里归空）。
func TestSetAISettings_SceneKeys(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.providers"] = `[{"id":"p1","name":"P1","provider":"compatible","model":"m1"}]`
	svc := NewSettingsService(repo, nil).(*settingsService)

	err := svc.SetAISettings(context.Background(), &AISettings{
		Provider:        "openai",
		APIKey:          "{{SECRET_eyv549m1}}",
		Model:           "main-model",
		SceneTranslate:  "provider:p1",
		SceneSummary:    "provider:gone",
		SceneAutomation: "gibberish",
	})
	require.Error(t, err, "unknown scene value must be rejected")

	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:        "openai",
		APIKey:          "{{SECRET_eyv549m1}}",
		Model:           "main-model",
		SceneTranslate:  "free",
		SceneSummary:    "provider:p1",
		SceneAutomation: "provider:gone",
	})
	require.NoError(t, err)
	require.Equal(t, "free", repo.data["ai.scene_translate"])
	require.Equal(t, "provider:p1", repo.data["ai.scene_summary"])
	require.Equal(t, "", repo.data["ai.scene_automation"])

	// 推荐两个新场景：画像生成可写 provider:<id>#<model>，阅读判定写 typesafe 提供商。
	repo.data["ai.providers"] = `[
		{"id":"chat","name":"Chat","provider":"compatible","model":"m1","models":["m1","m2"]},
		{"id":"ts","name":"TS","provider":"typesafe","model":"jev-latest"}
	]`
	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:              "openai",
		APIKey:                "{{SECRET_eyv549m1}}",
		Model:                 "main-model",
		SceneRecommendProfile: "provider:chat#m2",
		SceneRecommendJudge:   "provider:ts",
	})
	require.NoError(t, err)
	require.Equal(t, "provider:chat#m2", repo.data["ai.scene_recommend_profile"])
	require.Equal(t, "provider:ts", repo.data["ai.scene_recommend_judge"])
	// 写入后通过 GetAISettings 能原样读回两个新场景键。
	got, err := svc.GetAISettings(context.Background())
	require.NoError(t, err)
	require.Equal(t, "provider:chat#m2", got.SceneRecommendProfile)
	require.Equal(t, "provider:ts", got.SceneRecommendJudge)

	// 摘要场景接受 free（免费翻译 + 本地规则）与 local（只用本地规则）。
	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:       "openai",
		APIKey:         "{{SECRET_eyv549m1}}",
		Model:          "main-model",
		SceneTranslate: "provider:p1",
		SceneSummary:   "free",
	})
	require.NoError(t, err)
	require.Equal(t, "free", repo.data["ai.scene_summary"])

	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:       "openai",
		APIKey:         "{{SECRET_eyv549m1}}",
		Model:          "main-model",
		SceneTranslate: "provider:p1",
		SceneSummary:   "local",
	})
	require.NoError(t, err)
	require.Equal(t, "local", repo.data["ai.scene_summary"])

	// local 只对摘要合法；free 对自动化/质量打分等其它场景仍要拒绝。
	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:        "openai",
		APIKey:          "{{SECRET_eyv549m1}}",
		Model:           "main-model",
		SceneTranslate:  "local",
		SceneAutomation: "",
	})
	require.Error(t, err, "translate scene must not accept local")
	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:        "openai",
		APIKey:          "{{SECRET_eyv549m1}}",
		Model:           "main-model",
		SceneTranslate:  "provider:p1",
		SceneSummary:    "provider:p1",
		SceneAutomation: "free",
	})
	require.Error(t, err, "automation scene must not accept free")
	err = svc.SetAISettings(context.Background(), &AISettings{
		Provider:     "openai",
		APIKey:       "{{SECRET_eyv549m1}}",
		Model:        "main-model",
		SceneQuality: "local",
		SceneSummary: "provider:p1",
	})
	require.Error(t, err, "quality scene must not accept local")
}

// 翻译场景 free：即使没配 API key / model 也要返回空配置而不是报错（真正是否可翻由免费通道决定）。
func TestGetAIConfigForScene_TranslateFreeReturnsEmptyConfig(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.scene_translate"] = "free"
	svc := &aiService{settingsRepo: repo}

	cfg, err := svc.getAIConfigForScene(context.Background(), SceneTranslate)
	require.NoError(t, err)
	require.Empty(t, cfg.Provider)
	require.Empty(t, cfg.APIKey)
	require.Empty(t, cfg.Model)
}

// 摘要场景 free/local 不走模型配置解析：getAIConfigForScene 返回错误，避免被误当成模型调用。
func TestGetAIConfigForScene_SummaryLocalModesDoNotReturnModel(t *testing.T) {
	for _, mode := range []string{"free", "local"} {
		repo := newSceneSettingsStub()
		repo.data["ai.scene_summary"] = mode
		repo.data["ai.api_key"] = "{{SECRET_eyv549m1}}"
		repo.data["ai.model"] = "main-model"
		svc := &aiService{settingsRepo: repo}

		_, err := svc.getAIConfigForScene(context.Background(), SceneSummary)
		require.Error(t, err, "summary mode %q should not resolve a model", mode)
	}
}

func TestSplitFreeTranslateChunks(t *testing.T) {
	long := strings.Repeat("汉", 3500)
	chunks := splitFreeTranslateChunks("第一段\n\n"+long+"\n第二段", 1600)
	require.GreaterOrEqual(t, len(chunks), 3)
	for _, chunk := range chunks {
		require.LessOrEqual(t, len([]rune(chunk)), 1600)
		require.NotEmpty(t, chunk)
	}
	require.Contains(t, chunks[0], "第一段")
	require.Contains(t, chunks[len(chunks)-1], "第二段")
	require.Empty(t, splitFreeTranslateChunks("   \n  ", 1600))
}

func TestSetAISettings_SceneValidationIsAtomic(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.providers"] = `[{"id":"p1","name":"P1","provider":"compatible","model":"m1"}]`
	repo.data["ai.scene_translate"] = "provider:p1"
	repo.data["ai.scene_summary"] = "provider:p1"
	svc := NewSettingsService(repo, nil).(*settingsService)

	// 前面场景合法（translate=free、summary=local），靠后的自动化场景非法：
	// 必须整体报错，且已合法的场景键不得被部分落库。
	err := svc.SetAISettings(context.Background(), &AISettings{
		Provider:        "openai",
		APIKey:          "{{SECRET_eyv549m1}}",
		Model:           "main-model",
		SceneTranslate:  "free",
		SceneSummary:    "local",
		SceneAutomation: "free",
	})
	require.Error(t, err)
	require.Equal(t, "provider:p1", repo.data["ai.scene_translate"], "translate scene must not be partially saved")
	require.Equal(t, "provider:p1", repo.data["ai.scene_summary"], "summary scene must not be partially saved")
}

func TestTranslatePodcastSubtitles_FreeOnlyErrorsAreSpecific(t *testing.T) {
	repo := newSceneSettingsStub()
	repo.data["ai.scene_translate"] = "free"
	repo.data["ai.translate_channels"] = `["google"]`
	repo.data["ai.provider"] = "openai"
	repo.data["ai.api_key"] = "sk-model"
	repo.data["ai.model"] = "gpt-test"
	svc := NewAIService(nil, nil, nil, repo, nil)

	_, err := svc.TranslatePodcastSubtitles(context.Background(), PodcastSubtitleTranslationRequest{
		Title: "EP1", TargetLang: "zh-CN", Mode: PodcastTranslationModePolished,
		Segments: []string{"Hello"},
	}, nil)
	require.Error(t, err)
	require.Contains(t, err.Error(), "polished subtitle translation requires an AI model",
		"free-only polished translation must name the model restriction, not a missing channel")

	repo.data["ai.translate_channels"] = `[]`
	_, err = svc.TranslatePodcastSubtitles(context.Background(), PodcastSubtitleTranslationRequest{
		Title: "EP1", TargetLang: "zh-CN", Mode: PodcastTranslationModeFast,
		Segments: []string{"Hello"},
	}, nil)
	require.Error(t, err)
	require.Contains(t, err.Error(), "no free translate channel is enabled")

	_, aiReady, _ := svc.PodcastTranslationCapabilities(context.Background())
	require.False(t, aiReady, "free-only translate scene must report AI subtitles unavailable even when a model is configured")
}
