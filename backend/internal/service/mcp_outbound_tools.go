package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/model"
	"krss/backend/internal/service/mcp"
	"krss/backend/pkg/logger"
)

// ---------------------------------------------------------------------------
// issue #20：MCP 写工具（add_feed / refresh_feed / mark_all_read /
// summarize_entry / translate_entry / list_rules / create_rule）。
//
// 全部挂 mcp.outbound_write_enabled 开关下；写操作入口先过 writeGuard。
// 依赖为 nil 时返回明确错误，不 panic；批量类先预览后执行。
// ---------------------------------------------------------------------------

// mcpWriteContentTypes 与 handler.isValidContentType 同一白名单。
var mcpWriteContentTypes = map[string]bool{
	"article":      true,
	"picture":      true,
	"video":        true,
	"notification": true,
	"social":       true,
	"podcast":      true,
}

func (s *mcpOutboundService) writeGuard(ctx context.Context) error {
	if !s.getBool(ctx, keyMCPOutboundWriteEnabled, false) {
		return fmt.Errorf("写操作未开启（设置 → 数据控制 → MCP 服务器）")
	}
	return nil
}

func (s *mcpOutboundService) requireWriteFeeds() error {
	if s.writeFeeds == nil {
		return fmt.Errorf("订阅服务未配置")
	}
	return nil
}

func (s *mcpOutboundService) requireRefresh() error {
	if s.refresh == nil {
		return fmt.Errorf("刷新服务未配置")
	}
	return nil
}

func (s *mcpOutboundService) requireFilter() error {
	if s.filter == nil {
		return fmt.Errorf("规则服务未配置")
	}
	return nil
}

func (s *mcpOutboundService) requireAI() error {
	if s.ai == nil {
		return fmt.Errorf("AI 服务未配置")
	}
	return nil
}

// ---------------------------------------------------------------------------
// add_feed
// ---------------------------------------------------------------------------

func (s *mcpOutboundService) callAddFeed(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireWriteFeeds(); err != nil {
		return mcp.CallToolResult{}, err
	}

	feedURL := strings.TrimSpace(stringArg(args, "url"))
	if feedURL == "" {
		return mcp.CallToolResult{}, fmt.Errorf("url 不能为空")
	}

	var folderID *int64
	if raw := strings.TrimSpace(stringArg(args, "folderId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("folderId 不合法")
		}
		if _, err := s.folders.GetByID(ctx, id); err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("文件夹 %d 不存在", id)
		}
		folderID = &id
	}

	feedType := strings.TrimSpace(stringArg(args, "feedType"))
	if feedType == "" {
		// 与 POST /api/feeds handler 的缺省规则一致：空 = article。
		feedType = "article"
	} else if !mcpWriteContentTypes[feedType] {
		return mcp.CallToolResult{}, fmt.Errorf("feedType 必须是 article/picture/video/notification/social/podcast 之一")
	}

	title := strings.TrimSpace(stringArg(args, "title"))
	isR18 := boolArg(args, "isR18", false)

	feed, err := s.writeFeeds.Add(ctx, feedURL, folderID, title, feedType, isR18)
	if err != nil {
		var conflictErr *FeedConflictError
		if errors.As(err, &conflictErr) {
			return mcp.CallToolResult{}, fmt.Errorf("订阅地址已存在（订阅 #%d）", conflictErr.ExistingFeed.ID)
		}
		return mcp.CallToolResult{}, err
	}

	payload := map[string]any{
		"id":    strconv.FormatInt(feed.ID, 10),
		"title": feed.Title,
		"url":   feed.URL,
		"type":  feed.Type,
	}
	if folderID != nil {
		payload["folderId"] = strconv.FormatInt(*folderID, 10)
	}
	return structuredResult(payload, "已新增订阅")
}

// ---------------------------------------------------------------------------
// refresh_feed
// ---------------------------------------------------------------------------

