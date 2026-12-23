package handler_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"krss/backend/internal/handler"
	"krss/backend/internal/model"
	repomock "krss/backend/internal/repository/mock"
	"krss/backend/internal/service"
	svcmock "krss/backend/internal/service/mock"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

// fakeDecisionScorer 是 service.ReadingDecisionScorer 的黑盒替身。
type fakeDecisionScorer struct {
	queued int
	limit  int
}

func (f *fakeDecisionScorer) ScoreNewEntriesAsync(context.Context, model.Feed, []model.Entry) {}
func (f *fakeDecisionScorer) RescoreAsync(_ context.Context, limit int) int {
	f.limit = limit
	return f.queued
}

// TestAIDecisionHandler_GetProfile 读画像：无记录时空串，有记录原样返回。
func TestAIDecisionHandler_GetProfile(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockSettings := svcmock.NewMockSettingsService(ctrl)
	mockRepo := repomock.NewMockEntryAIDecisionRepository(ctrl)
	scorer := &fakeDecisionScorer{queued: 3}
	h := handler.NewAIDecisionHandler(mockSettings, mockRepo, scorer)

	mockSettings.EXPECT().GetReadingProfile(gomock.Any()).Return(
		&service.ReadingProfile{Interests: "编程", Skip: "广告"}, nil)

	e := newTestEcho()
	req := newJSONRequest(http.MethodGet, "/ai/reading-profile", nil)
	c, rec := newTestContext(e, req)

	require.NoError(t, h.GetProfile(c))
	var resp readingProfileResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Equal(t, "编程", resp.Interests)
	require.Equal(t, "广告", resp.Skip)
}

// TestAIDecisionHandler_PutProfile_OK 保存画像：两段传入 service 落库，返回保存后的结构。
func TestAIDecisionHandler_PutProfile_OK(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockSettings := svcmock.NewMockSettingsService(ctrl)
	mockRepo := repomock.NewMockEntryAIDecisionRepository(ctrl)
	scorer := &fakeDecisionScorer{}
	h := handler.NewAIDecisionHandler(mockSettings, mockRepo, scorer)

	mockSettings.EXPECT().SetReadingProfile(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, p *service.ReadingProfile) error {
			require.True(t, strings.Contains(p.Interests, "编程"), "interests 原文传入，trim 由 service 层完成")
			require.True(t, strings.Contains(p.Skip, "广告"), "skip 原文传入，trim 由 service 层完成")
			return nil
		})
	mockSettings.EXPECT().GetReadingProfile(gomock.Any()).Return(
		&service.ReadingProfile{Interests: "编程", Skip: "广告"}, nil)

	e := newTestEcho()
	req := newJSONRequest(http.MethodPut, "/ai/reading-profile",
		map[string]string{"interests": "  编程  ", "skip": "  广告  "})
	c, rec := newTestContext(e, req)

	require.NoError(t, h.PutProfile(c))
	var resp readingProfileResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Equal(t, "编程", resp.Interests)
	require.Equal(t, "广告", resp.Skip)
}

