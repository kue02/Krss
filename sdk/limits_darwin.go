//go:build darwin

package sdk

// setNprocLimit Darwin 无 RLIMIT_NPROC 常量，进程数限制在该平台不设（残留边界见 security.md）。
func setNprocLimit() {}

// setAddressSpaceLimit Darwin 上 Setrlimit(RLIMIT_AS) 返回 EINVAL（地址空间限制不可设），
// 内存上限在该平台不通过 rlimit 收紧（残留边界见 security.md）。
func setAddressSpaceLimit() {}
