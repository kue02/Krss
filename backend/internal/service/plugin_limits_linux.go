//go:build linux

package service

import "syscall"

// 宿主侧地址空间 / 进程数上限（Linux 可设；取值与 SDK 自限默认值对齐）。
const (
	hostLimitAddressSpace uint64 = 2 << 30
	hostLimitNproc        uint64 = 64
)

// rlimitNproc = Linux RLIMIT_NPROC（Go syscall 未导出该常量，取内核值 6）。
const rlimitNproc = 6

// setHostNprocLimit 限制本进程可派生的进程数（Linux RLIMIT_NPROC）。
func setHostNprocLimit() {
	_ = syscall.Setrlimit(rlimitNproc, &syscall.Rlimit{Cur: hostLimitNproc, Max: hostLimitNproc})
}

// setHostAddressSpaceLimit 限制地址空间（Linux RLIMIT_AS，2 GiB）。
func setHostAddressSpaceLimit() {
	_ = syscall.Setrlimit(syscall.RLIMIT_AS, &syscall.Rlimit{Cur: hostLimitAddressSpace, Max: hostLimitAddressSpace})
}
