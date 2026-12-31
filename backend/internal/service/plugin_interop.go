package service

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/kue02/krss/sdk/plugin"
)

// 插件间互调（A 调 B）：宿主侧通道。
//
// 调用链守卫：
//   - 深度上限：一次互调链最多 maxInteropDepth 跳，超限 ErrPluginInteropDepthExceeded；
//   - 成环检测：链路上已经出现过的插件再被调 ⇒ ErrPluginInteropCycle（含 A 调 A 的自调用）；
//   - 超时：每跳派发包一层 interopTimeout 有界预算，ctx 自带 deadline 同样生效；
//   - 错误：目标侧错误原样带回（errors.Is 仍可命中 sentinel），消息里附带 target 便于诊断。

// 用 var 而不是 const：测试可临时下调深度 / 超时阈值跑边界分支（生产默认值见下）。
var (
	// maxInteropDepth 互调链最大跳数（0 = 宿主直接派发插件，不算入链）。
	maxInteropDepth = 5
	// interopTimeout 单跳派发兜底超时；上游 ctx 更早到期以 ctx 为准。
	interopTimeout = 15 * time.Second
)

type interopChainKey struct{}

// interopChain 挂在 ctx 上的调用链状态。
type interopChain struct {
	depth int
	seen  []string
}

func interopChainFromContext(ctx context.Context) interopChain {
	if chain, ok := ctx.Value(interopChainKey{}).(interopChain); ok {
		return chain
	}
	return interopChain{}
}

// InvokePluginCapabilityFrom 跨插件调用入口：caller 调用 target 的能力。
//
// 门禁顺序：
//  1. 调用方存在且启用；
//  2. 调用方声明并被授予 plugin.invoke 权限（内置插件同信任域放行）；
//  3. 链路守卫：深度上限 / 自调用 / 成环；
//  4. 目标侧全部门禁（存在、启用、声明、授权、命名空间）走 InvokeCapability，与通用派发入口同一套。
func (s *pluginService) InvokePluginCapabilityFrom(ctx context.Context, callerID, targetID, key string, payload json.RawMessage) (plugin.CapabilityResult, error) {
	callerMeta, ok := s.registry.Meta(callerID)
	if !ok {
		return plugin.CapabilityResult{}, ErrPluginNotFound
	}
	if !s.registry.Enabled(callerID) {
		return plugin.CapabilityResult{}, ErrPluginDisabled
	}
	// 调用方权限：没声明 / 没授权 plugin.invoke 一律不放行。
	if !callerMeta.Builtin && !s.permissionsSatisfied(ctx, callerMeta, []string{plugin.PermissionPluginInvoke}) {
		return plugin.CapabilityResult{}, fmt.Errorf("%w: 调用方 %s 未获授权 plugin.invoke", ErrPluginInteropForbidden, callerID)
	}

	chain := interopChainFromContext(ctx)
	if chain.depth >= maxInteropDepth {
		return plugin.CapabilityResult{}, ErrPluginInteropDepthExceeded
	}
	if targetID == callerID {
		return plugin.CapabilityResult{}, ErrPluginInteropCycle
	}
	for _, seen := range chain.seen {
		if seen == targetID {
			return plugin.CapabilityResult{}, ErrPluginInteropCycle
		}
	}

	nextChain := interopChain{
		depth: chain.depth + 1,
		seen:  append(append([]string{}, chain.seen...), callerID, targetID),
	}
	stepCtx := context.WithValue(ctx, interopChainKey{}, nextChain)

	dispatchCtx, cancel := context.WithTimeout(stepCtx, interopTimeout)
	defer cancel()

	result, err := s.InvokeCapability(dispatchCtx, targetID, key, payload)
	if err != nil {
		// 保留 errors.Is 链：%w 展开后仍能命中 ErrPluginDisabled / NotGranted / Unknown 等 sentinel。
		return result, fmt.Errorf("%w (target=%s)", err, targetID)
	}
	return result, nil
}
