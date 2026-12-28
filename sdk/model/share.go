package model

import "time"

// 分享目标类型：一个保存筛选视图（kind=view）或一个文件夹。
const (
	// ShareTargetView 保存筛选视图（filters.kind = view）。
	ShareTargetView = "view"
	// ShareTargetFolder 文件夹。
	ShareTargetFolder = "folder"
)

// ShareLink 一条只读分享链接（issue #26）。
//
// 不存规则副本：访问时按 TargetType/TargetID 实时找视图或文件夹，再走条目列表
// （与界面同口径同查询）。被分享的目标被删掉后，公开端点返回 404，管理列表标「目标已删除」。
type ShareLink struct {
	ID         int64
	Token      string
	TargetType string
	TargetID   int64
	// WebEnabled 是否开放网页版只读页；JSON / Atom 端点不受此开关影响。
	WebEnabled bool
	// ExpiresAt 过期时间；nil = 永不过期。
	ExpiresAt  *time.Time
	CreatedAt  time.Time
	UpdatedAt  time.Time
}
