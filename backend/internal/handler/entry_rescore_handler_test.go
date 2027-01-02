package handler_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/handler"
	repomock "krss/backend/internal/repository/mock"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

type rescoreScorerStub struct {
	called int
	entry  int64
}

func (s *rescoreScorerStub) ScoreNewEntriesAsync(_ context.Context, _ model.Feed, _ []model.Entry) {}
func (s *rescoreScorerStub) RescoreEntryAsync(_ context.Context, id int64)                         { s.entry = id }
func (s *rescoreScorerStub) RescoreEntryNowAsync(_ context.Context, id int64) {
	s.called++
	s.entry = id
}

type rescoreResponseJSON struct {
	Status string           `json:"status"`
	Item   *qualityItemJSON `json:"item"`
	Extra  map[string]any   `json:"-"`
}

func TestEntryHandler_RescoreQualityReturnsPersistedEffectiveItem(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()
	mockQuality := repomock.NewMockEntryAIQualityRepository(ctrl)
	scorer := &rescoreScorerStub{}
	h := handler.NewEntryHandler(nil, nil, scorer).WithQualityRepository(mockQuality)

	updated := time.Date(2027, 1, 2, 13, 30, 0, 0, time.UTC)
	mockQuality.EXPECT().GetBatch(gomock.Any(), []int64{123}).Return(map[int64]model.EntryAIQuality{
		123: {EntryID: 123, Quality: 78, Category: "教程", Corrected: true, UpdatedAt: updated,
			Details:    `{"rubric":"krss-quality-rubric-v2","scoreVersion":"krss-quality-score-v2","final":78}`,
			Correction: `{"corrected":true,"actions":["too_high","set_category"],"reason":"low_info","note":"保留"}`},
	}, nil)

	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/api/entries/123/quality/rescore", nil)
	c, rec := newTestContext(e, req)
	setPathParams(c, map[string]string{"id": "123"})

	require.NoError(t, h.RescoreQuality(c))
	require.Equal(t, http.StatusAccepted, rec.Code)
	require.Equal(t, 1, scorer.called)
	require.Equal(t, int64(123), scorer.entry)

	var resp rescoreResponseJSON
	parseJSONResponse(t, rec, &resp)
	require.Equal(t, "completed", resp.Status)
	require.NotNil(t, resp.Item)
	require.Equal(t, 78, resp.Item.Quality)
	require.Equal(t, "教程", resp.Item.Category)
	require.Contains(t, rec.Body.String(), `"updatedAt":"2027-01-02T13:30:00Z"`)
	require.Contains(t, rec.Body.String(), `"corrected":true`)
}

var _ service.QualityAutoScorer = (*rescoreScorerStub)(nil)
