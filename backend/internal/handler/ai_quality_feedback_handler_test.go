package handler_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/handler"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
)

type stubQualityFeedbackService struct {
	got service.QualityFeedbackRequest
	res *service.QualityFeedbackResult
	err error
}

func (s *stubQualityFeedbackService) Apply(_ context.Context, req service.QualityFeedbackRequest) (*service.QualityFeedbackResult, error) {
	s.got = req
	return s.res, s.err
}

type qualityFeedbackResponseJSON struct {
	Item struct {
		Quality    int                            `json:"quality"`
		Category   string                         `json:"category"`
		IsAd       bool                           `json:"isAd"`
		Correction *service.QualityCorrectionView `json:"correction"`
		Details    map[string]any                 `json:"details"`
	} `json:"item"`
	FeedbackID    int64  `json:"feedbackId"`
	AppliedAction string `json:"appliedAction"`
}

func TestAIQualityHandler_SubmitFeedback_Success(t *testing.T) {
	stub := &stubQualityFeedbackService{}
	h := handler.NewAIQualityHandler(nil, nil, nil).WithQualityFeedback(stub)

	q := qualityRowForHandler()
	q.Quality = 71
	q.Category = "教程"
	q.Corrected = true
	q.AISnapshot = service.BuildQualityOriginalSnapshot(qualityRowForHandler())
	q.Correction = `{"corrected":true,"actions":["too_high","set_category"],"reason":"category_mismatch","note":"其实是教程","updatedAt":"2027-01-02T10:00:00+08:00"}`
	stub.res = &service.QualityFeedbackResult{Quality: q, FeedbackID: 42, AppliedAction: "set_category"}

	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/ai/quality/feedback", map[string]any{
		"entryId": "123456", "action": "set_category", "category": "教程", "reason": "category_mismatch", "feedbackId": 7,
	})
	c, rec := newTestContext(e, req)
	err := h.SubmitFeedback(c)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)

	require.Equal(t, int64(123456), stub.got.EntryID)
	require.Equal(t, "set_category", stub.got.Action)
	require.Equal(t, "教程", stub.got.Category)
	require.Equal(t, "category_mismatch", stub.got.Reason)
	require.Equal(t, int64(7), stub.got.FeedbackID)

	var resp qualityFeedbackResponseJSON
	assertJSONResponse(t, rec, http.StatusOK, &resp)
	require.Equal(t, 71, resp.Item.Quality)
	require.Equal(t, "教程", resp.Item.Category)
	require.Equal(t, 42, int(resp.FeedbackID))
	require.Equal(t, "set_category", resp.AppliedAction)
	require.NotNil(t, resp.Item.Correction)
	require.True(t, resp.Item.Correction.Corrected)
	require.Equal(t, []string{"too_high", "set_category"}, resp.Item.Correction.Actions)
	require.Equal(t, "category_mismatch", resp.Item.Correction.Reason)
	require.Equal(t, "其实是教程", resp.Item.Correction.Note)
	require.NotNil(t, resp.Item.Correction.Original)
	require.Equal(t, 81, resp.Item.Correction.Original.Quality)
	require.Equal(t, "评测", resp.Item.Correction.Original.Category)
}

func TestAIQualityHandler_SubmitFeedback_Errors(t *testing.T) {
	t.Run("service missing returns 503", func(t *testing.T) {
		h := handler.NewAIQualityHandler(nil, nil, nil)
		e := newTestEcho()
		req := newJSONRequest(http.MethodPost, "/ai/quality/feedback", map[string]any{"entryId": "1", "action": "too_high"})
		c, rec := newTestContext(e, req)
		require.NoError(t, h.SubmitFeedback(c))
		require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	})

	t.Run("invalid entry id returns 400 before service", func(t *testing.T) {
		stub := &stubQualityFeedbackService{}
		h := handler.NewAIQualityHandler(nil, nil, nil).WithQualityFeedback(stub)
		e := newTestEcho()
		req := newJSONRequest(http.MethodPost, "/ai/quality/feedback", map[string]any{"entryId": "abc", "action": "too_high"})
		c, rec := newTestContext(e, req)
		require.NoError(t, h.SubmitFeedback(c))
		require.Equal(t, http.StatusBadRequest, rec.Code)
		require.Zero(t, stub.got.EntryID)
	})

	cases := []struct {
		name string
		err  error
		code int
	}{
		{"invalid action 400", fmt.Errorf("%w: unknown action", service.ErrInvalid), http.StatusBadRequest},
		{"missing score 404", service.ErrQualityScoreNotFound, http.StatusNotFound},
		{"superseded 409", service.ErrQualityFeedbackSuperseded, http.StatusConflict},
		{"noop 409", service.ErrQualityFeedbackNoop, http.StatusConflict},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := &stubQualityFeedbackService{err: tc.err}
			h := handler.NewAIQualityHandler(nil, nil, nil).WithQualityFeedback(stub)
			e := newTestEcho()
			req := newJSONRequest(http.MethodPost, "/ai/quality/feedback", map[string]any{"entryId": "9", "action": "too_high"})
			c, rec := newTestContext(e, req)
			require.NoError(t, h.SubmitFeedback(c))
			require.Equal(t, tc.code, rec.Code)
		})
	}
}

func qualityRowForHandler() model.EntryAIQuality {
	return model.EntryAIQuality{
		EntryID:       123456,
		Quality:       81,
		Category:      "评测",
		IsAd:          true,
		AdProb:        0.9,
		IsClickbait:   true,
		ClickbaitProb: 0.7,
		Confidence:    0.85,
		Model:         "jev-latest",
		ProviderName:  "typesafe",
		Details:       `{"rubric":"krss-quality-rubric-v2","scoreVersion":"krss-quality-score-v2"}`,
	}
}