func (s *mcpOutboundService) callRefreshFeed(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireRefresh(); err != nil {
		return mcp.CallToolResult{}, err
	}

	if s.refresh.IsRefreshing() {
		return mcp.CallToolResult{}, fmt.Errorf("refresh already in progress")
	}

	force := boolArg(args, "force", false)
	var feedID *int64
	if raw := strings.TrimSpace(stringArg(args, "feedId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("feedId 不合法")
		}
		if _, err := s.feeds.GetByID(ctx, id); err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("订阅 %d 不存在", id)
		}
		feedID = &id
	}

	// 请求 ctx 一返回就可能被取消：后台任务用脱离取消的 ctx 跑完这一轮。
	bgCtx := context.WithoutCancel(ctx)
	go func() {
		var refreshErr error
		if feedID != nil {
			ids := []int64{*feedID}
			if force {
				refreshErr = s.refresh.ForceRefreshFeeds(bgCtx, ids)
			} else {
				refreshErr = s.refresh.RefreshFeeds(bgCtx, ids)
			}
		} else if force {
			refreshErr = s.refresh.ForceRefreshAll(bgCtx)
		} else {
			refreshErr = s.refresh.RefreshAll(bgCtx)
		}
		if refreshErr != nil && !errors.Is(refreshErr, ErrAlreadyRefreshing) {
			logger.Error("mcp outbound refresh triggered failed", "module", "service", "action", "refresh", "resource", "feed", "result", "failed", "error", refreshErr)
		}
	}()

	payload := map[string]any{"started": true}
	if feedID != nil {
		payload["scope"] = "feed"
		payload["feedId"] = strconv.FormatInt(*feedID, 10)
	} else {
		payload["scope"] = "all"
	}
	return structuredResult(payload, "已触发后台刷新")
}

// ---------------------------------------------------------------------------
// mark_all_read
// ---------------------------------------------------------------------------

func (s *mcpOutboundService) callMarkAllRead(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}

	params := EntryListParams{UnreadOnly: true}

	if raw := strings.TrimSpace(stringArg(args, "feedId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("feedId 不合法")
		}
		params.FeedID = &id
	}
	if raw := strings.TrimSpace(stringArg(args, "folderId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("folderId 不合法")
		}
		params.FolderID = &id
	}
	if raw := strings.TrimSpace(stringArg(args, "viewId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("viewId 不合法")
		}
		params.ViewID = &id
	}

	var cutoff *time.Time
	if rawDays, ok := args["olderThanDays"]; ok && rawDays != nil {
		days := intArg(args, "olderThanDays", 0)
		if days <= 0 {
			return mcp.CallToolResult{}, fmt.Errorf("olderThanDays 必须 > 0")
		}
		cutoffTime := time.Now().Add(-time.Duration(days) * 24 * time.Hour)
		cutoff = &cutoffTime
	}
	if rawBefore := strings.TrimSpace(stringArg(args, "before")); rawBefore != "" {
		parsed, err := time.Parse(time.RFC3339, rawBefore)
		if err != nil {
			return mcp.CallToolResult{}, fmt.Errorf("before 不是合法 RFC3339 时间")
		}
		if cutoff == nil || parsed.Before(*cutoff) {
			cutoff = &parsed
		}
	}
	if cutoff != nil {
		params.PublishedBefore = cutoff
	}

	count, err := s.entries.Count(ctx, params)
	if err != nil {
		return mcp.CallToolResult{}, err
	}

	confirm := boolArg(args, "confirm", false)
	if !confirm {
		return structuredResult(map[string]any{"preview": true, "count": count},
			fmt.Sprintf("预览：命中 %d 条未读，未改动；传 confirm=true 执行", count))
	}

	if err := s.entries.MarkAllAsReadScoped(ctx, params); err != nil {
		return mcp.CallToolResult{}, err
	}
	return structuredResult(map[string]any{"preview": false, "affectedCount": count},
		fmt.Sprintf("已标记 %d 条为已读", count))
}

// ---------------------------------------------------------------------------
// summarize_entry
// ---------------------------------------------------------------------------

// entryContentForAI 取喂给 AI 的正文：阅读模式正文优先，否则原文。
func entryContentForAI(entry model.Entry) string {
	if entry.ReadableContent != nil && strings.TrimSpace(*entry.ReadableContent) != "" {
		return *entry.ReadableContent
	}
	if entry.Content != nil {
		return *entry.Content
	}
	return ""
}

func resolveReadabilityArg(args map[string]any, entry model.Entry) bool {
	if _, ok := args["readability"]; ok {
		return boolArg(args, "readability", false)
	}
	return entry.ReadableContent != nil && strings.TrimSpace(*entry.ReadableContent) != ""
}

