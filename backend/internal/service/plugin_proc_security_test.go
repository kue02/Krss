package service_test

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/service"
)

// wrapFlagForTest 与宿主 plugin_wrap.go 的包装标记保持一致。
const wrapFlagForTest = "--krss-plugin-wrap"

// buildTempGoBinary 把给定 main.go 源码编成临时二进制（测试用插件 helper）。
func buildTempGoBinary(t *testing.T, src string) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "krss-testbin-*")
	require.NoError(t, err)
	mainPath := filepath.Join(dir, "main.go")
	require.NoError(t, os.WriteFile(mainPath, []byte(src), 0o644))
	built := filepath.Join(dir, "probe")
	cmd := exec.Command("go", "build", "-o", built, mainPath)
	cmd.Dir = "../.." // backend/（测试 cwd = backend/internal/service）
	if out, err := cmd.CombinedOutput(); err != nil {
		require.NoError(t, fmt.Errorf("go build: %v: %s", err, out))
	}
	return built
}

// copyFile 复制 helper 二进制到插件目录（0700 目录内，模拟真实插件落位）。
func copyFile(src, dst string) {
	b, err := os.ReadFile(src)
	if err != nil {
		return
	}
	_ = os.WriteFile(dst, b, 0o755)
}

const rlimitProbeSource = `package main

import (
	"fmt"
	"syscall"
)

func main() {
	var noFile, as, fsize, cpu syscall.Rlimit
	_ = syscall.Getrlimit(syscall.RLIMIT_NOFILE, &noFile)
	_ = syscall.Getrlimit(syscall.RLIMIT_AS, &as)
	_ = syscall.Getrlimit(syscall.RLIMIT_FSIZE, &fsize)
	_ = syscall.Getrlimit(syscall.RLIMIT_CPU, &cpu)
	fmt.Printf("NOFILE=%d\n", noFile.Cur)
	fmt.Printf("AS=%d\n", as.Cur)
	fmt.Printf("FSIZE=%d\n", fsize.Cur)
	fmt.Printf("CPU=%d\n", cpu.Cur)
}
`

// parseProbeKV 解析 probe 输出的 KEY=VALUE 行。
func parseProbeKV(out string) map[string]int64 {
	got := make(map[string]int64)
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		n, err := strconv.ParseInt(v, 10, 64)
		if err == nil {
			got[k] = n
		}
	}
	return got
}

// TestPluginWrapper_EnforcesLimitsOnLegacyPlugin 未链接新 SDK 的旧式插件：
// 宿主包装进程在 exec 前已收紧 rlimit，旧插件进程内读回的上限同样被压住。
func TestPluginWrapper_EnforcesLimitsOnLegacyPlugin(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("re-exec 包装进程仅 Unix")
	}
	server := serverBinary(t)
	probe := buildTempGoBinary(t, rlimitProbeSource)

	cmd := exec.Command(server, wrapFlagForTest, probe)
	cmd.Env = append(os.Environ(),
		"KRSS_PLUGIN_WRAP=1",
		"KRSS_PLUGIN_TARGET="+probe,
	)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "包装进程 exec 失败: %s", out)

	got := parseProbeKV(string(out))
	require.LessOrEqual(t, got["NOFILE"], int64(1024), "打开文件数被宿主压到 SDK 常量以内")
	require.LessOrEqual(t, got["FSIZE"], int64(64<<20), "单文件大小被压住")
	require.LessOrEqual(t, got["CPU"], int64(300), "CPU 时间被压住")
	if runtime.GOOS == "linux" {
		require.LessOrEqual(t, got["AS"], int64(2<<30), "地址空间在 Linux 被压住")
	}
}

const fileProbeSource = `package main

import (
	"fmt"
	"os"
)

func main() {
	b, err := os.ReadFile(os.Args[1])
	if err != nil {
		fmt.Printf("ERR %v\n", err)
		os.Exit(2)
	}
	fmt.Printf("OK %d\n", len(b))
}
`

// TestPluginSandbox_DeniesSensitiveAllowsOwn macOS seatbelt profile：
// 宿主敏感路径读被拒，插件自身目录读放行。
func TestPluginSandbox_DeniesSensitiveAllowsOwn(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("sandbox-exec 仅 Darwin 提供")
	}
	if !service.SandboxExecAvailable() {
		t.Skip("本机无 sandbox-exec")
	}

	pluginsDir := shortTempDir(t)
	pluginDir := filepath.Join(pluginsDir, "sb-ext")
	require.NoError(t, os.MkdirAll(pluginDir, 0o755))
	helper := buildTempGoBinary(t, fileProbeSource)
	helperCopy := filepath.Join(pluginDir, "probe")
	copyFile(helper, helperCopy)

	profile, err := service.WriteSandboxProfileForTest(pluginDir, filepath.Dir(pluginsDir))
	require.NoError(t, err)

	run := func(path string) (string, error) {
		c := exec.Command("/usr/bin/sandbox-exec", "-f", profile, helperCopy, path)
		out, err := c.CombinedOutput()
		return string(out), err
	}

	// 敏感路径：~/.ssh/authorized_keys（存在才验拒绝，避免本机无该文件时差性）。
	if sshKey := filepath.Join(os.Getenv("HOME"), ".ssh", "authorized_keys"); true {
		if _, err := os.Stat(sshKey); err == nil {
			out, err := run(sshKey)
			require.Error(t, err, "读 ~/.ssh 应被拒: %s", out)
			require.Contains(t, out, "operation not permitted")
		}
	}

	// 自身目录必须可读（含 helper 二进制自身）。
	out, err := run(helperCopy)
	require.NoError(t, err, "读自身目录应放行: %s", out)
	require.Contains(t, out, "OK")
}
