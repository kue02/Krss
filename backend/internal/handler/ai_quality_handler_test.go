package handler_test

import (
	"context"
	"net/http"
	"testing"

	"krss/backend/internal/handler"
	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	repomock "krss/backend/internal/repository/mock"
	"krss/backend/internal/service"
	"krss/backend/internal/service/mock"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

type qualityItemJSON struct {
	Quality       int     `json:"quality"`
	Category      string  `json:"category"`
	IsAd          bool    `json:"isAd"`
	AdProb        float64 `json:"adProb"`
	IsClickbait   bool    `json:"isClickbait"`
	ClickbaitProb float64 `json:"clickbaitProb"`
	Confidence    float64 `json:"confidence"`
	Model         string  `json:"model"`
	ProviderName  string  `json:"providerName"`
	Error         string  `json:"error"`
}

type qualityResponseJSON struct {
	Items map[string]qualityItemJSON `json:"items"`
}

func strp(s string) *string { return &s }

// TestAIQualityHandler_ScoreRecent 覆盖「最近 N 篇打分」：拉列表 → 逐条 JudgeQuality → 落库 → 返回带分项。
func TestAIQualityHandler_ScoreRecent(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockAI := mock.NewMockAIService(ctrl)
	mockEntry := repomock.NewMockEntryRepository(ctrl)
	mockQuality := repomock.NewMockEntryAIQualityRepository(ctrl)
	h := handler.NewAIQualityHandler(mockAI, mockQuality, mockEntry)

	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/ai/quality/recent", map[string]interface{}{"limit": 5})
	c, rec := newTestContext(e, req)

	entry := model.Entry{ID: 7}
	entry.Title = strp("标题")
	entry.Content = strp("正文")
	mockEntry.EXPECT().List(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, filter repository.EntryListFilter) ([]model.Entry, error) {
			// ScoreRecent 只从已启用自动质量打分（quality_auto_score=1）的订阅取条目。
			require.True(t, filter.OnlyQualityAutoScore)
			require.Equal(t, 5, filter.Limit)
			return []model.Entry{entry}, nil
		},
	)
	mockAI.EXPECT().JudgeQuality(gomock.Any(), "标题", "正文").Return(&service.QualityScore{
		Quality: 80, Category: "评测", IsAd: false, AdProb: 0.1,
		IsClickbait: true, ClickbaitProb: 0.7, Confidence: 0.9,
		Model: "jev-latest", ProviderName: "typesafe",
		Details: map[string]any{"reason": "ok"},
	}, nil)
	mockQuality.EXPECT().Save(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, q model.EntryAIQuality) error {
			require.Equal(t, int64(7), q.EntryID)
			require.Equal(t, 80, q.Quality)
			require.Equal(t, "评测", q.Category)
			return nil
		},
	)

	err := h.ScoreRecent(c)
	require.NoError(t, err)

	var resp qualityResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Contains(t, resp.Items, "7")
	item := resp.Items["7"]
	require.Equal(t, 80, item.Quality)
	require.Equal(t, "评测", item.Category)
	require.True(t, item.IsClickbait)
	require.Equal(t, "typesafe", item.ProviderName)
	require.Empty(t, item.Error)
}

// TestAIQualityHandler_ScoreBatch_Empty 空 entryIds 直接 400，不触达仓储与服务。
func TestAIQualityHandler_ScoreBatch_Empty(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockAI := mock.NewMockAIService(ctrl)
	mockEntry := repomock.NewMockEntryRepository(ctrl)
	mockQuality := repomock.NewMockEntryAIQualityRepository(ctrl)
	h := handler.NewAIQualityHandler(mockAI, mockQuality, mockEntry)

	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/ai/quality/batch", map[string]interface{}{"entryIds": []string{}})
	c, rec := newTestContext(e, req)

	err := h.ScoreBatch(c)
	require.NoError(t, err)
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

// TestAIQualityHandler_GetLabels 只读标签：直接读仓储，不触发打分。
func TestAIQualityHandler_GetLabels(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockAI := mock.NewMockAIService(ctrl)
	mockEntry := repomock.NewMockEntryRepository(ctrl)
	mockQuality := repomock.NewMockEntryAIQualityRepository(ctrl)
	h := handler.NewAIQualityHandler(mockAI, mockQuality, mockEntry)

	e := newTestEcho()
	req := newJSONRequest(http.MethodGet, "/ai/quality/labels?entryIds=1,2", nil)
	c, rec := newTestContext(e, req)

	mockQuality.EXPECT().GetBatch(gomock.Any(), []int64{1, 2}).Return(map[int64]model.EntryAIQuality{
		1: {EntryID: 1, Quality: 60, Category: "新闻资讯", Model: "jev-latest", ProviderName: "typesafe"},
	}, nil)

	err := h.GetLabels(c)
	require.NoError(t, err)

	var resp qualityResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Contains(t, resp.Items, "1")
	require.NotContains(t, resp.Items, "2")
	require.Equal(t, 60, resp.Items["1"].Quality)
	require.Equal(t, "新闻资讯", resp.Items["1"].Category)
}

// TestAIQualityHandler_ScoreBatch_Concurrent P2-C：并发打分下结果按 id 一一对应，
// 单条失败（条目不存在 / 打分报错）不中断整批。
func TestAIQualityHandler_ScoreBatch_Concurrent(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockAI := mock.NewMockAIService(ctrl)
	mockEntry := repomock.NewMockEntryRepository(ctrl)
	mockQuality := repomock.NewMockEntryAIQualityRepository(ctrl)
	h := handler.NewAIQualityHandler(mockAI, mockQuality, mockEntry)

	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/ai/quality/batch", map[string]interface{}{
		"entryIds": []string{"11", "12", "13"},
	})
	c, rec := newTestContext(e, req)

	t11, c11 := strp("t11"), strp("c11")
	t13, c13 := strp("t13"), strp("c13")
	mockEntry.EXPECT().GetByID(gomock.Any(), int64(11)).Return(model.Entry{ID: 11, Title: t11, Content: c11}, nil)
	mockEntry.EXPECT().GetByID(gomock.Any(), int64(12)).Return(model.Entry{}, context.Canceled) // 条目不存在
	mockEntry.EXPECT().GetByID(gomock.Any(), int64(13)).Return(model.Entry{ID: 13, Title: t13, Content: c13}, nil)

	mockAI.EXPECT().JudgeQuality(gomock.Any(), "t11", "c11").Return(&service.QualityScore{
		Quality: 90, Category: "教程", Model: "m", ProviderName: "typesafe",
	}, nil)
	mockQuality.EXPECT().Save(gomock.Any(), gomock.Any()).Return(nil)
	mockAI.EXPECT().JudgeQuality(gomock.Any(), "t13", "c13").Return(nil, context.DeadlineExceeded)

	err := h.ScoreBatch(c)
	require.NoError(t, err)

	var resp qualityResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Len(t, resp.Items, 3)
	require.Equal(t, 90, resp.Items["11"].Quality)
	require.Empty(t, resp.Items["11"].Error)
	require.Equal(t, "entry not found", resp.Items["12"].Error)
	require.NotEmpty(t, resp.Items["13"].Error)
}
