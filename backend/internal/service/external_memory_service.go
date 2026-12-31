package service

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
	"krss/backend/internal/repository"
)

// 外部记忆（memory Provider）宿主侧服务：只读召回、进程内 TTL 缓存、确定性词项匹配与小幅情境加分。
// 契约：未配置 / 失败 / 超时 / 响应 Error 非空 → 静默降级返回空快照，不影响推荐；不写回画像 / 偏好 / 约束 / 条目状态。

const (
	externalMemoryDefaultTTL = 300 * time.Second
	externalMemoryMinTTL     = 30 * time.Second
	externalMemoryMaxTTL     = 3600 * time.Second
	externalMemoryTimeout    = 2 * time.Second
	externalMemoryLimit      = 20
)

// ExternalMemorySnapshot 一次召回的只读记忆快照（进程内缓存，不持久化）。
type ExternalMemorySnapshot struct {
	Items      []plugin.MemoryItem
	FetchedAt  time.Time
	ExpiresAt  time.Time
	ProviderID string
	Connected  bool
	LastError  string
}

// ExternalMemoryHit 单条条目命中外部记忆的结果。
type ExternalMemoryHit struct {
	Bonus  float64
	Label  string
	ID     string
	Source string
}

// memoryProviderSource 解析当前选中的 memory Provider（窄接口，由 ProviderService 实现）。
type memoryProviderSource interface {
	SelectedProvider(ctx context.Context, kind string) (*plugin.ProviderRef, error)
}

// ExternalMemoryService 外部记忆召回与打分接口。
type ExternalMemoryService interface {
	// Recall 返回当前有效快照；未配置或失败返回空快照（Connected=false）。走缓存复用。
	Recall(ctx context.Context) ExternalMemorySnapshot
	// Peek 只读取进程内当前快照：不调用 Provider、不写缓存（诊断等只读路径用）。
	Peek(ctx context.Context) ExternalMemorySnapshot
	// Refresh 强制重新召回并返回最新快照。
	Refresh(ctx context.Context) ExternalMemorySnapshot
	// BonusFor 对单条条目做确定性匹配，返回情境加分（封顶 recommendExternalMemoryMaxBonus）与理由标签。
	BonusFor(entry model.Entry, tags []repository.EntryTag, snap ExternalMemorySnapshot) ExternalMemoryHit
	// Status 返回面向设置页的状态（未配置 / 已连接 / 上次召回 / 缓存到期 / 条目数 / 错误）。
	Status(ctx context.Context) ExternalMemoryStatus
}

// ExternalMemoryStatus 面向设置页的外部记忆状态。
type ExternalMemoryStatus struct {
	Configured     bool                        `json:"configured"`
	Provider       *ExternalMemoryProviderInfo `json:"provider"`
	Connected      bool                        `json:"connected"`
	LastRecallAt   string                      `json:"lastRecallAt,omitempty"`
	CacheExpiresAt string                      `json:"cacheExpiresAt,omitempty"`
	ItemCount      int                         `json:"itemCount"`
	LastError      string                      `json:"lastError"`
}

// ExternalMemoryProviderInfo 当前选中 Provider 的摘要。
type ExternalMemoryProviderInfo struct {
	Kind     string `json:"kind"`
	PluginID string `json:"pluginId"`
	ID       string `json:"id"`
	Label    string `json:"label"`
	Selected bool   `json:"selected"`
}

type externalMemoryService struct {
	providers memoryProviderSource
	now       func() time.Time
	// invoker 能力派发替身；生产默认包级 ProviderInvokerFn()，测试可注入 fake。
	invoker ProviderInvoker
	// userID 返回当前登录用户名（单用户本地部署；可取到时填进 MemoryRequest.UserID）。
	userID func(context.Context) string

	mu       sync.Mutex
	snapshot ExternalMemorySnapshot
}

// NewExternalMemoryService 造外部记忆服务；providers 为 nil 时恒为空快照（零回归）。
func NewExternalMemoryService(providers memoryProviderSource) ExternalMemoryService {
	return &externalMemoryService{providers: providers, now: time.Now, invoker: ProviderInvokerFn()}
}

// WithInvoker 注入能力派发替身（测试用；生产走包级 ProviderInvokerFn）。
func (s *externalMemoryService) WithInvoker(inv ProviderInvoker) ExternalMemoryService {
	if inv != nil {
		s.invoker = inv
	}
	return s
}

// WithUserIDSource 注入当前用户名来源；返回空串时 MemoryRequest.UserID 留空。
func (s *externalMemoryService) WithUserIDSource(src func(context.Context) string) ExternalMemoryService {
	if src != nil {
		s.userID = src
	}
	return s
}

