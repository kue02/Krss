//go:build windows

// 插件进程的平台相关隔离实现（Windows）。
//
// Windows 没有 POSIX 进程组 / 信号语义：宿主只能 TerminateProcess 主进程，派生孙进程
// 不会随主进程一并回收。进程树级回收要接 Job Object（AssignProcessToJobObject），
// 本轮未落地，残留边界与缓解措施见 docs/plugins/security.md。

package service

import (
	"os/exec"
	"syscall"
)

// 跨平台信号编号（Windows 路径不解读信号值，只决定是否终止进程）。
const (
	pluginSigTerm = 15
	pluginSigKill = 9
)

// applyChildProcAttr Windows 下无可设的进程组属性，留空。
func applyChildProcAttr(cmd *exec.Cmd) {}

// signalPlugin 终止插件主进程；Windows 无法向进程组发 POSIX 信号。
func signalPlugin(p *externalPluginProcess, sig int) {
	if p == nil || p.cmd == nil || p.cmd.Process == nil {
		return
	}
	_ = p.cmd.Process.Kill()
}

// killPlugin 强杀插件主进程。
func killPlugin(p *externalPluginProcess) { signalPlugin(p, pluginSigKill) }

// processAlive 用 OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) 探测进程是否存在。
func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := syscall.OpenProcess(0x1000, false, uint32(pid))
	if err != nil {
		return false
	}
	syscall.CloseHandle(h)
	return true
}
