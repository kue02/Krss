package service

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
	"krss/backend/internal/repository/testutil"
)

// 白盒测试：深度上限阈值在 service 包内部，黑盒套件触达不到，放这里跑边界分支。

type internalInteropPlugin struct {
	meta plugin.Meta
	keys []string
}

func (p *internalInteropPlugin) Meta() plugin.Meta                          { return p.meta }
func (p *internalInteropPlugin) Actions() []plugin.Action                   { return nil }
func (p *internalInteropPlugin) SettingsSections() []plugin.SettingsSection { return nil }
func (p *internalInteropPlugin) EntryProcessors() []plugin.EntryProcessor   { return nil }
func (p *internalInteropPlugin) FetchClassifiers() []plugin.FetchClassifier { return nil }

func (p *internalInteropPlugin) RegisterCapabilities(_ context.Context, r *plugin.CapabilityRegistrar) error {
	for _, key := range p.keys {
		key := key
		if err := r.Register(key, func(context.Context, plugin.CapabilityRequest) (plugin.CapabilityResult, error) {
			return plugin.CapabilityResult{Payload: json.RawMessage(`{"ok":true}`)}, nil
		}); err != nil {
			return err
		}
	}
	return nil
}

func TestInterop_DepthExceeded_Internal(t *testing.T) {
	reg := plugin.NewRegistry()
	a := &internalInteropPlugin{meta: plugin.Meta{ID: "alpha", Permissions: []string{plugin.PermissionPluginInvoke}}}
	b := &internalInteropPlugin{
		meta: plugin.Meta{ID: "bark", Provides: []string{"bark.notify"}},
		keys: []string{"bark.notify"},
	}
	require.NoError(t, reg.Register(a))
	require.NoError(t, reg.Register(b))

	svc := NewPluginService(reg, nil, nil,
		WithPluginGrantRepo(repository.NewPluginGrantRepository(testutil.NewTestDB(t))),
	).(*pluginService)

	_, err := svc.SetPluginGrants(context.Background(), "alpha", []string{plugin.PermissionPluginInvoke}, nil, nil, "user")
	require.NoError(t, err)
	_, err = svc.SetPluginGrants(context.Background(), "bark", []string{"bark.notify"}, nil, nil, "user")
	require.NoError(t, err)

	old := maxInteropDepth
	defer func() { maxInteropDepth = old }()
	maxInteropDepth = 0

	_, err = svc.InvokePluginCapabilityFrom(context.Background(), "alpha", "bark", "bark.notify", nil)
	require.ErrorIs(t, err, ErrPluginInteropDepthExceeded)
}
