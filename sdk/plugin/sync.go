package plugin

// 同步源契约（sync.source，SDK 0.1.4）。
//
// 一句话：插件通过 CapabilityProvider 注册能力 key `sync.source`（与权限词同名），
// 宿主按周期调用它拉取（op=pull）订阅与条目，并把用户在 Krss 里的显式状态变更
// 通过 op=push 回写给插件。载荷是 JSON（SyncRequest / SyncResponse），对象不直传。
//
// 语义约定（宿主侧实现见 backend/internal/service/plugin_sync_source_service.go）：
//   - pull：宿主带 Cursor 调用，插件按页返回 SyncPullResult；宿主只在 Done=true 时
//     持久化 NextCursor。ReplaceFeeds=true 表示本轮携带完整订阅清单（全量对账），
//     Feeds 为空即「远端没有订阅」。NextCursor 与上次相同且 Done=false 视为契约违规。
//   - push：宿主把用户显式操作（已读/未读、星标/取消星标）打包成 Changes 发送；
//     插件按 Accepted / Failed 回报，Failed.Retryable 仅提示宿主是否值得马上重试，
//     无论可重试与否宿主都会保留该变更等待下一轮重试。
//   - 单次 RPC 最长 5 分钟（宿主能力派发对 sync.source 走长预算），宿主单次调用
//     ctx 超时 4 分钟；插件应保证单次调用只发有限次上游请求（建议 1 页 = 1 次请求）。

const (
	// CapabilityKeySyncSource 同步源能力 key：与权限词同名（conformance 规则：
	// 能力 key 必须是合法权限词，且 manifest permissions 必须声明它）。
	CapabilityKeySyncSource = PermissionSyncSource

	// SyncOp pull / push：SyncRequest.Op 的两个取值。
	SyncOpPull = "pull"
	SyncOpPush = "push"

	// 回写动作（SyncChange.Action 的取值）。
	SyncActionRead   = "read"
	SyncActionUnread = "unread"
	SyncActionStar   = "star"
	SyncActionUnstar = "unstar"
)

// SyncRequest 一次同步源能力调用的入参。
type SyncRequest struct {
	Op      string       `json:"op"`
	Cursor  string       `json:"cursor,omitempty"`
	Changes []SyncChange `json:"changes,omitempty"`
	// IconHashes 宿主侧已经落盘的订阅图标指纹（key = SyncFeed.Key，value = 图标内容 hash）。
	// 插件据此判断哪些远端图标宿主已有，避免每轮重复拉取图标数据并放大同步载荷。
	// 宿主没有/已清掉该订阅的远端图标时 key 缺省或 value 为空，插件应重新携带 IconData。
	IconHashes map[string]string `json:"iconHashes,omitempty"`
}

// SyncResponse 一次同步源能力调用的出参。
type SyncResponse struct {
	Op   string          `json:"op"`
	Pull *SyncPullResult `json:"pull,omitempty"`
	Push *SyncPushResult `json:"push,omitempty"`
}

// SyncFeed 远端的一条订阅（拉取结果里 ReplaceFeeds=true 时随 Feeds 返回）。
// Key 是远端稳定 id（宿主用它做映射主键，不靠 URL 认订阅）。
type SyncFeed struct {
	Key         string `json:"key"`
	URL         string `json:"url"`
	SiteURL     string `json:"siteUrl,omitempty"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Type        string `json:"type,omitempty"`
	Folder      string `json:"folder,omitempty"`
	IconURL     string `json:"iconUrl,omitempty"`
	// IconHash 是远端图标的内容指纹（宿主按它生成确定性文件名并写 feeds.icon_path）。
	// 空 = 远端当前没有图标（宿主应清理此前同步的远端图标并回落 favicon 兜底）。
	// 非空但 IconData 为空 = 宿主已通过 SyncRequest.IconHashes 声明持有同一指纹，插件无需重复携带。
	IconHash     string `json:"iconHash,omitempty"`
	IconMimeType string `json:"iconMimeType,omitempty"`
	// IconData 是图标原始字节的标准 base64（不含 data: 前缀）。仅当宿主未持有 IconHash 时携带。
	IconData string `json:"iconData,omitempty"`
}

// SyncEntry 远端的一条条目。Key / FeedKey 是远端稳定 id（映射主键）。
type SyncEntry struct {
	Key           string `json:"key"`
	FeedKey       string `json:"feedKey"`
	URL           string `json:"url"`
	Title         string `json:"title,omitempty"`
	Author        string `json:"author,omitempty"`
	Content       string `json:"content,omitempty"`
	PublishedAt   string `json:"publishedAt,omitempty"` // RFC3339
	ThumbnailURL  string `json:"thumbnailUrl,omitempty"`
	EnclosureURL  string `json:"enclosureUrl,omitempty"`
	EnclosureType string `json:"enclosureType,omitempty"`
	Read          bool   `json:"read"`
	Starred       bool   `json:"starred"`
}

// SyncPullResult 一次 pull 调用的结果（一页）。
type SyncPullResult struct {
	NextCursor   string      `json:"nextCursor"`
	Done         bool        `json:"done"`
	ReplaceFeeds bool        `json:"replaceFeeds,omitempty"`
	Feeds        []SyncFeed  `json:"feeds,omitempty"`
	Entries      []SyncEntry `json:"entries,omitempty"`
}

// SyncChange 一条状态回写：entryKey + action（read/unread/star/unstar）。
type SyncChange struct {
	EntryKey string `json:"entryKey"`
	Action   string `json:"action"`
}

// SyncPushRequest 一次 push 调用的 Changes 载荷（SyncRequest.Changes 的文档化形状）。
type SyncPushRequest struct {
	Changes []SyncChange `json:"changes"`
}

// SyncPushFailure 一条回写失败。Retryable 仅表示是否值得马上重试，宿主都会保留待重试。
type SyncPushFailure struct {
	EntryKey  string `json:"entryKey"`
	Action    string `json:"action"`
	Error     string `json:"error"`
	Retryable bool   `json:"retryable"`
}

// SyncPushResult 一次 push 调用的结果：逐条回报接受与失败，不得把失败吞成成功。
type SyncPushResult struct {
	Accepted []SyncChange      `json:"accepted,omitempty"`
	Failed   []SyncPushFailure `json:"failed,omitempty"`
}
