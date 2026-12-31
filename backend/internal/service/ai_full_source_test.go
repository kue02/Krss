package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	repositorymock "krss/backend/internal/repository/mock"
	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

// 回归 issue #32：列表预览截断后的正文（如前 2000 字符）被直接传进摘要 / 翻译时，
// 服务层应回库取完整源正文；译文等非原文前缀的请求内容必须原样保留。

type summaryCaptureInvoker struct {
	mu       sync.Mutex
	selected bool
	content  string
	title    string
}

func (f *summaryCaptureInvoker) HasSelected(_ context.Context, kind string) bool {
	return f.selected && kind == plugin.ProviderKindSummary
}

func (f *summaryCaptureInvoker) Invoke(_ context.Context, _ string, payload any) (plugin.CapabilityResult, error) {
	req, ok := payload.(plugin.SummaryRequest)
	if !ok {
		return plugin.CapabilityResult{}, errors.New("unexpected payload")
	}
	f.mu.Lock()
	f.content = req.Content
	f.title = req.Title
	f.mu.Unlock()
	raw, _ := json.Marshal(plugin.SummaryResponse{Summary: "模型返回的摘要"})
	return plugin.CapabilityResult{Payload: raw}, nil
}

func (f *summaryCaptureInvoker) captured() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.content
}

func newLongSQLContent(t *testing.T) (full string, truncated string) {
	t.Helper()
	tail := "<p>UNIQUE_TAIL_MARKER 这是列表预览截断之后才会出现的正文内容，摘要和翻译都必须读到它。</p>"
	full = "<p>" + strings.Repeat("leading paragraph about self hosted rss readers. ", 120) + "</p>" + tail
	require.Greater(t, len([]rune(full)), 2000)
	r := []rune(full)
	return full, string(r[:2000])
}

func captureStreamServer(t *testing.T, onRequest func(body string)) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = r.Body.Close()
		if onRequest != nil {
			onRequest(string(body))
		}
		if strings.Contains(string(body), `"stream":true`) {
			w.Header().Set("Content-Type", "text/event-stream")
			data := `{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"m1","choices":[{"delta":{"content":"模型摘要"},"finish_reason":"stop","index":0}]}`
			_, _ = io.WriteString(w, "data: "+data+"\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"模型输出"}}]}`))
	}))
	t.Cleanup(server.Close)
	return server
}

func newCompatibleSettings(server *httptest.Server) *settingsRepoStub {
	providers, _ := json.Marshal([]service.AIProviderConfig{
		{ID: "p1", Name: "我的中转", Provider: "compatible", BaseURL: server.URL + "/v1", Model: "m1", APIKey: "k"},
	})
	repo := newSettingsRepoStub()
	repo.data["ai.provider"] = "compatible"
	repo.data["ai.api_key"] = "k"
	repo.data["ai.base_url"] = server.URL + "/v1"
	repo.data["ai.model"] = "m1"
	repo.data["ai.active_provider_id"] = "p1"
	repo.data["ai.providers"] = string(providers)
	repo.data["ai.summary_language"] = "zh-CN"
	return repo
}

// ① 截断前缀：Summarize 回库取全文，实际送模型的内容包含截断区之后的尾部标记。
func TestAIService_Summarize_UsesFullContentFromDBWhenRequestIsTruncatedPrefix(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	full, truncated := newLongSQLContent(t)
	title := "测试标题"
	entryRepo := repositorymock.NewMockEntryRepository(ctrl)
	entryRepo.EXPECT().GetByID(gomock.Any(), int64(11)).Return(model.Entry{
		ID: 11, Title: &title, Content: &full,
	}, nil).AnyTimes()

	var mu sync.Mutex
	var bodies []string
	server := captureStreamServer(t, func(body string) {
		mu.Lock()
		bodies = append(bodies, body)
		mu.Unlock()
	})
	settings := newCompatibleSettings(server)
	svc := service.NewAIServiceWithFeedContext(
		&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
		settings, ai.NewRateLimiter(100), entryRepo, nil,
	)

	textCh, errCh, err := svc.Summarize(context.Background(), 11, truncated, title, false)
	require.NoError(t, err)
	for range textCh {
	}
	for e := range errCh {
		require.NoError(t, e)
	}

	mu.Lock()
	defer mu.Unlock()
	require.NotEmpty(t, bodies, "应实际请求模型")
	require.Contains(t, bodies[0], "UNIQUE_TAIL_MARKER", "送模型的必须是回库取的全文，而不是 2000 字符截断预览")
}

