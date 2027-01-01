package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"krss/backend/pkg/logger"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/kue02/krss/sdk/plugin"
)

// cli-json 运行时宿主侧适配器（transport = "cli-json"）。
//
// 与 http 轨（常驻子进程 + Unix socket）并列的第二条外部轨：不起常驻进程，宿主在每次
// 能力派发时短生命周期拉起一次 manifest 声明的外部命令，请求 JSON 走 stdin，响应 JSON
// 从 stdout 取回，映射到既有契约（首批仅 translate 翻译通道）。
//
// 复用既有授权 / 启用 / 诊断语义：适配器进同一个 plugin.Registry，能力门禁
// （已启用、已授权、能力已登记）走 InvokeCapability 既有路径，不另开口子。

// cliJSONStderrMaxBytes 错误信息里保留的 stderr 上限（避免凭证 / 长日志灌进错误与诊断）。
const cliJSONStderrMaxBytes = 4 << 10

// cliJSONMessageMaxRunes 回传给上游 / 落诊断的错误文本保守长度上限（脱敏 + 截短后）。
const cliJSONMessageMaxRunes = 512

// cliJSONError cli-json 命令失败的结构化错误。
//
// Code 只取 SDK 已知错误码名单（plugin.ValidErrorCode）；命令自报的未知 / 非法 code 不落 Code，
// 避免把任意字符串当成合法的前端引导码。Message 为脱敏后的可读原因。
//
// 边界说明：cli-json 走能力派发 / 翻译通道（DispatchCapability → TranslateResponse），
// 不经过 InvokeResult.errorCode，因此该 Code 目前只供宿主侧 errors.As 识别，
// 不会透传到前端 ActionErrorBanner 的四码引导；前端四码引导对 cli-json 通道不适用。
type cliJSONError struct {
	Code    string
	Message string
}

func (e *cliJSONError) Error() string {
	if e.Code == "" {
		return e.Message
	}
	return fmt.Sprintf("[%s] %s", e.Code, e.Message)
}

// cliJSONErrorFromOutput 从 stdout 报文的 errorCode / error 构造结构化错误；code 非法则置空。
func cliJSONErrorFromOutput(code, message string) *cliJSONError {
	code = strings.TrimSpace(code)
	if !plugin.ValidErrorCode(code) {
		code = ""
	}
	return &cliJSONError{Code: code, Message: sanitizeCliJSONText(message)}
}

