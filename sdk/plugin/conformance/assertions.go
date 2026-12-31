// Package conformance 的断言 helper：插件作者在自己的 go test 里逐条调用，
// 对动作身份、界面可直调性、Invoke 返回结果做契约断言。
//
// 与 conformance.Run 的区别：
//   - conformance.Run 把整个插件按宿主归一后的结果整体判一遍（身份、权限、贡献、字典、能力、网络、任务）；
//   - 本文件的 Assert* 是单点断言，作者想在测试里调用某个动作、拿到结果后逐条核对 kind / level / refresh 时用。
package conformance

import (
	"strings"

	"github.com/kue02/krss/sdk/plugin"
)

// assertionTB 是 testing.T 的最小子集；helper 不绑定 *testing.T，方便单测注入记录型 TB。
type assertionTB interface {
	Helper()
	Errorf(format string, args ...any)
}

// ActionResultLevels InvokeResult.Level 的合法取值；空串 = 旧动作不发提示级别。
// 前端只映射 success / error / info 三档，其余级别不认。
var ActionResultLevels = map[string]bool{
	"":        true,
	"success": true,
	"error":   true,
	"info":    true,
}

// RefreshTargets 动作结果可失效的宿主缓存语义名。
//
// 注意：并行批次正在把这份名单收敛进 sdk/plugin（RefreshTargets / ValidRefreshTarget 同源常量）；
// 落地后本 map 应改成调用同源函数，避免两处名单漂移。名单目前与前端 REFRESH_QUERY_KEYS 对齐：
// entries / feeds / filters / views / decorations。
var RefreshTargets = map[string]bool{
	"entries":     true,
	"feeds":       true,
	"filters":     true,
	"views":       true,
	"decorations": true,
}

// AssertAction 校验动作身份契约：ID、Label 非空。
func AssertAction(t assertionTB, action plugin.Action) {
	t.Helper()
	if action == nil {
		t.Errorf("动作是 nil")
		return
	}
	if strings.TrimSpace(action.ID()) == "" {
		t.Errorf("动作 %p 没有 ID", action)
	}
	if strings.TrimSpace(action.Label()) == "" {
		t.Errorf("动作 %q 没有 Label", action.ID())
	}
}

// AssertInvoker 断言动作实现了 plugin.Invoker（界面可以直调；没实现的动作只能被规则引擎引用）。
func AssertInvoker(t assertionTB, action plugin.Action) {
	t.Helper()
	if action == nil {
		t.Errorf("动作是 nil")
		return
	}
	if _, ok := action.(plugin.Invoker); !ok {
		t.Errorf("动作 %q 没实现 Invoker（界面直调不了）", action.ID())
	}
}

// AssertActionResult 校验一次 Invoke 返回结果的契约：kind / level / refresh 合法。
//
// 说明：结构化错误码 errorCode 随独立批次落地后，在这里补一条「已知错误码集合」断言；
// 本基线 InvokeResult 还没有 errorCode 字段，不提前造。
func AssertActionResult(t assertionTB, result plugin.InvokeResult) {
	t.Helper()
	if result.Kind != "" && !plugin.IsResultKind(result.Kind) {
		t.Errorf("InvokeResult.Kind %q 不是宿主认识的结果种类", result.Kind)
	}
	if !ActionResultLevels[result.Level] {
		t.Errorf("InvokeResult.Level %q 不合法（只允许 success / error / info）", result.Level)
	}
	for _, name := range result.Refresh {
		if !RefreshTargets[name] {
			t.Errorf("InvokeResult.Refresh 里的 %q 不是已知缓存语义名（entries / feeds / filters / views / decorations）", name)
		}
	}
}