// ① 截断前缀：TranslateBlocks 回库取全文，翻译通道实际收到尾部标记所在块。
func TestAIService_TranslateBlocks_UsesFullContentFromDBWhenRequestIsTruncatedPrefix(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	full, truncated := newLongSQLContent(t)
	title := "测试标题"
	entryRepo := repositorymock.NewMockEntryRepository(ctrl)
	entryRepo.EXPECT().GetByID(gomock.Any(), int64(12)).Return(model.Entry{
		ID: 12, Title: &title, Content: &full,
	}, nil).AnyTimes()

	var mu sync.Mutex
	var payloads []string
	restore := service.SetFreeTranslateTextFuncForTest(func(_ context.Context, _ *http.Client, _ []string, text, _ string) (string, string, error) {
		mu.Lock()
		payloads = append(payloads, text)
		mu.Unlock()
		if strings.Contains(text, "UNIQUE_TAIL_MARKER") {
			return "尾部块译文", "google", nil
		}
		return "译文", "google", nil
	})
	t.Cleanup(restore)

	settings := newSettingsRepoStub()
	settings.data["ai.scene_translate"] = "free"
	settings.data["ai.translate_channels"] = `["google"]`
	settings.data["ai.summary_language"] = "zh-CN"
	svc := service.NewAIServiceWithFeedContext(
		&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
		settings, ai.NewRateLimiter(100), entryRepo, nil,
	)

	blockInfos, resultCh, errCh, err := svc.TranslateBlocks(context.Background(), 12, truncated, title, false)
	require.NoError(t, err)
	for range resultCh {
	}
	for e := range errCh {
		require.NoError(t, e)
	}

	require.NotEmpty(t, blockInfos)
	mu.Lock()
	defer mu.Unlock()
	joined := strings.Join(payloads, "\n")
	require.Contains(t, joined, "UNIQUE_TAIL_MARKER", "翻译送通道的必须是回库取的全文，而不是 2000 字符截断预览")
}

// ② 译文（非原文前缀）原样保留：不能因为回库把译文替换成英文原文。
func TestAIService_ResolveFullContent_KeepsNonPrefixRequestContent(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	full := "<p>Original English article content that is much longer than the translated version.</p>"
	// 译文恰好比原文短且不是前缀（中文译文）；若误用库源会被替换成英文原文。
	translated := "<p>这是已经翻译好的中文译文 HTML。</p>"
	entryRepo := repositorymock.NewMockEntryRepository(ctrl)
	entryRepo.EXPECT().GetByID(gomock.Any(), int64(13)).Return(model.Entry{
		ID: 13, Content: &full,
	}, nil)

	inv := &summaryCaptureInvoker{selected: true}
	service.SetProviderInvoker(inv)
	t.Cleanup(func() { service.SetProviderInvoker(nil) })

	svc := service.NewAIServiceWithFeedContext(
		&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
		newSettingsRepoStub(), ai.NewRateLimiter(100), entryRepo, nil,
	)
	got, err := svc.SummarizeLocal(context.Background(), 13, translated, "标题", false)
	require.NoError(t, err)
	require.NotEmpty(t, got)
	require.Equal(t, translated, inv.captured(), "非原文前缀的请求内容（译文）必须原样保留")
}