func (s *mcpOutboundService) callSummarizeEntry(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireAI(); err != nil {
		return mcp.CallToolResult{}, err
	}

	entryID, err := idArg(args, "entryId")
	if err != nil {
		return mcp.CallToolResult{}, err
	}
	entry, err := s.entries.GetByID(ctx, entryID)
	if err != nil {
		return mcp.CallToolResult{}, fmt.Errorf("取条目失败: %w", err)
	}

	isReadability := resolveReadabilityArg(args, entry)

	// 命中缓存直接返回，不再烧 token。
	cached, err := s.ai.GetCachedSummary(ctx, entryID, isReadability)
	if err != nil {
		logger.Warn("mcp outbound summary cache lookup failed", "module", "service", "action", "fetch", "resource", "ai", "result", "failed", "entry_id", entryID, "error", err)
	}
	if cached != nil && strings.TrimSpace(cached.Summary) != "" {
		return structuredResult(map[string]any{"cached": true, "summary": cached.Summary}, "命中摘要缓存")
	}

	content := entryContentForAI(entry)
	title := ""
	if entry.Title != nil {
		title = *entry.Title
	}
	if strings.TrimSpace(content) == "" {
		return mcp.CallToolResult{}, fmt.Errorf("条目没有可总结的正文")
	}

	textCh, errCh, err := s.ai.Summarize(ctx, entryID, content, title, isReadability)
	if err != nil {
		// 未配置模型 / 起不来：本地规则兜底（与 ai_handler.go 同口径）。
		if local, localErr := s.ai.SummarizeLocal(ctx, entryID, content, title, isReadability); localErr == nil && strings.TrimSpace(local) != "" {
			return structuredResult(map[string]any{"cached": false, "summary": local}, "本地兜底摘要")
		}
		return mcp.CallToolResult{}, err
	}

	var full strings.Builder
	var streamErr error
	for textCh != nil {
		select {
		case text, ok := <-textCh:
			if !ok {
				textCh = nil
				break
			}
			full.WriteString(text)
		case err, ok := <-errCh:
			if !ok {
				errCh = nil
				break
			}
			if err != nil {
				streamErr = err
				logger.Warn("mcp outbound summary stream error", "module", "service", "action", "fetch", "resource", "ai", "result", "failed", "entry_id", entryID, "error", streamErr)
			}
		case <-ctx.Done():
			streamErr = ctx.Err()
			textCh = nil
		}
	}

	summary := strings.TrimSpace(full.String())
	if streamErr != nil && summary == "" {
		if local, localErr := s.ai.SummarizeLocal(ctx, entryID, content, title, isReadability); localErr == nil && strings.TrimSpace(local) != "" {
			return structuredResult(map[string]any{"cached": false, "summary": local}, "本地兜底摘要")
		}
		if statusErr := s.ai.FinishSummary(context.Background(), entryID, isReadability, streamErr.Error()); statusErr != nil {
			logger.Warn("mcp outbound summary status finish failed", "module", "service", "action", "summarize", "resource", "ai", "result", "failed", "entry_id", entryID, "error", statusErr)
		}
		return mcp.CallToolResult{}, streamErr
	}
	if summary == "" {
		if local, localErr := s.ai.SummarizeLocal(ctx, entryID, content, title, isReadability); localErr == nil && strings.TrimSpace(local) != "" {
			return structuredResult(map[string]any{"cached": false, "summary": local}, "本地兜底摘要")
		}
		return mcp.CallToolResult{}, fmt.Errorf("模型返回了空摘要")
	}

	if saveErr := s.ai.SaveSummary(ctx, entryID, isReadability, summary); saveErr != nil {
		logger.Warn("mcp outbound summary cache save failed", "module", "service", "action", "save", "resource", "ai", "result", "failed", "entry_id", entryID, "error", saveErr)
	}
	if statusErr := s.ai.FinishSummary(context.Background(), entryID, isReadability, ""); statusErr != nil {
		logger.Warn("mcp outbound summary status finish failed", "module", "service", "action", "summarize", "resource", "ai", "result", "failed", "entry_id", entryID, "error", statusErr)
	}
	return structuredResult(map[string]any{"cached": false, "summary": summary}, "已生成摘要")
}

// ---------------------------------------------------------------------------
// translate_entry
// ---------------------------------------------------------------------------

