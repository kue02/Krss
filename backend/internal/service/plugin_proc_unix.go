//go:build !windows

// 插件进程的平台相关隔离实现（macOS / Linux 等 Unix）。
//
// 进程边界：每个插件进独立进程组（Setpgid, pgid = 子进程 pid）。停用 / 强杀时
// 按整组发信号，插件自己 fork 出来的孙进程一并被收走，避免主进程被信号打掉后
// 派生进程残留逃逸。Windows 路径见 plugin_proc_windows.go。

package service

import (
	"os/exec"
	"syscall"
)

// 跨平台信号编号（Unix 语义；Windows 路径只用于决定是否 TerminateProcess）。
const (
	pluginSigTerm = int(syscall.SIGTERM)
	pluginSigKill = int(syscall.SIGKILL)
)

// applyChildProcAttr 把插件子进程放进独立进程组：Pgid=0 ⇒ 新进程组 ID = 子进程 pid。
func applyChildProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// signalPlugin 向插件整棵进程组发信号。pgid 已记录时按负组 ID 定位整组，
// 否则退回主进程（兼容老进程记录 / 平台退化路径）。
func signalPlugin(p *externalPluginProcess, sig int) {
	if p == nil {
		return
	}
	if p.pgid > 0 {
		_ = syscall.Kill(-p.pgid, syscall.Signal(sig))
		return
	}
	if p.pid > 0 {
		_ = syscall.Kill(p.pid, syscall.Signal(sig))
	}
}

// killPlugin 强杀插件整棵进程组（SIGKILL，不可捕获）。
func killPlugin(p *externalPluginProcess) {
	if p == nil {
		return
	}
	if p.pgid > 0 {
		_ = syscall.Kill(-p.pgid, syscall.SIGKILL)
		return
	}
	if p.pid > 0 {
		_ = syscall.Kill(p.pid, syscall.SIGKILL)
	}
}

// processAlive 进程是否还存在（ESRCH = 没有这个进程，视为已退出）。
// 只探测、不发信号。
func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err != syscall.ESRCH
}
