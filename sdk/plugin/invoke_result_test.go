package plugin_test

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
)

func TestInvokeResult_ErrorCodeOmitempty(t *testing.T) {
	// 旧插件不带 errorCode：序列化后不出现该字段（零回归）。
	raw, err := json.Marshal(plugin.InvokeResult{Kind: plugin.ResultKindToast, Message: "ok"})
	require.NoError(t, err)
	require.NotContains(t, string(raw), "errorCode")

	// 带错误码时原样下发。
	raw, err = json.Marshal(plugin.InvokeResult{
		Kind:      plugin.ResultKindToast,
		Message:   "未配置",
		ErrorCode: plugin.ErrorCodeNotConfigured,
	})
	require.NoError(t, err)
	require.JSONEq(t, `{"kind":"toast","message":"未配置","errorCode":"not_configured"}`, string(raw))

	var decoded plugin.InvokeResult
	require.NoError(t, json.Unmarshal(raw, &decoded))
	require.Equal(t, plugin.ErrorCodeNotConfigured, decoded.ErrorCode)
}

func TestCapabilityResult_ErrorCodeOmitempty(t *testing.T) {
	// 无错误码时序列化不落 errorCode（旧插件 / 旧行为零回归）。
	raw, err := json.Marshal(plugin.CapabilityResult{Payload: json.RawMessage(`{"texts":["a"]}`)})
	require.NoError(t, err)
	require.NotContains(t, string(raw), "errorCode")

	// 带合法错误码时原样透传。
	raw, err = json.Marshal(plugin.CapabilityResult{Payload: json.RawMessage(`{}`), ErrorCode: plugin.ErrorCodeAuthExpired})
	require.NoError(t, err)
	require.JSONEq(t, `{"payload":{},"errorCode":"auth_expired"}`, string(raw))

	var decoded plugin.CapabilityResult
	require.NoError(t, json.Unmarshal(raw, &decoded))
	require.Equal(t, plugin.ErrorCodeAuthExpired, decoded.ErrorCode)
}

func TestValidErrorCode(t *testing.T) {
	for _, code := range plugin.ErrorCodes {
		require.True(t, plugin.ValidErrorCode(code))
	}
	require.False(t, plugin.ValidErrorCode(""))
	require.False(t, plugin.ValidErrorCode("invalid"))
	require.False(t, plugin.ValidErrorCode(" not_configured"))
}