// cliJSONSecretPatterns stderr / 错误文本里需要脱敏的常见凭证形态。
// 捕获组保留左半边（键名 / 前缀），右半边取值替换为 <redacted>。
var cliJSONSecretPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)(authorization\s*:\s*bearer\s+)\S+`),
	regexp.MustCompile(`(?i)(authorization\s*:\s*basic\s+)\S+`),
	regexp.MustCompile(`(?i)((?:x-)?api[-_]?key\s*[=:]\s*)\S+`),
	regexp.MustCompile(`(?i)(access[-_]?token\s*[=:]\s*)\S+`),
	regexp.MustCompile(`(?i)(secret\s*[=:]\s*)\S+`),
	regexp.MustCompile(`(?i)(token\s*[=:]\s*)\S+`),
	regexp.MustCompile(`(?i)(password\s*[=:]\s*)\S+`),
	regexp.MustCompile(`(?i)(bearer\s+)\S+`),
}

// sanitizeCliJSONText 对命令回传的错误文本做保守裁剪：只留首个非空行、去除控制字符、
// 脱敏常见凭证形态、截断到 cliJSONMessageMaxRunes。
//
// 边界：这是「尽力减少外泄面」的兜底，不是完整凭证扫描；命令自身把敏感信息拼进普通
// 错误短语（如 `登录用户 alice 的口令已失效`）不在覆盖范围内。出网 / 凭证约束仍须在
// 权限声明与文档中明确告知。
func sanitizeCliJSONText(in string) string {
	if in == "" {
		return ""
	}
	// 只取首个非空行：堆栈 / 环境 dump / 多行日志常夹带敏感信息，首行通常是可读原因。
	line := strings.TrimSpace(in)
	if i := strings.IndexAny(line, "\r\n"); i >= 0 {
		line = strings.TrimSpace(line[:i])
	}
	var b strings.Builder
	for _, r := range line {
		switch {
		case r == '\t' || r == 127:
			continue
		case r >= 32:
			b.WriteRune(r)
		}
	}
	out := b.String()
	for _, re := range cliJSONSecretPatterns {
		out = re.ReplaceAllString(out, "${1}<redacted>")
	}
	runes := []rune(out)
	if len(runes) > cliJSONMessageMaxRunes {
		runes = runes[:cliJSONMessageMaxRunes]
	}
	return strings.TrimSpace(string(runes))
}

// cliJSONAdapter 一个 cli-json 插件的宿主侧适配器。
type cliJSONAdapter struct {
	meta      plugin.Meta
	spec      plugin.CliJSONSpec
	pluginDir string
	dataDir   string

	lastMu  sync.Mutex
	lastOK  bool
	lastErr string
	lastAt  time.Time
}

// newCliJSONAdapter 构造适配器；meta.Permissions / Network 等已由宿主从 manifest 归一。
func newCliJSONAdapter(meta plugin.Meta, spec plugin.CliJSONSpec, pluginDir, dataDir string) *cliJSONAdapter {
	if spec.Provider == nil {
		spec.Provider = &plugin.CliJSONProviderSpec{ID: "default", Label: "default"}
	}
	if spec.TimeoutMs == 0 {
		spec.TimeoutMs = plugin.CliJSONDefaultTimeoutMs
	}
	if spec.MaxOutputBytes == 0 {
		spec.MaxOutputBytes = plugin.CliJSONDefaultMaxOutput
	}
	return &cliJSONAdapter{
		meta:      meta,
		spec:      spec,
		pluginDir: pluginDir,
		dataDir:   dataDir,
	}
}

func (a *cliJSONAdapter) Meta() plugin.Meta { return a.meta }

func (a *cliJSONAdapter) Actions() []plugin.Action                   { return nil }
func (a *cliJSONAdapter) SettingsSections() []plugin.SettingsSection { return nil }
func (a *cliJSONAdapter) EntryProcessors() []plugin.EntryProcessor   { return nil }
func (a *cliJSONAdapter) FetchClassifiers() []plugin.FetchClassifier { return nil }

// Providers 实现 ProviderProvider：按 cli 段声明暴露契约对应的 Provider。
func (a *cliJSONAdapter) Providers() []plugin.ProviderDescriptor {
	switch a.spec.Contract {
	case plugin.CliJSONContractTranslate:
		p := a.spec.Provider
		return []plugin.ProviderDescriptor{{
			Kind:  plugin.ProviderKindTranslate,
			ID:    p.ID,
			Label: p.Label,
			Caps:  []string{plugin.PermissionTranslateText},
		}}
	}
	return nil
}

// CapabilityKeys 实现 CapabilityDispatcher：契约 → 派发能力词。
func (a *cliJSONAdapter) CapabilityKeys() []string {
	switch a.spec.Contract {
	case plugin.CliJSONContractTranslate:
		return []string{plugin.PermissionTranslateText}
	}
	return nil
}

// DispatchCapability 派发一次能力调用：拉起命令、喂请求 JSON、取回响应并映射到契约结构。
func (a *cliJSONAdapter) DispatchCapability(ctx context.Context, req plugin.CapabilityRequest) (plugin.CapabilityResult, error) {
	switch a.spec.Contract {
	case plugin.CliJSONContractTranslate:
		out, err := a.invokeTranslate(ctx, req.Payload)
		if err != nil {
			a.record(false, err)
			cliJSONLogError(a.meta.ID, err)
			return plugin.CapabilityResult{}, err
		}
		a.record(true, nil)
		raw, err := json.Marshal(out)
		if err != nil {
			return plugin.CapabilityResult{}, err
		}
		return plugin.CapabilityResult{Payload: raw}, nil
	}
	return plugin.CapabilityResult{}, fmt.Errorf("cli-json: 不支持的契约 %q", a.spec.Contract)
}

// cliJSONTranslateOutput 命令 stdout 报文（TranslateResponse + 可选 errorCode）。
type cliJSONTranslateOutput struct {
	Texts     []string `json:"texts"`
	Error     string   `json:"error,omitempty"`
	ErrorCode string   `json:"errorCode,omitempty"`
}

func (a *cliJSONAdapter) invokeTranslate(ctx context.Context, payload json.RawMessage) (plugin.TranslateResponse, error) {
	var treq plugin.TranslateRequest
	if len(payload) > 0 {
		if err := json.Unmarshal(payload, &treq); err != nil {
			return plugin.TranslateResponse{}, fmt.Errorf("解析翻译请求失败: %w", err)
		}
	}

	settings := a.loadSettings()
	envelope := plugin.CliJSONEnvelope{Request: payload, Settings: settings}
	envelopeRaw, err := json.Marshal(envelope)
	if err != nil {
		return plugin.TranslateResponse{}, fmt.Errorf("打包请求报文失败: %w", err)
	}

	textsJSON, _ := json.Marshal(treq.Texts)
	var firstText string
	if len(treq.Texts) > 0 {
		firstText = treq.Texts[0]
	}
	values := plugin.CliJSONPlaceholderValues{
		"targetLang": treq.TargetLang,
		"sourceLang": treq.SourceLang,
		"providerId": a.spec.Provider.ID,
		"text":       firstText,
		"texts":      string(textsJSON),
		"request":    string(payload),
	}
	args := plugin.ResolveCliJSONArgs(a.spec.Args, values)

	stdout, _, execErr := a.runCommand(ctx, envelopeRaw, args)
	if execErr != nil {
		return plugin.TranslateResponse{}, execErr
	}

	var out cliJSONTranslateOutput
	if err := json.Unmarshal(stdout, &out); err != nil {
		return plugin.TranslateResponse{}, fmt.Errorf("解析命令输出 JSON 失败: %w", err)
	}
	if strings.TrimSpace(out.Error) != "" {
		return plugin.TranslateResponse{}, cliJSONErrorFromOutput(out.ErrorCode, out.Error)
	}
	if len(out.Texts) != len(treq.Texts) {
		return plugin.TranslateResponse{}, fmt.Errorf("命令返回 %d 条译文，期望 %d 条", len(out.Texts), len(treq.Texts))
	}
	return plugin.TranslateResponse{Texts: out.Texts}, nil
}

// runCommand 短生命周期拉起命令并收集 stdout / stderr；超时 / 退出码 / 输出超限都在这里归一。
func (a *cliJSONAdapter) runCommand(ctx context.Context, stdin []byte, args []string) (stdout, stderr []byte, err error) {
	bin, err := resolveCliJSONCommand(a.pluginDir, a.spec.Command)
	if err != nil {
		return nil, nil, err
	}

	timeout := time.Duration(a.spec.TimeoutMs) * time.Millisecond
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(callCtx, bin, args...)
	cmd.Dir = a.pluginDir
	cmd.Env = cliJSONChildEnv(a.pluginDir, a.dataDir)
	applyChildProcAttr(cmd)
	// 超时 / 取消时按整棵进程组收（与 http 轨停用强杀同一口径），避免派生孙进程残留。
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			killPluginGroup(cmd.Process.Pid)
		}
		return nil
	}

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, fmt.Errorf("创建 stdout 管道失败: %w", err)
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		return nil, nil, fmt.Errorf("创建 stderr 管道失败: %w", err)
	}

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, fmt.Errorf("创建 stdin 管道失败: %w", err)
	}
	if _, err := stdinPipe.Write(stdin); err != nil {
		_ = stdinPipe.Close()
		return nil, nil, fmt.Errorf("写入命令 stdin 失败: %w", err)
	}
	_ = stdinPipe.Close()

	if err := cmd.Start(); err != nil {
		return nil, nil, fmt.Errorf("启动命令失败: %w", err)
	}

	// stdout / stderr 并发读，避免一端写满管道后阻塞另一端。
	var stdoutBuf, stderrBuf []byte
	var pipes sync.WaitGroup
	pipes.Add(2)
	go func() { defer pipes.Done(); stdoutBuf = readLimited(stdoutPipe, int64(a.spec.MaxOutputBytes)) }()
	go func() { defer pipes.Done(); stderrBuf = readLimited(stderrPipe, cliJSONStderrMaxBytes) }()
	pipes.Wait()

	waitErr := cmd.Wait()
	stdout, stderr = stdoutBuf, stderrBuf
	if callCtx.Err() == context.DeadlineExceeded {
		return nil, stderr, fmt.Errorf("cli 调用超时（%s）", timeout)
	}
	if waitErr != nil {
		// stderr 保守裁剪 + 脱敏后再拼进错误消息；诊断 LastError 同源取错误消息，一并受约束。
		return nil, stderr, fmt.Errorf("cli 退出码 %d: %s", exitCodeOf(waitErr), sanitizeCliJSONText(string(stderrHead(stderr))))
	}
	if int64(len(stdout)) > int64(a.spec.MaxOutputBytes) {
		return nil, stderr, fmt.Errorf("cli 输出超过上限 %d 字节", a.spec.MaxOutputBytes)
	}
	return stdout, stderr, nil
}

// readLimited 从管道最多读 limit+1 字节；超出时保留截断后内容，由调用方按超限判错。
func readLimited(r io.Reader, limit int64) []byte {
	buf, _ := io.ReadAll(io.LimitReader(r, limit+1))
	return buf
}

// stderrHead 取错误信息用的 stderr 片段（已在 cliJSONStderrMaxBytes 内截断）。
func stderrHead(in []byte) []byte {
	if len(in) <= cliJSONStderrMaxBytes {
		return in
	}
	return in[:cliJSONStderrMaxBytes]
}

// loadSettings 读插件目录 settings.json（裸键）；缺失 / 坏 JSON 按空设置处理。
// 设置值只随 stdin 交给命令自身，不进日志 / 诊断。
func (a *cliJSONAdapter) loadSettings() map[string]string {
	raw, err := os.ReadFile(filepath.Join(a.pluginDir, "settings.json"))
	if err != nil {
		return nil
	}
	var values map[string]string
	if err := json.Unmarshal(raw, &values); err != nil {
		return nil
	}
	return values
}

// record 记最近一次调用结果（诊断用；不记设置值 / 凭证）。
func (a *cliJSONAdapter) record(ok bool, callErr error) {
	a.lastMu.Lock()
	defer a.lastMu.Unlock()
	a.lastOK = ok
	a.lastAt = time.Now()
	if callErr != nil {
		a.lastErr = callErr.Error()
	} else {
		a.lastErr = ""
	}
}

// lastState 取最近一次调用快照（诊断用）。
func (a *cliJSONAdapter) lastState() cliJSONRuntimeState {
	a.lastMu.Lock()
	defer a.lastMu.Unlock()
	return cliJSONRuntimeState{
		Contract:  a.spec.Contract,
		Command:   a.spec.Command,
		LastOK:    a.lastOK,
		LastError: a.lastErr,
		LastAt:    a.lastAt,
	}
}

// cliJSONRuntimeState 诊断快照：cli-json 适配器最近一次调用状态。
type cliJSONRuntimeState struct {
	Contract  string    `json:"contract"`
	Command   string    `json:"command"`
	LastOK    bool      `json:"lastOk"`
	LastError string    `json:"lastError,omitempty"`
	LastAt    time.Time `json:"lastInvokedAt,omitempty"`
}

// resolveCliJSONCommand 把 manifest 命令解析为插件目录内的可执行文件绝对路径。
//
// 安全：① 字符串层拒绝绝对路径 / `..` 穿越；② 文件系统层拒绝符号链接；③ 必须是普通
// 文件且带 owner 可执行位；④ 解析后的真实路径必须仍在插件目录内。
func resolveCliJSONCommand(pluginDir, rel string) (string, error) {
	clean, err := plugin.SafePluginRelPath(rel)
	if err != nil {
		return "", err
	}
	abs := filepath.Join(pluginDir, clean)
	// 先 lstat：符号链接直接拒（不追链）。
	info, err := os.Lstat(abs)
	if err != nil {
		return "", fmt.Errorf("命令文件不存在: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("命令拒绝符号链接: %q", rel)
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("解析命令路径失败: %w", err)
	}
	realDir, dirErr := filepath.EvalSymlinks(pluginDir)
	if dirErr != nil {
		return "", fmt.Errorf("解析插件目录失败: %w", dirErr)
	}
	if real != realDir && !strings.HasPrefix(real, realDir+string(filepath.Separator)) {
		return "", fmt.Errorf("命令路径越出插件目录: %q", rel)
	}
	realInfo, err := os.Stat(real)
	if err != nil {
		return "", fmt.Errorf("命令文件不可读: %w", err)
	}
	if !realInfo.Mode().IsRegular() {
		return "", fmt.Errorf("命令必须是普通文件: %q", rel)
	}
	if realInfo.Mode().Perm()&0o111 == 0 {
		return "", fmt.Errorf("命令缺少可执行权限: %q", rel)
	}
	return real, nil
}

// cliJSONChildEnv cli-json 子进程的最小环境变量白名单（不透传宿主敏感 env / token）。
// HOME / TMPDIR / XDG_* 指到插件目录内；持久数据目录经 DataDirEnv 注入（与 http 轨同名）。
func cliJSONChildEnv(pluginDir, dataDir string) []string {
	homeDir := filepath.Join(pluginDir, ".home")
	tmpDir := filepath.Join(pluginDir, "tmp")
	_ = os.MkdirAll(filepath.Join(homeDir, ".config"), 0o700)
	_ = os.MkdirAll(filepath.Join(homeDir, ".local", "share"), 0o700)
	_ = os.MkdirAll(filepath.Join(tmpDir, "xdg-cache"), 0o700)

	allow := []string{
		"PATH", "LANG", "LC_ALL", "TZ",
		"SSL_CERT_FILE", "SSL_CERT_DIR",
		"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
		"http_proxy", "https_proxy", "no_proxy", "all_proxy",
	}
	env := make([]string, 0, len(allow)+8)
	for _, key := range allow {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	env = append(env,
		"HOME="+homeDir,
		"TMPDIR="+tmpDir,
		"TMP="+tmpDir,
		"TEMP="+tmpDir,
		"XDG_CONFIG_HOME="+filepath.Join(homeDir, ".config"),
		"XDG_DATA_HOME="+filepath.Join(homeDir, ".local", "share"),
		"XDG_CACHE_HOME="+filepath.Join(tmpDir, "xdg-cache"),
	)
	if dataDir != "" {
		env = append(env, plugin.DataDirEnv+"="+dataDir)
	}
	return env
}

// exitCodeOf 从 exec 错误取退出码；取不到返回 -1。
func exitCodeOf(err error) int {
	if exitErr, ok := err.(*exec.ExitError); ok {
		return exitErr.ExitCode()
	}
	return -1
}

// cliJSONLogError 记录一次 cli-json 调用失败（宿主日志；不记录设置值 / 凭证）。
func cliJSONLogError(pluginID string, err error) {
	logger.Warn("cli-json plugin invoke failed",
		"module", "service", "action", "cli-json", "resource", "plugin", "result", "failed",
		"plugin_id", pluginID, "error", err)
}
