//go:build linux

package sdk

import "syscall"

// rlimitNproc = Linux RLIMIT_NPROC（Go syscall 未导出该常量，取内核值 6）。
const rlimitNproc = 6

// setNprocLimit 限制本进程可派生的进程数（Linux RLIMIT_NPROC）。
func setNprocLimit() {
	_ = syscall.Setrlimit(rlimitNproc, &syscall.Rlimit{Cur: 64, Max: 64})
}

// setAddressSpaceLimit 限制地址空间（Linux RLIMIT_AS，2 GiB）。
func setAddressSpaceLimit() {
	_ = syscall.Setrlimit(syscall.RLIMIT_AS, &syscall.Rlimit{Cur: limitAddressSpace, Max: limitAddressSpace})
}