func (s *externalMemoryService) Recall(ctx context.Context) ExternalMemorySnapshot {
	if s == nil {
		return ExternalMemorySnapshot{}
	}
	// 先确认当前选中的 Provider：未选/已清除/已切换时必须立即让旧快照失效，不能在 TTL 内继续复用陈旧记忆。
	ref, ok := s.selectedProviderRef(ctx)
	if !ok {
		s.storeSnapshot(ExternalMemorySnapshot{})
		return ExternalMemorySnapshot{}
	}
	s.mu.Lock()
	cached := s.snapshot
	s.mu.Unlock()
	if cached.ProviderID == ref.ID && !cached.ExpiresAt.IsZero() && s.now().Before(cached.ExpiresAt) {
		return cached
	}
	return s.recallOnce(ctx, false)
}

// Peek 只读进程内当前快照：不派发 Provider、不写缓存；缓存空/过期/已切换或清除 Provider 时返回空。
func (s *externalMemoryService) Peek(ctx context.Context) ExternalMemorySnapshot {
	if s == nil {
		return ExternalMemorySnapshot{}
	}
	ref, ok := s.selectedProviderRef(ctx)
	if !ok {
		return ExternalMemorySnapshot{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.snapshot.ProviderID != "" && s.snapshot.ProviderID != ref.ID {
		return ExternalMemorySnapshot{}
	}
	return s.snapshot
}

func (s *externalMemoryService) Refresh(ctx context.Context) ExternalMemorySnapshot {
	return s.recallOnce(ctx, true)
}

func (s *externalMemoryService) selectedProviderRef(ctx context.Context) (*plugin.ProviderRef, bool) {
	if s == nil || s.providers == nil {
		return nil, false
	}
	ref, err := s.providers.SelectedProvider(ctx, plugin.ProviderKindMemory)
	if err != nil || ref == nil {
		return nil, false
	}
	return ref, true
}

func (s *externalMemoryService) recallOnce(ctx context.Context, force bool) ExternalMemorySnapshot {
	if s == nil {
		return ExternalMemorySnapshot{}
	}
	ref, ok := s.selectedProviderRef(ctx)
	if !ok {
		s.storeSnapshot(ExternalMemorySnapshot{})
		return ExternalMemorySnapshot{}
	}
	s.mu.Lock()
	if !force && s.snapshot.ProviderID == ref.ID && !s.snapshot.ExpiresAt.IsZero() && s.now().Before(s.snapshot.ExpiresAt) {
		cached := s.snapshot
		s.mu.Unlock()
		return cached
	}
	s.mu.Unlock()

	req := plugin.MemoryRequest{
		ProviderID: ref.ID,
		Limit:      externalMemoryLimit,
		Context:    map[string]string{"view": "recommend"},
	}
	if s.userID != nil {
		req.UserID = strings.TrimSpace(s.userID(ctx))
	}
	callCtx, cancel := context.WithTimeout(ctx, externalMemoryTimeout)
	defer cancel()
	res, err := s.invoker.Invoke(callCtx, plugin.ProviderKindMemory, req)
	if err != nil {
		out := ExternalMemorySnapshot{ProviderID: ref.ID, Connected: false, LastError: err.Error(), FetchedAt: s.now()}
		s.storeSnapshot(out)
		return out
	}
	var mem plugin.MemoryResponse
	if len(res.Payload) > 0 {
		if jsonErr := json.Unmarshal(res.Payload, &mem); jsonErr != nil {
			out := ExternalMemorySnapshot{ProviderID: ref.ID, Connected: false, LastError: "response parse failed: " + jsonErr.Error(), FetchedAt: s.now()}
			s.storeSnapshot(out)
			return out
		}
	}
	if strings.TrimSpace(mem.Error) != "" {
		out := ExternalMemorySnapshot{ProviderID: ref.ID, Connected: false, LastError: mem.Error, FetchedAt: s.now()}
		s.storeSnapshot(out)
		return out
	}
	ttl := externalMemoryDefaultTTL
	if mem.CacheTTLSeconds > 0 {
		ttl = time.Duration(mem.CacheTTLSeconds) * time.Second
		if ttl < externalMemoryMinTTL {
			ttl = externalMemoryMinTTL
		}
		if ttl > externalMemoryMaxTTL {
			ttl = externalMemoryMaxTTL
		}
	}
	out := ExternalMemorySnapshot{
		Items:      mem.Items,
		FetchedAt:  s.now(),
		ExpiresAt:  s.now().Add(ttl),
		ProviderID: ref.ID,
		Connected:  true,
	}
	s.storeSnapshot(out)
	return out
}

func (s *externalMemoryService) storeSnapshot(snap ExternalMemorySnapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.snapshot = snap
}

// BonusFor 确定性词项匹配：条目标题 + 摘要/正文前段 + 标签名，与记忆条目标题/摘要/正文/关键词归一化后比较词项集合。
func (s *externalMemoryService) BonusFor(entry model.Entry, tags []repository.EntryTag, snap ExternalMemorySnapshot) ExternalMemoryHit {
	if len(snap.Items) == 0 {
		return ExternalMemoryHit{}
	}
	entryTokens := entryTokenSet(entry, tags)
	if len(entryTokens) == 0 {
		return ExternalMemoryHit{}
	}
	best := 0.0
	bestLabel := ""
	bestID := ""
	bestSource := ""
	for _, item := range snap.Items {
		itemTokens := memoryItemTokens(item)
		if len(itemTokens) == 0 {
			continue
		}
		overlap := 0
		for tok := range entryTokens {
			if itemTokens[tok] {
				overlap++
			}
		}
		if overlap == 0 {
			continue
		}
		// 命中权重随重叠词项数小幅增长，单条记忆最多贡献一个固定小权重；整体由调用方封顶 0.08。
		weight := 0.04 + 0.04*float64(minMemInt(overlap-1, 2))
		if weight > best {
			best = weight
			bestLabel = strings.TrimSpace(item.Title)
			if bestLabel == "" {
				bestLabel = strings.TrimSpace(item.Summary)
			}
			bestID = item.ID
			bestSource = strings.TrimSpace(item.Source)
		}
	}
	if best <= 0 || bestLabel == "" {
		return ExternalMemoryHit{}
	}
	if best > recommendExternalMemoryMaxBonus {
		best = recommendExternalMemoryMaxBonus
	}
	return ExternalMemoryHit{Bonus: best, Label: bestLabel, ID: bestID, Source: bestSource}
}

// providerLabel 优先取 Provider 清单里声明的人话名称（如「Nowledge Mem」）；查不到时回落 provider id。
// 经由可选窄接口读取，不要求测试替身实现完整 ProviderService。
func (s *externalMemoryService) providerLabel(ctx context.Context, ref *plugin.ProviderRef) string {
	type providerLister interface {
		Providers(ctx context.Context, kind string) ([]ProviderInfo, error)
	}
	lister, ok := s.providers.(providerLister)
	if !ok {
		return ref.ID
	}
	items, err := lister.Providers(ctx, plugin.ProviderKindMemory)
	if err != nil {
		return ref.ID
	}
	for _, item := range items {
		if item.PluginID == ref.PluginID && item.ID == ref.ID && strings.TrimSpace(item.Label) != "" {
			return item.Label
		}
	}
	return ref.ID
}

func (s *externalMemoryService) Status(ctx context.Context) ExternalMemoryStatus {
	status := ExternalMemoryStatus{ItemCount: 0}
	if s.providers != nil {
		ref, err := s.providers.SelectedProvider(ctx, plugin.ProviderKindMemory)
		if err == nil && ref != nil {
			status.Configured = true
			status.Provider = &ExternalMemoryProviderInfo{
				Kind:     plugin.ProviderKindMemory,
				PluginID: ref.PluginID,
				ID:       ref.ID,
				Label:    s.providerLabel(ctx, ref),
				Selected: true,
			}
		}
	}
	snap := s.Recall(ctx)
	status.Connected = snap.Connected
	status.ItemCount = len(snap.Items)
	if !snap.FetchedAt.IsZero() {
		status.LastRecallAt = snap.FetchedAt.UTC().Format(time.RFC3339)
	}
	if !snap.ExpiresAt.IsZero() {
		status.CacheExpiresAt = snap.ExpiresAt.UTC().Format(time.RFC3339)
	}
	status.LastError = snap.LastError
	return status
}

// ---- 确定性词项归一化（中文取二元组，其余按空白/标点切词）----

func normalizeTokens(text string) map[string]bool {
	out := map[string]bool{}
	text = strings.ToLower(strings.TrimSpace(text))
	if text == "" {
		return out
	}
	// 按非字母数字汉字切分。
	var word strings.Builder
	var cjk []rune
	flushWord := func() {
		if word.Len() > 0 {
			out[word.String()] = true
			word.Reset()
		}
	}
	for _, r := range text {
		if isCJK(r) {
			flushWord()
			cjk = append(cjk, r)
			if len(cjk) == 2 {
				out[string(cjk)] = true
				cjk = cjk[1:]
			}
			continue
		}
		if isTokenChar(r) {
			if len(cjk) > 0 {
				cjk = nil
			}
			word.WriteRune(r)
		} else {
			flushWord()
		}
	}
	flushWord()
	return out
}

func isCJK(r rune) bool {
	return r >= 0x4E00 && r <= 0x9FFF
}

func isTokenChar(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
}

func entryTokenSet(entry model.Entry, tags []repository.EntryTag) map[string]bool {
	var parts []string
	if entry.Title != nil {
		parts = append(parts, *entry.Title)
	}
	if entry.Content != nil {
		parts = append(parts, truncateText(*entry.Content, 200))
	}
	if entry.Author != nil {
		parts = append(parts, *entry.Author)
	}
	for _, t := range tags {
		parts = append(parts, t.Tag.Name)
	}
	merged := strings.Join(parts, " ")
	return normalizeTokens(merged)
}

func memoryItemTokens(item plugin.MemoryItem) map[string]bool {
	merged := strings.Join([]string{item.Title, item.Summary, item.Text, strings.Join(item.Keywords, " "), item.Source}, " ")
	return normalizeTokens(merged)
}

func truncateText(s string, n int) string {
	if len([]rune(s)) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func minMemInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
