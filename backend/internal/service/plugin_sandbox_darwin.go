//go:build darwin

package service

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// defaultMemoryWatchdog Darwin 默认值：RSS 软上限 2 GiB，5s 采样一次。
// 阈值可经 WithPluginMemoryWatchdog 调整；rlimit 在 Darwin 收不住内存（见 plugin_limits_darwin.go）。
func defaultMemoryWatchdog() (int64, time.Duration) {
	return 2 << 30, 5 * time.Second
}

// sandboxExecPath macOS legacy seatbelt 沙箱执行器（/usr/bin/sandbox-exec）。
const sandboxExecPath = "/usr/bin/sandbox-exec"

// sandboxProfileFile 插件目录内的 profile 文件名。
const sandboxProfileFile = "plugin.sb"

// sandboxExecAvailable 本机 sandbox-exec 是否存在且可执行。不可用时宿主退回环境隔离
// （独立 HOME/TMPDIR/XDG）+ 无 OS 级文件沙箱，边界见 docs/plugins/security.md。
func sandboxExecAvailable() bool {
	info, err := os.Stat(sandboxExecPath)
	if err != nil {
		return false
	}
	return !info.IsDir() && info.Mode().Perm()&0o111 != 0
}

// writeSandboxProfile 生成某插件的 seatbelt profile 并落盘到插件目录（0600），返回 profile 路径。
//
// 规则口径：allow default 打底（保证 Go/Node 运行库、动态链接器、证书读取不被误伤），
// 再拒绝宿主数据目录与用户敏感目录，最后重新放行插件自身目录。路径必须用 EvalSymlinks
// 解析后的真实路径（/tmp 在 macOS 上指向 /private/tmp，不解析会导致 deny 不命中）。
func (h *PluginHost) writeSandboxProfile(pluginDir string) (string, error) {
	dataDir := h.dataDir
	if dataDir == "" {
		dataDir = filepath.Dir(h.dir)
	}
	realPluginDir := evalRealPath(pluginDir)
	realDataDir := evalRealPath(dataDir)

	var homeDeny []string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		for _, rel := range []string{".ssh", ".aws", ".config", ".gnupg", ".netrc",
			".bash_history", ".zsh_history", ".cache", ".local"} {
			homeDeny = append(homeDeny, fmt.Sprintf("(deny file-read* file-write* (subpath %q))",
				evalRealPath(filepath.Join(home, rel))))
		}
	}

	var b strings.Builder
	b.WriteString("(version 1)\n(allow default)\n")
	// 宿主数据目录（数据库 / 配置 / 其它插件目录）：拒绝内容读写；放行元数据（stat / 遍历），
	// 否则 getcwd 解析父目录链会 EPERM，shell 脚本 / 部分程序起不来。
	if realDataDir != "" {
		b.WriteString(fmt.Sprintf("(deny file-read* file-write* (subpath %q))\n", realDataDir))
		b.WriteString(fmt.Sprintf("(allow file-read-metadata (subpath %q))\n", realDataDir))
	}
	for _, d := range homeDeny {
		b.WriteString(d + "\n")
	}
	b.WriteString("; 重新放行插件自身目录（含 .home / tmp / socket / settings.json）\n")
	b.WriteString(fmt.Sprintf("(allow file-read* file-write* (subpath %q))\n", realPluginDir))

	profilePath := filepath.Join(pluginDir, sandboxProfileFile)
	if err := os.WriteFile(profilePath, []byte(b.String()), 0o600); err != nil {
		return "", err
	}
	return profilePath, nil
}

// evalRealPath 解析符号链接后的真实绝对路径；解析失败时退回原路径。
func evalRealPath(p string) string {
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		return resolved
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return p
	}
	return abs
}
