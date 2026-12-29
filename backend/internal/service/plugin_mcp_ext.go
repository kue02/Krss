package service

import (
	"context"

	"github.com/kue02/krss/sdk/plugin"
)

// MCP 出站工具扩展点宿主侧（mcp.tool）。
//
// 内置出站工具在 mcp_outbound_tools.go 硬编码；这里把已启用且已授权插件声明的工具合并进
// tools/list，并在 tools/call 按带前缀名路由到插件。工具名在宿主侧统一加 `<pluginId>.<toolId>`
// 前缀，避免不同插件的同名工具互相覆盖；插件不需要自己拼前缀。

// pluginMCPToolKey 合成工具的全局唯一名。
func pluginMCPToolKey(pluginID, toolID string) string {
	return pluginID + "." + toolID
}

// MCPTools 已启用且已获 mcp.tool 授权的插件工具。
func (s *pluginService) MCPTools(ctx context.Context) []plugin.MCPToolEntry {
	out := make([]plugin.MCPToolEntry, 0)
	for _, entry := range s.registry.MCPTools() {
		if !s.registry.Enabled(entry.PluginID) {
			continue
		}
		meta, ok := s.registry.Meta(entry.PluginID)
		if !ok {
			continue
		}
		if !permissionAllowed(s.effectivePermissions(ctx, meta), plugin.PermissionMCPTool) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// lookupMCPToolByKey 按全局唯一名反查工具提供方。
func (s *pluginService) lookupMCPToolByKey(qualified string) (plugin.MCPToolProvider, plugin.MCPToolDescriptor, string, bool) {
	for _, entry := range s.registry.MCPTools() {
		if pluginMCPToolKey(entry.PluginID, entry.Desc.ID) != qualified {
			continue
		}
		provider, desc, ok := s.registry.LookupMCPTool(entry.PluginID, entry.Desc.ID)
		if ok {
			return provider, desc, entry.PluginID, true
		}
	}
	return nil, plugin.MCPToolDescriptor{}, "", false
}

// MCPCall 按带前缀工具名路由调用（门禁 mcp.tool）。
func (s *pluginService) MCPCall(ctx context.Context, qualifiedName string, args map[string]any) (plugin.MCPToolResult, error) {
	provider, desc, pluginID, ok := s.lookupMCPToolByKey(qualifiedName)
	if !ok {
		return plugin.MCPToolResult{}, ErrPluginCapabilityUnknown
	}
	if _, _, err := s.hostPermission(ctx, pluginID, plugin.PermissionMCPTool); err != nil {
		return plugin.MCPToolResult{}, err
	}
	return provider.CallMCPTool(ctx, desc.ID, args)
}