func (s *mcpOutboundService) callTranslateEntry(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireAI(); err != nil {
		return mcp.CallToolResult{}, err
	}

	entryID, err := idArg(args, "entryId")
	if err != nil {
		return mcp.CallToolResult{}, err
	}
	entry, err := s.entries.GetByID(ctx, entryID)
	if err != nil {
		return mcp.CallToolResult{}, fmt.Errorf("取条目失败: %w", err)
	}

	isReadability := resolveReadabilityArg(args, entry)

	cached, err := s.ai.GetCachedTranslation(ctx, entryID, isReadability)
	if err != nil {
		logger.Warn("mcp outbound translation cache lookup failed", "module", "service", "action", "fetch", "resource", "ai", "result", "failed", "entry_id", entryID, "error", err)
	}
	if cached != nil && strings.TrimSpace(cached.Content) != "" {
		return structuredResult(map[string]any{"cached": true, "content": cached.Content}, "命中译文缓存")
	}

	content := entryContentForAI(entry)
	title := ""
	if entry.Title != nil {
		title = *entry.Title
	}
	if strings.TrimSpace(content) == "" {
		return mcp.CallToolResult{}, fmt.Errorf("条目没有可翻译的正文")
	}

	blockInfos, resultCh, errCh, err := s.ai.TranslateBlocks(ctx, entryID, content, title, isReadability)
	if err != nil {
		return mcp.CallToolResult{}, err
	}

	results := make(map[int]string)
	var streamErr error
	for resultCh != nil {
		select {
		case result, ok := <-resultCh:
			if !ok {
				resultCh = nil
				break
			}
			results[result.Index] = result.HTML
		case err, ok := <-errCh:
			if !ok {
				errCh = nil
				break
			}
			if err != nil {
				// 与 ai_handler.go 同口径：记下错误但继续收完剩余块，避免上游 goroutine 阻塞。
				streamErr = err
				logger.Warn("mcp outbound translation stream error", "module", "service", "action", "fetch", "resource", "ai", "result", "failed", "entry_id", entryID, "error", streamErr)
			}
		case <-ctx.Done():
			streamErr = ctx.Err()
			resultCh = nil
		}
	}
	if streamErr != nil {
		return mcp.CallToolResult{}, streamErr
	}

	// 按 block 顺序拼回 HTML；未经翻译通道的块用原文。
	var full strings.Builder
	for _, block := range blockInfos {
		if html, ok := results[block.Index]; ok {
			full.WriteString(html)
		} else {
			full.WriteString(block.HTML)
		}
	}
	translated := full.String()
	if strings.TrimSpace(translated) == "" {
		return mcp.CallToolResult{}, fmt.Errorf("翻译结果为空")
	}
	return structuredResult(map[string]any{"cached": false, "content": translated}, "已生成译文")
}

// ---------------------------------------------------------------------------
// list_rules / create_rule
// ---------------------------------------------------------------------------

// filterSummary 对外只给精炼结构，不带 Position / ContentTypes / Icon 等无关字段。
func filterSummary(filter model.Filter) map[string]any {
	item := map[string]any{
		"id":         strconv.FormatInt(filter.ID, 10),
		"name":       filter.Name,
		"kind":       filter.Kind,
		"enabled":    filter.Enabled,
		"scopeType":  filter.ScopeType,
		"conditions": filter.Conditions,
		"actions":    filter.Actions,
		"matchCount": filter.MatchCount,
	}
	if filter.ScopeID != nil {
		item["scopeId"] = strconv.FormatInt(*filter.ScopeID, 10)
	}
	if len(filter.ScopeIDs) > 0 {
		item["scopeIds"] = filter.ScopeIDs
	}
	if filter.LastError != nil {
		item["lastError"] = *filter.LastError
	}
	return item
}

func (s *mcpOutboundService) callListRules(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireFilter(); err != nil {
		return mcp.CallToolResult{}, err
	}

	kind := strings.TrimSpace(stringArg(args, "kind"))
	if kind == "" {
		kind = model.FilterKindRule
	}
	if kind != model.FilterKindRule && kind != model.FilterKindView && kind != "all" {
		return mcp.CallToolResult{}, fmt.Errorf("kind 必须是 rule / view / all 之一")
	}

	filters, err := s.filter.List(ctx)
	if err != nil {
		return mcp.CallToolResult{}, err
	}

	out := make([]map[string]any, 0, len(filters))
	for _, filter := range filters {
		if kind != "all" && filter.Kind != kind {
			continue
		}
		out = append(out, filterSummary(filter))
	}
	return structuredResult(map[string]any{"count": len(out), "rules": out}, fmt.Sprintf("共 %d 条规则/视图", len(out)))
}

func (s *mcpOutboundService) callCreateRule(ctx context.Context, args map[string]any) (mcp.CallToolResult, error) {
	if err := s.writeGuard(ctx); err != nil {
		return mcp.CallToolResult{}, err
	}
	if err := s.requireFilter(); err != nil {
		return mcp.CallToolResult{}, err
	}

	// args 经一次 marshal/unmarshal 落到 FilterWriteParams，与界面同一套字段与校验。
	raw, err := json.Marshal(args)
	if err != nil {
		return mcp.CallToolResult{}, fmt.Errorf("参数不合法: %w", err)
	}
	var params FilterWriteParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return mcp.CallToolResult{}, fmt.Errorf("参数不合法: %w", err)
	}
	params.Kind = model.FilterKindRule
	if strings.TrimSpace(params.ScopeType) == "" {
		params.ScopeType = model.FilterScopeAll
	}
	if strings.TrimSpace(params.Name) == "" {
		return mcp.CallToolResult{}, fmt.Errorf("name 不能为空")
	}

	created, err := s.filter.Create(ctx, params)
	if err != nil {
		return mcp.CallToolResult{}, err
	}
	return structuredResult(filterSummary(created), "已新建规则")
}