// TestAIDecisionHandler_PutProfile_TooLong 任一段超 4000 rune → 400，不触达 service。
func TestAIDecisionHandler_PutProfile_TooLong(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockSettings := svcmock.NewMockSettingsService(ctrl)
	mockRepo := repomock.NewMockEntryAIDecisionRepository(ctrl)
	h := handler.NewAIDecisionHandler(mockSettings, mockRepo, &fakeDecisionScorer{})

	e := newTestEcho()
	req := newJSONRequest(http.MethodPut, "/ai/reading-profile",
		map[string]string{"interests": strings.Repeat("汉", 4001), "skip": ""})
	c, rec := newTestContext(e, req)

	require.NoError(t, h.PutProfile(c))
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

// TestAIDecisionHandler_GetLabels 只读标签：未判定不返回；entryIds 缺失/非法 400。
func TestAIDecisionHandler_GetLabels(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockSettings := svcmock.NewMockSettingsService(ctrl)
	mockRepo := repomock.NewMockEntryAIDecisionRepository(ctrl)
	h := handler.NewAIDecisionHandler(mockSettings, mockRepo, &fakeDecisionScorer{})

	e := newTestEcho()

	// 缺失 entryIds → 400。
	req := newJSONRequest(http.MethodGet, "/ai/decision/labels", nil)
	c, rec := newTestContext(e, req)
	require.NoError(t, h.GetLabels(c))
	require.Equal(t, http.StatusBadRequest, rec.Code)

	// 纯非法值 → 400。
	req = newJSONRequest(http.MethodGet, "/ai/decision/labels?entryIds=abc", nil)
	c, rec = newTestContext(e, req)
	require.NoError(t, h.GetLabels(c))
	require.Equal(t, http.StatusBadRequest, rec.Code)

	// 1、2 都传入；只有 1 已判定。
	mockRepo.EXPECT().GetByEntryIDs(gomock.Any(), []int64{1, 2}).Return(
		map[int64]model.EntryAIDecision{
			1: {EntryID: 1, Want: 0.75, SkipProb: 0.05, Confidence: 0.9},
		}, nil)
	req = newJSONRequest(http.MethodGet, "/ai/decision/labels?entryIds=1,2", nil)
	c, rec = newTestContext(e, req)
	require.NoError(t, h.GetLabels(c))
	var resp decisionLabelsResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Len(t, resp.Items, 1)
	require.Equal(t, "1", resp.Items[0].EntryID)
	require.InDelta(t, 0.75, resp.Items[0].Want, 1e-9)
	require.InDelta(t, 0.05, resp.Items[0].SkipProb, 1e-9)
	require.InDelta(t, 0.9, resp.Items[0].Confidence, 1e-9)
}

// TestAIDecisionHandler_Rescore 后台重判：默认 200、正数 limit 透传、负数 400。
func TestAIDecisionHandler_Rescore(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockSettings := svcmock.NewMockSettingsService(ctrl)
	mockRepo := repomock.NewMockEntryAIDecisionRepository(ctrl)

	// 指定 limit。
	scorer := &fakeDecisionScorer{queued: 7}
	h := handler.NewAIDecisionHandler(mockSettings, mockRepo, scorer)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/ai/decision/rescore", map[string]int{"limit": 100})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.Rescore(c))
	var resp decisionRescoreResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Equal(t, 7, resp.Queued)
	require.Equal(t, 100, scorer.limit)

	// 空 body → 默认 200。
	scorer2 := &fakeDecisionScorer{queued: 0}
	h2 := handler.NewAIDecisionHandler(mockSettings, mockRepo, scorer2)
	req = newJSONRequest(http.MethodPost, "/ai/decision/rescore", nil)
	c, _ = newTestContext(e, req)
	require.NoError(t, h2.Rescore(c))
	require.Equal(t, 200, scorer2.limit)

	// 负数 → 400。
	req = newJSONRequest(http.MethodPost, "/ai/decision/rescore", map[string]int{"limit": -5})
	c, rec = newTestContext(e, req)
	require.NoError(t, h2.Rescore(c))
	require.Equal(t, http.StatusBadRequest, rec.Code)
}

// TestEntryHandler_List_InvalidSort sort 仅允许 ""/decision，其余 400；decision 透传到 service。
func TestEntryHandler_List_InvalidSort(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	mockService := svcmock.NewMockEntryService(ctrl)
	h := handler.NewEntryHandlerHelper(mockService, nil)
	e := newTestEcho()

	// 非法 sort → 400，不触达 service。
	req := newJSONRequest(http.MethodGet, "/entries?sort=rank", nil)
	c, rec := newTestContext(e, req)
	require.NoError(t, h.List(c))
	require.Equal(t, http.StatusBadRequest, rec.Code)

	// sort=decision → 200，params.Sort 透传。
	mockService.EXPECT().List(gomock.Any(), gomock.Any()).DoAndReturn(
		func(_ context.Context, params service.EntryListParams) ([]model.Entry, error) {
			require.Equal(t, "decision", params.Sort)
			return nil, nil
		})
	req = newJSONRequest(http.MethodGet, "/entries?sort=decision", nil)
	c, rec = newTestContext(e, req)
	require.NoError(t, h.List(c))
	require.Equal(t, http.StatusOK, rec.Code)
}

type readingProfileResponseJSON struct {
	Interests string `json:"interests"`
	Skip      string `json:"skip"`
}

type decisionLabelItemJSON struct {
	EntryID    string  `json:"entryId"`
	Want       float64 `json:"want"`
	SkipProb   float64 `json:"skipProb"`
	Confidence float64 `json:"confidence"`
}

type decisionLabelsResponseJSON struct {
	Items []decisionLabelItemJSON `json:"items"`
}

type decisionRescoreResponseJSON struct {
	Queued int `json:"queued"`
}
