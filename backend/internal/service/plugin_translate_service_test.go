package service

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/kue02/krss/sdk/plugin"
	"github.com/stretchr/testify/require"
	"krss/backend/internal/service/ai"
)

func TestTranslateChannelParsing(t *testing.T) {
	pluginID, providerID, ok := ai.ParsePluginTranslateChannel("plugin:deepl.deepl")
	require.True(t, ok)
	require.Equal(t, "deepl", pluginID)
	require.Equal(t, "deepl", providerID)

	for _, bad := range []string{"", "deepl", "plugin:", "plugin:.deepl", "plugin:deepl.", "plugin:a.b.c"} {
		require.False(t, ai.IsPluginTranslateChannel(bad), "bad channel %q", bad)
	}
	require.True(t, ai.IsTranslateChannel("google"))
	require.True(t, ai.IsTranslateChannel("plugin:deepl.deepl"))
	require.Equal(t,
		[]string{"google", "plugin:deepl.deepl"},
		ai.NormalizeTranslateChannels([]string{"google", " plugin:deepl.deepl ", "bogus", "google"}),
	)
}

func TestTranslateFreeTextChannelsMixed_PluginOnly(t *testing.T) {
	var got plugin.TranslateRequest
	var gotPluginID, gotProviderID string
	SetPluginTextTranslator(func(_ context.Context, pluginID, providerID string, req plugin.TranslateRequest) (plugin.TranslateResponse, error) {
		gotPluginID, gotProviderID, got = pluginID, providerID, req
		return plugin.TranslateResponse{Texts: []string{"你好"}}, nil
	})
	t.Cleanup(func() { SetPluginTextTranslator(nil) })

	out, used, err := translateFreeTextChannelsMixed(context.Background(), nil, []string{"plugin:deepl.deepl"}, " hello ", "zh-CN")
	require.NoError(t, err)
	require.Equal(t, "你好", out)
	require.Equal(t, "plugin:deepl.deepl", used)
	require.Equal(t, "deepl", gotPluginID)
	require.Equal(t, "deepl", gotProviderID)
	require.Equal(t, []string{"hello"}, got.Texts, "单段翻译前会 trim")
	require.Equal(t, "zh-CN", got.TargetLang)
}

func TestTranslateFreeTextChannelsMixed_FallsThroughPluginFailure(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	SetPluginTextTranslator(func(_ context.Context, pluginID, _ string, req plugin.TranslateRequest) (plugin.TranslateResponse, error) {
		mu.Lock()
		calls = append(calls, pluginID)
		mu.Unlock()
		if pluginID == "bad" {
			return plugin.TranslateResponse{}, errors.New("boom")
		}
		return plugin.TranslateResponse{Texts: []string{"ok:" + req.Texts[0]}}, nil
	})
	t.Cleanup(func() { SetPluginTextTranslator(nil) })

	out, used, err := translateFreeTextChannelsMixed(context.Background(), nil, []string{"plugin:bad.deepl", "plugin:good.deepl"}, "text", "en")
	require.NoError(t, err)
	require.Equal(t, "ok:text", out)
	require.Equal(t, "plugin:good.deepl", used)
	require.Equal(t, []string{"bad", "good"}, calls)
}

func TestTranslateFreeTextsChannelsMixed_BatchKeepsEmptySlots(t *testing.T) {
	var got []string
	SetPluginTextTranslator(func(_ context.Context, _ string, _ string, req plugin.TranslateRequest) (plugin.TranslateResponse, error) {
		got = append([]string(nil), req.Texts...)
		return plugin.TranslateResponse{Texts: []string{"一", "三"}}, nil
	})
	t.Cleanup(func() { SetPluginTextTranslator(nil) })

	out, used, err := translateFreeTextsChannelsMixed(context.Background(), nil, []string{"plugin:deepl.deepl"}, []string{"one", " ", "three"}, "zh-CN")
	require.NoError(t, err)
	require.Equal(t, "plugin:deepl.deepl", used)
	require.Equal(t, []string{"one", "three"}, got, "空文本不送给插件")
	require.Equal(t, []string{"一", "", "三"}, out)
}

func TestTranslateViaPluginChannel_RejectsLengthMismatch(t *testing.T) {
	SetPluginTextTranslator(func(_ context.Context, _ string, _ string, _ plugin.TranslateRequest) (plugin.TranslateResponse, error) {
		return plugin.TranslateResponse{Texts: []string{"only-one"}}, nil
	})
	t.Cleanup(func() { SetPluginTextTranslator(nil) })

	_, err := translateViaPluginChannel(context.Background(), "deepl", "deepl", []string{"a", "b"}, "zh-CN")
	require.Error(t, err)
	require.Contains(t, err.Error(), "1 results for 2 inputs", "数量不匹配要报错")
}
