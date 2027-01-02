package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestCompareResultRecords(t *testing.T) {
	baseline := []resultRecord{
		{EntryID: "1", Quality: 70, Category: "评测", IsAd: false, IsClickbait: false},
		{EntryID: "2", Quality: 50, Category: "教程", IsAd: true, IsClickbait: false},
		{EntryID: "3", Quality: 80, Category: "新闻资讯"},
		{EntryID: "4", Error: "failed",
			Quality: 0, Category: ""},
	}
	current := []resultRecord{
		{EntryID: "1", Quality: 60, Category: "教程", IsAd: false, IsClickbait: true},
		{EntryID: "2", Quality: 55, Category: "教程", IsAd: true, IsClickbait: false},
		{EntryID: "3", Quality: 85, Category: "新闻资讯"},
		{EntryID: "4", Quality: 42, Category: "评测"},
		{EntryID: "5", Quality: 66, Category: "评测"},
	}
	out := compareResultRecords(current, baseline)
	require.Equal(t, len(baseline), out.BaselineCount)
	require.Equal(t, len(current), out.CurrentCount)
	require.Equal(t, 4, out.Matched)
	require.Equal(t, 1, out.OnlyCurrent)
	require.Equal(t, 0, out.OnlyBaseline)
	require.Equal(t, 3, out.BaselineOK)
	require.Equal(t, 4, out.CurrentOK)
	require.Equal(t, 1, out.CategoryChanged, "entry 1 分类变化")
	require.Equal(t, []string{"1"}, out.CategoryChangedEntryIDs)
	require.Equal(t, 1, out.ClickbaitChanged, "entry 1 标题党标记变化")
	require.Equal(t, 0, out.AdChanged)
	require.Equal(t, 10, out.MaxAbsDelta)
	// 只统计双方都成功的 3 条：delta -10,+5,+5 => mean signed 0，mean abs 6.67。
	require.InDelta(t, 0.0, out.MeanSignedDelta, 0.01)
	require.InDelta(t, 6.67, out.MeanAbsDelta, 0.01)
}

func TestLoadResultRecordsAndDatasetInfo(t *testing.T) {
	dir := t.TempDir()
	resultsPath := filepath.Join(dir, "results.jsonl")
	content := `{"entryId":"1","quality":70,"category":"评测"}` + "\n\n" + `{"entryId":"2","quality":80,"category":"教程"}` + "\n"
	require.NoError(t, os.WriteFile(resultsPath, []byte(content), 0o644))
	got, err := loadResultRecords(resultsPath)
	require.NoError(t, err)
	require.Len(t, got, 2)
	require.Equal(t, 70, got[0].Quality)

	info, err := datasetInfoForFile(resultsPath)
	require.NoError(t, err)
	require.NotNil(t, info)
	require.Equal(t, 2, info.Count)
	require.Len(t, info.SHA256, 64)

	emptyInfo, err := datasetInfoForFile("   ")
	require.NoError(t, err)
	require.Nil(t, emptyInfo)

	_, err = datasetInfoForFile(filepath.Join(dir, "missing.jsonl"))
	require.Error(t, err)
	_, err = loadResultRecords(filepath.Join(dir, "missing.jsonl"))
	require.Error(t, err)
}

func TestComputeCorrectionEvalMetrics_SameDenominatorOnFailure(t *testing.T) {
	items := []correctionEvalItem{
		{
			OriginalCategory: "评测", OriginalIsAd: false, OriginalIsClickbait: false,
			CorrectedCategory: "教程", CorrectedIsAd: false, CorrectedIsClickbait: false,
			BaselineScoreError: 10, FreshError: "entry missing",
		},
		{
			OriginalCategory: "评测", OriginalIsAd: false, OriginalIsClickbait: false,
			CorrectedCategory: "评测", CorrectedIsAd: true, CorrectedIsClickbait: true,
			BaselineScoreError: 20, FreshScoreError: 5,
			FreshCategory: "评测", FreshIsAd: true, FreshIsClickbait: true,
		},
	}
	baseline := computeCorrectionEvalMetrics(items, false)
	current := computeCorrectionEvalMetrics(items, true)
	require.Equal(t, 1, baseline.Count, "获取失败的条目不应只进入基线分母")
	require.Equal(t, 1, current.Count)
	require.InDelta(t, 20.0, baseline.MeanAbsScoreError, 0.01)
	require.InDelta(t, 5.0, current.MeanAbsScoreError, 0.01)
	require.InDelta(t, 100.0, baseline.ExactCategoryPct, 0.01)
	require.InDelta(t, 100.0, current.ExactCategoryPct, 0.01)
}
