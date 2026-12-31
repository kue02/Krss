package service

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/kue02/krss/sdk/plugin"
)

func cliJSONTestAdapter(t *testing.T, dir string, spec plugin.CliJSONSpec) *cliJSONAdapter {
	t.Helper()
	if spec.Provider == nil {
		spec.Provider = &plugin.CliJSONProviderSpec{ID: "default", Label: "本地 CLI"}
	}
	meta := plugin.Meta{
		ID:          "cli-demo",
		Name:        "CLI 演示",
		Transport:   plugin.TransportCLIJSON,
		Permissions: []string{plugin.PermissionTranslateText},
		CLI:         &spec,
	}
	return newCliJSONAdapter(meta, spec, dir, "")
}

func writeCLIFile(t *testing.T, dir, name, body string) {
	t.Helper()
	require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body), 0o755))
}

func TestCliJSONAdapter_Success(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "translate.sh", `cat >/dev/null
printf '{"texts":["你好","世界"]}\n'`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./translate.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{
		Texts:      []string{"hello", "world"},
		TargetLang: "zh-CN",
	})
	res, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.NoError(t, err)
	var out plugin.TranslateResponse
	require.NoError(t, json.Unmarshal(res.Payload, &out))
	require.Equal(t, []string{"你好", "世界"}, out.Texts)
}

func TestCliJSONAdapter_BatchRoundTrip(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "translate.sh", `cat >/dev/null
printf '{"texts":["一","二"]}\n'`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./translate.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"a", "b"}, TargetLang: "zh"})
	res, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.NoError(t, err)
	var out plugin.TranslateResponse
	require.NoError(t, json.Unmarshal(res.Payload, &out))
	require.Len(t, out.Texts, 2)
}

func TestCliJSONAdapter_Timeout(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "slow.sh", `sleep 3`)
	spec := plugin.CliJSONSpec{
		Contract:  plugin.CliJSONContractTranslate,
		Command:   "./slow.sh",
		TimeoutMs: 200,
	}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	start := time.Now()
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)
	require.Contains(t, err.Error(), "超时")
	require.Less(t, time.Since(start), 2*time.Second)
}

func TestCliJSONAdapter_NonZeroExit(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "fail.sh", `echo "boom detail" >&2
exit 1`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./fail.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)
	require.Contains(t, err.Error(), "退出码 1")
	require.Contains(t, err.Error(), "boom detail")
}

func TestCliJSONAdapter_InvalidJSON(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "bad.sh", `echo "not-json"`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./bad.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)
	require.Contains(t, err.Error(), "JSON")
}

func TestCliJSONAdapter_OversizedOutput(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "big.sh", `body=$(i=0; while [ $i -lt 500 ]; do printf x; i=$((i+1)); done)
printf '{"texts":["%s"]}\n' "$body"`)
	spec := plugin.CliJSONSpec{
		Contract:       plugin.CliJSONContractTranslate,
		Command:        "./big.sh",
		MaxOutputBytes: 100,
	}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)
	require.Contains(t, err.Error(), "上限")
}

func TestCliJSONAdapter_ArgBoundary(t *testing.T) {
	dir := t.TempDir()
	dataDir := t.TempDir()
	// 每个 argv 元素逐行落到 dataDir/argv.txt；含空格 / 引号 / 分号的取值必须仍是单个元素。
	writeCLIFile(t, dir, "echo.sh", `printf '%s\n' "$@" > "$KRSS_PLUGIN_DATA_DIR/argv.txt"
printf '{"texts":["ok"]}'`)
	spec := plugin.CliJSONSpec{
		Contract: plugin.CliJSONContractTranslate,
		Command:  "./echo.sh",
		Args:     []string{"--text", "{{text}}", "--target", "{{targetLang}}"},
	}
	meta := plugin.Meta{
		ID:          "cli-demo",
		Name:        "CLI 演示",
		Transport:   plugin.TransportCLIJSON,
		Permissions: []string{plugin.PermissionTranslateText},
		CLI:         &spec,
	}
	a := newCliJSONAdapter(meta, spec, dir, dataDir)

	payload, _ := json.Marshal(plugin.TranslateRequest{
		Texts:      []string{`hello; world "quoted"`},
		TargetLang: "zh-CN",
	})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.NoError(t, err)

	raw, err := os.ReadFile(filepath.Join(dataDir, "argv.txt"))
	require.NoError(t, err)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	require.Equal(t, []string{"--text", `hello; world "quoted"`, "--target", "zh-CN"}, lines)
}

func TestCliJSONAdapter_WrongTextCount(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "translate.sh", `printf '{"texts":["仅一条"]}\n'`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./translate.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"a", "b"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)
	require.Contains(t, err.Error(), "条译文")
}

func TestResolveCliJSONCommand_Escape(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "ok.sh")
	require.NoError(t, os.WriteFile(good, []byte("#!/bin/sh\n"), 0o755))

	ok, err := resolveCliJSONCommand(dir, "./ok.sh")
	require.NoError(t, err)
	require.Equal(t, filepath.Base(good), filepath.Base(ok))

	for _, bad := range []string{"../evil.sh", "/bin/echo", "sub/../../evil.sh", "~/x.sh"} {
		_, err := resolveCliJSONCommand(dir, bad)
		require.Error(t, err, "路径 %q 应被拒绝", bad)
	}
	// 符号链接拒绝
	link := filepath.Join(dir, "link.sh")
	require.NoError(t, os.Symlink(good, link))
	_, err = resolveCliJSONCommand(dir, "./link.sh")
	require.Error(t, err)

	// 不存在的文件拒绝
	_, err = resolveCliJSONCommand(dir, "./missing.sh")
	require.Error(t, err)
}

func TestResolveCliJSONCommand_NonExecutable(t *testing.T) {
	dir := t.TempDir()
	plain := filepath.Join(dir, "plain.sh")
	require.NoError(t, os.WriteFile(plain, []byte("#!/bin/sh\n"), 0o644))
	_, err := resolveCliJSONCommand(dir, "./plain.sh")
	require.Error(t, err)
	require.Contains(t, err.Error(), "可执行权限")
}
