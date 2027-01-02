package service

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestImportLocalBundle_MarketAndRemove(t *testing.T) {
	reg := bundleRegistryServer(t,
		[]map[string]any{{"id": "bark", "name": "Bark 推送", "version": "1.0.0", "platforms": map[string]any{}}},
		nil)
	svc := newBundleTestService(t, reg.URL+"/registry.json", reg.Client())
	ctx := context.Background()

	raw := []byte(`{"id":"starter","name":"本地开箱包","description":"本地 JSON","plugins":[{"url":"` + reg.URL + `#bark"}]}`)
	item, err := svc.ImportLocalBundle(ctx, "local-bundle.json", raw)
	require.NoError(t, err)
	require.True(t, item.Imported)
	require.True(t, item.SourceRemovable)
	require.True(t, strings.HasPrefix(item.Source, localBundleSourcePrefix), item.Source)
	require.True(t, strings.HasPrefix(item.ID, "imported:"), item.ID)
	require.True(t, strings.HasSuffix(item.ID, ":starter"), item.ID)
	require.Equal(t, "本地开箱包", item.Name)

	items, err := svc.Market(ctx)
	require.NoError(t, err)
	var found *MarketItem
	for i := range items {
		if items[i].ID == item.ID {
			found = &items[i]
		}
	}
	require.NotNil(t, found, "本地导入包应出现在发现列表")
	require.Equal(t, "bundle", found.Kind)
	require.True(t, found.SourceRemovable)

	// 加入已安装（不装成员）后移除来源：本地快照仍保留，但不再显示「移除来源」。
	_, err = svc.AddInstalledBundle(ctx, item.ID)
	require.NoError(t, err)
	require.NoError(t, svc.RemoveImportedBundle(ctx, item.Source))

	items, err = svc.Market(ctx)
	require.NoError(t, err)
	found = nil
	for i := range items {
		if items[i].ID == item.ID {
			found = &items[i]
		}
	}
	require.NotNil(t, found, "移除来源后已安装记录仍应保留本地快照")
	require.Equal(t, "local", found.Tier)
	require.True(t, found.BundleInstalled)
	require.Empty(t, found.Source)
	require.False(t, found.SourceRemovable)
}

func TestImportLocalBundle_ValidationAndOverwrite(t *testing.T) {
	reg := bundleRegistryServer(t,
		[]map[string]any{{"id": "bark", "name": "Bark 推送", "version": "1.0.0", "platforms": map[string]any{}}},
		nil)
	svc := newBundleTestService(t, reg.URL+"/registry.json", reg.Client())
	ctx := context.Background()

	_, err := svc.ImportLocalBundle(ctx, "bad.json", []byte(`{not json`))
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	_, err = svc.ImportLocalBundle(ctx, "empty.json", []byte(`{"id":"x","plugins":[]}`))
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	_, err = svc.ImportLocalBundle(ctx, "big.json", []byte(strings.Repeat(" ", bundleManifestMaxBytes+1)))
	require.ErrorIs(t, err, ErrPluginBundleInvalid)

	// 同名文件重新导入：覆盖内容并只保留一条，不重复堆积；支持 UTF-8 BOM。
	first, err := svc.ImportLocalBundle(ctx, "combo.json", []byte(`{"id":"combo","name":"旧名字","plugins":[{"url":"`+reg.URL+`#bark"}]}`))
	require.NoError(t, err)
	second, err := svc.ImportLocalBundle(ctx, "combo.json", append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{"id":"combo","name":"新名字","plugins":[{"url":"`+reg.URL+`#bark"}]}`)...))
	require.NoError(t, err)
	require.Equal(t, first.ID, second.ID)
	require.Equal(t, first.Source, second.Source)
	require.Equal(t, "新名字", second.Name)

	locals := svc.localBundleItems(ctx)
	require.Len(t, locals, 1)
	require.Equal(t, "新名字", locals[0].Name)
}

func TestImportedBundleLimitCountsLocalAndURLTogether(t *testing.T) {
	reg := bundleRegistryServer(t,
		[]map[string]any{{"id": "bark", "name": "Bark 推送", "version": "1.0.0", "platforms": map[string]any{}}},
		nil)
	svc := newBundleTestService(t, reg.URL+"/registry.json", reg.Client())
	ctx := context.Background()
	raw := []byte(`{"id":"starter","plugins":[{"url":"` + reg.URL + `#bark"}]}`)
	for i := 0; i < maxImportedBundles; i++ {
		_, err := svc.ImportLocalBundle(ctx, fmt.Sprintf("local-%02d.json", i), raw)
		require.NoError(t, err)
	}
	// 本地导入已占满上限：URL 导入也必须被拦下，不能另开一份 20 个额度。
	_, err := svc.ImportBundle(ctx, "https://example.com/never-fetched.json")
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	// 同上限下新本地文件同样被拦下；已有同名文件仍允许覆盖更新。
	_, err = svc.ImportLocalBundle(ctx, "overflow.json", raw)
	require.ErrorIs(t, err, ErrPluginBundleInvalid)
	_, err = svc.ImportLocalBundle(ctx, "local-00.json", raw)
	require.NoError(t, err)
}
