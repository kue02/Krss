package service

import (
	"context"
	"encoding/json"
	"errors"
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

// TestCliJSONAdapter_StdoutErrorCode stdout 报文的已知错误码应映射成结构化错误，
// 可被 errors.As 取出，错误消息保留 [code] 前缀。
func TestCliJSONAdapter_StdoutErrorCode(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "fail.sh", `cat >/dev/null
printf '{"errorCode":"auth_expired","error":"登录态已过期"}\n'`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./fail.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)

	var cliErr *cliJSONError
	require.True(t, errors.As(err, &cliErr), "应可解析为 cliJSONError")
	require.Equal(t, plugin.ErrorCodeAuthExpired, cliErr.Code)
	require.Equal(t, "[auth_expired] 登录态已过期", err.Error())

	// 诊断快照同源记录错误消息（已脱敏），不落设置值 / 凭证。
	state := a.lastState()
	require.False(t, state.LastOK)
	require.Equal(t, "[auth_expired] 登录态已过期", state.LastError)
}

// TestCliJSONAdapter_StdoutErrorCodeRejected 命令自报的未知 / 非法 code 不落 Code，
// 不把任意字符串当成合法前端引导码。
func TestCliJSONAdapter_StdoutErrorCodeRejected(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "fail.sh", `cat >/dev/null
printf '{"errorCode":"evil-code","error":"上游返回未知错误"}\n'`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./fail.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)

	var cliErr *cliJSONError
	require.True(t, errors.As(err, &cliErr))
	require.Empty(t, cliErr.Code)
	require.Equal(t, "上游返回未知错误", err.Error())
}

// TestCliJSONAdapter_StderrRedacted 退出码 stderr 中的 Bearer / api_key 凭证形态
// 必须脱敏后再进错误消息与诊断快照，不能原样外泄。
func TestCliJSONAdapter_StderrRedacted(t *testing.T) {
	dir := t.TempDir()
	writeCLIFile(t, dir, "fail.sh", `echo "Authorization: Bearer sec-abc-123456" >&2
echo "api_key=secret-value-999" >&2
exit 1`)
	spec := plugin.CliJSONSpec{Contract: plugin.CliJSONContractTranslate, Command: "./fail.sh"}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{Texts: []string{"x"}, TargetLang: "zh"})
	_, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.Error(t, err)

	msg := err.Error()
	require.Contains(t, msg, "退出码 1")
	require.NotContains(t, msg, "sec-abc-123456")
	require.NotContains(t, msg, "secret-value-999")
	require.Contains(t, msg, "<redacted>")

	state := a.lastState()
	require.NotContains(t, state.LastError, "sec-abc-123456")
	require.NotContains(t, state.LastError, "secret-value-999")
	require.Contains(t, state.LastError, "<redacted>")
}

// TestCliJSONExampleScript_BatchCount 直接跑 examples/ 下的真实示例脚本：
// 返回译文条数必须与输入 texts 条数一致（P3-7：原示例恒返 1 条）。
func TestCliJSONExampleScript_BatchCount(t *testing.T) {
	repoRoot, err := filepath.Abs(filepath.Join("..", "..", ".."))
	require.NoError(t, err)
	src := filepath.Join(repoRoot, "examples", "cli-translate-demo", "translate.sh")
	raw, err := os.ReadFile(src)
	require.NoError(t, err, "示例脚本应存在: %s", src)

	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "translate.sh"), raw, 0o755))

	spec := plugin.CliJSONSpec{
		Contract: plugin.CliJSONContractTranslate,
		Command:  "./translate.sh",
		Args:     []string{"--target", "{{targetLang}}", "--texts", "{{texts}}"},
	}
	a := cliJSONTestAdapter(t, dir, spec)

	payload, _ := json.Marshal(plugin.TranslateRequest{
		Texts:      []string{"第一条", "第二条", "第三条"},
		TargetLang: "zh",
	})
	res, err := a.DispatchCapability(context.Background(), plugin.CapabilityRequest{Payload: payload})
	require.NoError(t, err)
	var out plugin.TranslateResponse
	require.NoError(t, json.Unmarshal(res.Payload, &out))
	require.Len(t, out.Texts, 3)
}
