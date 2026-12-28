package model

import "time"

// 分享目标类型：顶部内置内容视图 / 文件夹 / 智能文件夹（保存筛选视图）/ 一组订阅。
const (
	// ShareTargetView 顶部内置内容视图（target_key 存内容类型 key，target_id=0）。
	ShareTargetView = "view"
	// ShareTargetFolder 订阅文件夹（target_id=文件夹 id）。
	ShareTargetFolder = "folder"
	// ShareTargetSmartFolder 智能文件夹（filters.kind=view；target_id=filter id）。
	ShareTargetSmartFolder = "smart_folder"
	// ShareTargetFeeds 一个或多个订阅（feed_ids 存 JSON 数组）。
	ShareTargetFeeds = "feeds"
)

// 内置内容视图 key 白名单（target_type=view 时的 target_key）。
const (
	ShareViewKeyArticle      = "article"
	ShareViewKeyPicture      = "picture"
	ShareViewKeyNotification = "notification"
	ShareViewKeySocial       = "social"
	ShareViewKeyVideo        = "video"
	ShareViewKeyPodcast      = "podcast"
	ShareViewKeyRecommended  = "recommended"
)

// ShareViewKeyNames 内置内容视图 key → 中文名（targetName 展示用）。
var ShareViewKeyNames = map[string]string{
	ShareViewKeyArticle:      "文章",
	ShareViewKeyPicture:      "图片",
	ShareViewKeyNotification: "通知",
	ShareViewKeySocial:       "社交",
	ShareViewKeyVideo:        "视频",
	ShareViewKeyPodcast:      "播客",
	ShareViewKeyRecommended:  "推荐",
}

// ShareLink 一条只读分享链接（issue #26）。
//
// 不存规则副本：访问时按 TargetType/TargetKey/TargetID/FeedIDs 实时找目标，再走条目列表
// （与界面同口径同查询）。被分享的目标被删掉后，公开端点返回 404，管理列表标「目标已删除」。
type ShareLink struct {
	ID         int64
	Token      string
	TargetType string
	TargetID   int64
	// TargetKey 内置内容视图 key（target_type=view 时有值；其余类型为空）。
	TargetKey string
	// FeedIDs 目标订阅 id 列表（target_type=feeds 时有值；仓储层序列化为 JSON 数组）。
	FeedIDs []int64
	// WebEnabled 是否开放网页版只读页；JSON / Atom 端点不受此开关影响。
	WebEnabled bool
	// ExpiresAt 过期时间；nil = 永不过期。
	ExpiresAt *time.Time
	CreatedAt time.Time
	UpdatedAt time.Time
}
