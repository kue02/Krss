// Package runner 实现 `krss-plugin test`：在插件目录包装 `go test ./...`，
// 缺 go.mod / 缺 Go 工具链时给出作者引导。
package runner

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

// Test 在 dir 下执行 `go test ./...`，标准输出 / 错误透传；返回进程退出码。
// 返回的 error 只表示环境问题（找不到 go 工具链等）；测试本身失败走退出码。
func Test(dir string) (int, error) {
	if _, err := os.Stat(filepath.Join(dir, "go.mod")); err != nil {
		fmt.Fprintln(os.Stderr, "未找到 go.mod：先在插件目录执行 `go mod init <module>`，再 `go get github.com/kue02/krss/sdk` 引入 SDK。")
		return 1, nil
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		return 1, errors.New("找不到 go 工具链：请先安装 Go 并加入 PATH")
	}
	cmd := exec.Command(goBin, "test", "./...")
	cmd.Dir = dir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = os.Environ()

	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), nil
		}
		return 1, err
	}
	return 0, nil
}
