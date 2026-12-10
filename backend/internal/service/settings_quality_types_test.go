package service_test

import (
	"context"
	"testing"

	"krss/backend/internal/service"
	"krss/backend/internal/service/ai"

	"github.com/stretchr/testify/require"
)

// 设置往返：类型范围缺省 ["article"]、重打分缺省 true（issue #12 阶段三 D）。
func TestSettingsService_QualityTypesAndRescoreDefaults(t *testing.T) {
	repo := newSettingsRepoStub()
	svc := service.NewSettingsService(repo, ai.NewRateLimiter(0))

	settings, err := svc.GetAISettings(context.Background())
	require.NoError(t, err)
	require.Equal(t, []string{"article"}, settings.QualityAutoScoreTypes, "类型范围缺省应为 [article]")
	require.True(t, settings.QualityRescoreOnFullText, "重打分缺省应开")
}

// 设置往返：显式保存类型范围与关闭重打分后读回一致（issue #12 阶段三 D）。
func TestSettingsService_QualityTypesAndRescoreRoundTrip(t *testing.T) {
	repo := newSettingsRepoStub()
	svc := service.NewSettingsService(repo, ai.NewRateLimiter(0))

	err := svc.SetAISettings(context.Background(), &service.AISettings{
		Provider:                 ai.ProviderOpenAI,
		SummaryLanguage:          "zh-CN",
		RateLimit:                ai.DefaultRateLimit,
		QualityAutoScore:         true,
		QualityAutoScoreTypes:    []string{"article", "video"},
		QualityRescoreOnFullText: false,
	})
	require.NoError(t, err)

	got, err := svc.GetAISettings(context.Background())
	require.NoError(t, err)
	require.Equal(t, []string{"article", "video"}, got.QualityAutoScoreTypes)
	require.False(t, got.QualityRescoreOnFullText)
}
