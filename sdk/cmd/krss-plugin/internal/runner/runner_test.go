package runner

import "testing"

func TestMissingGoMod(t *testing.T) {
	// 空目录没有 go.mod：应给作者引导并返回非零退出码，而不是直接跑 go test。
	code, err := Test(t.TempDir())
	if err != nil {
		t.Fatalf("缺 go.mod 不应返回环境错误：%v", err)
	}
	if code != 1 {
		t.Fatalf("期望退出码 1，得到 %d", code)
	}
}
