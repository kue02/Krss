package repository_test

import (
	"context"
	"testing"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"

	"github.com/stretchr/testify/require"
)

// 迁移给 filters 加 sort/fold_low 列由另一棵子树负责；testutil.NewTestDB 已在内存库临时补齐
// 这两列（不改 migrations.go），这里验证仓储层落库与读回往返。父集成树迁移正式加列后照常生效。
func TestFilterRepository_SortFoldLowRoundTrip(t *testing.T) {
	db := testutil.NewTestDB(t)

	repo := repository.NewFilterRepository(db)
	ctx := context.Background()

	view, err := repo.Create(ctx, model.Filter{
		Name:      "值得读",
		Kind:      model.FilterKindView,
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDecision,
		FoldLow:   true,
	})
	require.NoError(t, err)

	got, err := repo.GetByID(ctx, view.ID)
	require.NoError(t, err)
	require.Equal(t, model.FilterSortDecision, got.Sort)
	require.True(t, got.FoldLow)

	// List 读回同样带这两列
	list, err := repo.List(ctx)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Equal(t, model.FilterSortDecision, list[0].Sort)
	require.True(t, list[0].FoldLow)

	// Update 往返：关掉折叠、改回默认排序
	got.FoldLow = false
	got.Sort = model.FilterSortDefault
	require.NoError(t, repo.Update(ctx, got))
	again, err := repo.GetByID(ctx, view.ID)
	require.NoError(t, err)
	require.Equal(t, "", again.Sort)
	require.False(t, again.FoldLow)

	// rule 行：仓储原样存（sort/foldLow 的清空规范化在 service 层），fold_low 0/1 落库可读回。
	rule, err := repo.Create(ctx, model.Filter{
		Name:      "规则",
		Kind:      model.FilterKindRule,
		ScopeType: model.FilterScopeAll,
		Sort:      model.FilterSortDecision,
		FoldLow:   true,
		Conditions: []model.FilterCondition{{
			Field: model.FilterFieldTitle, Operator: model.FilterOpContains, Value: "x",
		}},
		Actions: model.FilterActions{Mute: true},
	})
	require.NoError(t, err)
	ruleGot, err := repo.GetByID(ctx, rule.ID)
	require.NoError(t, err)
	require.Equal(t, model.FilterSortDecision, ruleGot.Sort)
	require.True(t, ruleGot.FoldLow)
}
