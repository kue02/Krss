package sdk_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk"
	"github.com/kue02/krss/sdk/plugin"
)

func TestHostInvokePluginCapability_PassesBodyAndToken(t *testing.T) {
	var lastPath, lastToken, lastMethod string
	var lastBody struct {
		Target  string          `json:"target"`
		Key     string          `json:"key"`
		Payload json.RawMessage `json:"payload,omitempty"`
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastPath, lastToken, lastMethod = r.URL.Path, r.Header.Get("X-Krss-Plugin-Token"), r.Method
		body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		_ = json.Unmarshal(body, &lastBody)
		_ = json.NewEncoder(w).Encode(plugin.CapabilityResult{Payload: json.RawMessage(`{"ok":true}`)})
	}))
	defer server.Close()
	t.Setenv("KRSS_PLUGIN_API", server.URL)
	t.Setenv("KRSS_PLUGIN_TOKEN", "host-token-abc")
	t.Setenv("KRSS_PLUGIN_ID", "share-links")

	host := sdk.NewHost()
	out, err := host.InvokePluginCapability(context.Background(), "bark", "bark.notify", json.RawMessage(`{"level":"info"}`))
	require.NoError(t, err)
	require.Equal(t, "/api/plugins/share-links/host/invoke", lastPath)
	require.Equal(t, http.MethodPost, lastMethod)
	require.Equal(t, "host-token-abc", lastToken)
	require.Equal(t, "bark", lastBody.Target)
	require.Equal(t, "bark.notify", lastBody.Key)
	require.JSONEq(t, `{"level":"info"}`, string(lastBody.Payload))
	require.JSONEq(t, `{"ok":true}`, string(out.Payload))
}

func TestHostInvokePluginCapability_PropagatesErrorStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "plugin.invoke 未声明"})
	}))
	defer server.Close()
	t.Setenv("KRSS_PLUGIN_API", server.URL)
	t.Setenv("KRSS_PLUGIN_TOKEN", "host-token-abc")
	t.Setenv("KRSS_PLUGIN_ID", "share-links")

	host := sdk.NewHost()
	_, err := host.InvokePluginCapability(context.Background(), "bark", "bark.notify", nil)
	require.Error(t, err)
	var hostErr *sdk.HostError
	require.ErrorAs(t, err, &hostErr)
	require.Equal(t, http.StatusForbidden, hostErr.Status)
	require.Contains(t, hostErr.Reason, "plugin.invoke")
}
