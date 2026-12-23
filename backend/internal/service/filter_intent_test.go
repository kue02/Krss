package service_test

import (
	"context"
	"strings"
	"testing"

	"krss/backend/internal/model"
	"krss/backend/internal/service"

	"github.com/stretchr/testify/require"
)

// intent 条件配对校验：intent 只能配 matches，matches 只能配 intent，value 非空且 ≤200 rune。
func TestValidate_IntentOperatorPairing(t *testing.T) {
	base := service.FilterWriteParams{
		Kind:       model.FilterKindRule,
		ScopeType:  model.FilterScopeAll,
		Conditions: []model.FilterCondition{},
		Actions:    model.FilterActions{Mute: true},
	}

	// intent + matches + 合法 value → 通过
	ok := base
	ok.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: "关于天气，不含广告",
	}}
	require.NoError(t, service.ValidateFilterParamsBody(ok))

	// intent 配 contains → 拦
	badOp := base
	badOp.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldIntent, Operator: model.FilterOpContains, Value: "天气",
	}}
	require.ErrorIs(t, service.ValidateFilterParamsBody(badOp), service.ErrInvalidFilter)

	// 普通字段配 matches → 拦
	badField := base
	badField.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldTitle, Operator: model.FilterOpMatches, Value: "天气",
	}}
	require.ErrorIs(t, service.ValidateFilterParamsBody(badField), service.ErrInvalidFilter)

	// intent 空 value → 拦
	empty := base
	empty.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: "   ",
	}}
	require.ErrorIs(t, service.ValidateFilterParamsBody(empty), service.ErrInvalidFilter)

	// intent 201 rune → 拦；200 rune → 通过
	tooLong := base
	tooLong.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: strings.Repeat("a", 201),
	}}
	require.ErrorIs(t, service.ValidateFilterParamsBody(tooLong), service.ErrInvalidFilter)

	boundary := base
	boundary.Conditions = []model.FilterCondition{{
		Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: strings.Repeat("a", 200),
	}}
	require.NoError(t, service.ValidateFilterParamsBody(boundary))
}

// 视图条件放宽：只有 sort=decision 的「值得读」视图允许空 conditions；其它视图空条件仍拒绝。
func TestValidate_ViewSortConditions(t *testing.T) {
	view := func(sort string, conditions []model.FilterCondition) service.FilterWriteParams {
		return service.FilterWriteParams{
			Name:       "视图",
			Kind:       model.FilterKindView,
			ScopeType:  model.FilterScopeAll,
			Sort:       sort,
			Conditions: conditions,
		}
	}
	cond := []model.FilterCondition{{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"}}

	// decision 排序 + 空条件 → 通过（all + 无额外条件）
	require.NoError(t, service.ValidateFilterParams(view(model.FilterSortDecision, nil)))

	// 默认排序 + 空条件 → 拦
	require.ErrorIs(t, service.ValidateFilterParams(view(model.FilterSortDefault, nil)), service.ErrInvalidFilter)

	// 非法 sort 值 → 拦
	require.ErrorIs(t, service.ValidateFilterParams(view("weird", cond)), service.ErrInvalidFilter)

	// decision 排序 + 带条件 → 通过
	require.NoError(t, service.ValidateFilterParams(view(model.FilterSortDecision, cond)))
}

// 规则保存时 sort/foldLow 一律被清空；视图保存时按 sort 规范化折叠开关。
func TestFilterService_SortFoldLowNormalization(t *testing.T) {
	fixture := newFilterFixture(t)
	ctx := context.Background()

	// rule：即便入参带 sort/foldLow，落库后必须清空
	rule, err := fixture.service.Create(ctx, service.FilterWriteParams{
		Name:      "天气静音",
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDecision,
		FoldLow:   true,
		Conditions: []model.FilterCondition{{
			Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: "天气",
		}},
		Actions: model.FilterActions{Mute: true},
	})
	require.NoError(t, err)
	require.Equal(t, "", rule.Sort)
	require.False(t, rule.FoldLow)

	reloaded, err := fixture.filters.GetByID(ctx, rule.ID)
	require.NoError(t, err)
	require.Equal(t, "", reloaded.Sort)
	require.False(t, reloaded.FoldLow)

	// view：sort=decision 保留，foldLow 保留
	view, err := fixture.service.Create(ctx, service.FilterWriteParams{
		Name:      "值得读",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDecision,
		FoldLow:   true,
	})
	require.NoError(t, err)
	require.Equal(t, model.FilterSortDecision, view.Sort)
	require.True(t, view.FoldLow)

	// view：sort 默认时 foldLow 被强制关掉
	viewPlain, err := fixture.service.Create(ctx, service.FilterWriteParams{
		Name:      "普通视图",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDefault,
		FoldLow:   true,
		Conditions: []model.FilterCondition{{
			Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x",
		}},
	})
	require.NoError(t, err)
	require.Equal(t, "", viewPlain.Sort)
	require.False(t, viewPlain.FoldLow)

	// Update 路径同样规范化：把上面的 decision 视图改成默认排序，foldLow 应被清掉
	updated, err := fixture.service.Update(ctx, view.ID, service.FilterWriteParams{
		Name:      "值得读",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDefault,
		FoldLow:   true,
		Conditions: []model.FilterCondition{{
			Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x",
		}},
	})
	require.NoError(t, err)
	require.Equal(t, "", updated.Sort)
	require.False(t, updated.FoldLow)
}

// hasAICondition 必须把 intent 算作 AI 条件（决定要不要把判定结果写回规则）。
func TestHasAICondition_IncludesIntent(t *testing.T) {
	require.True(t, service.HasAIConditionForTest([]model.FilterCondition{
		{Field: model.FilterFieldIntent, Operator: model.FilterOpMatches, Value: "天气"},
	}))
	require.True(t, service.HasAIConditionForTest([]model.FilterCondition{
		{Field: model.FilterFieldAIRelevance, Operator: model.FilterOpIsRelevant, Value: "主题"},
	}))
	require.False(t, service.HasAIConditionForTest([]model.FilterCondition{
		{Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x"},
	}))
}