// ③ entryRepo 为 nil 或 GetByID 出错时，回退用请求传入的内容。
func TestAIService_ResolveFullContent_FallsBackOnMissingOrFailingEntryRepo(t *testing.T) {
	t.Run("entryRepo nil", func(t *testing.T) {
		inv := &summaryCaptureInvoker{selected: true}
		service.SetProviderInvoker(inv)
		t.Cleanup(func() { service.SetProviderInvoker(nil) })

		reqContent := "<p>请求传入的正文</p>"
		svc := service.NewAIService(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			newSettingsRepoStub(), ai.NewRateLimiter(100),
		)
		_, err := svc.SummarizeLocal(context.Background(), 14, reqContent, "标题", false)
		require.NoError(t, err)
		require.Equal(t, reqContent, inv.captured())
	})

	t.Run("GetByID error", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()

		entryRepo := repositorymock.NewMockEntryRepository(ctrl)
		entryRepo.EXPECT().GetByID(gomock.Any(), int64(15)).Return(model.Entry{}, errors.New("db down"))

		inv := &summaryCaptureInvoker{selected: true}
		service.SetProviderInvoker(inv)
		t.Cleanup(func() { service.SetProviderInvoker(nil) })

		reqContent := "<p>请求传入的正文</p>"
		svc := service.NewAIServiceWithFeedContext(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			newSettingsRepoStub(), ai.NewRateLimiter(100), entryRepo, nil,
		)
		_, err := svc.SummarizeLocal(context.Background(), 15, reqContent, "标题", false)
		require.NoError(t, err)
		require.Equal(t, reqContent, inv.captured())
	})
}

// ④ isReadability=true 取 readable_content；readable_content 为空时回退 entry.content。
func TestAIService_ResolveFullContent_ReadabilitySourceSelection(t *testing.T) {
	t.Run("prefers readable_content", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()

		content := "<p>source content short</p>"
		readable := "<p>" + strings.Repeat("readable full text ", 120) + "READABLE_TAIL_MARKER</p>"
		entryRepo := repositorymock.NewMockEntryRepository(ctrl)
		entryRepo.EXPECT().GetByID(gomock.Any(), int64(16)).Return(model.Entry{
			ID: 16, Content: &content, ReadableContent: &readable,
		}, nil)

		inv := &summaryCaptureInvoker{selected: true}
		service.SetProviderInvoker(inv)
		t.Cleanup(func() { service.SetProviderInvoker(nil) })

		svc := service.NewAIServiceWithFeedContext(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			newSettingsRepoStub(), ai.NewRateLimiter(100), entryRepo, nil,
		)
		reqContent := string([]rune(readable)[:2000])
		_, err := svc.SummarizeLocal(context.Background(), 16, reqContent, "标题", true)
		require.NoError(t, err)
		require.Contains(t, inv.captured(), "READABLE_TAIL_MARKER", "阅读模式应回库取 readable_content 全文")
		require.Contains(t, inv.captured(), "readable full text")
	})

	t.Run("falls back to content when readable_content empty", func(t *testing.T) {
		ctrl := gomock.NewController(t)
		defer ctrl.Finish()

		content := "<p>" + strings.Repeat("source content text ", 120) + "CONTENT_TAIL_MARKER</p>"
		empty := "   "
		entryRepo := repositorymock.NewMockEntryRepository(ctrl)
		entryRepo.EXPECT().GetByID(gomock.Any(), int64(17)).Return(model.Entry{
			ID: 17, Content: &content, ReadableContent: &empty,
		}, nil)

		inv := &summaryCaptureInvoker{selected: true}
		service.SetProviderInvoker(inv)
		t.Cleanup(func() { service.SetProviderInvoker(nil) })

		svc := service.NewAIServiceWithFeedContext(
			&summaryRepoStub{}, &translationRepoStub{}, &listTranslationRepoStub{},
			newSettingsRepoStub(), ai.NewRateLimiter(100), entryRepo, nil,
		)
		// 请求内容为空时也应回库补齐完整正文。
		_, err := svc.SummarizeLocal(context.Background(), 17, "", "标题", true)
		require.NoError(t, err)
		require.Contains(t, inv.captured(), "CONTENT_TAIL_MARKER", "readable_content 为空时应回退 entry.content 全文")
	})
}
