package model

import "time"

// 收藏视图的数据来源（内核自带三个：B站收藏夹 / 知乎收藏夹 / X 书签）。
const (
	FavoriteSourceBilibili = "bilibili"
	FavoriteSourceZhihu    = "zhihu"
	FavoriteSourceX        = "x"
)

// Favorite 外部平台上的「我的收藏」条目。
//
// 与 Entry 的本质区别：Entry 是订阅源抓来的别人的内容，有已读/星标；
// Favorite 是自己在各平台收藏的内容，没有已读状态，只有「还收不收藏」。
// Source + SourceItemID 唯一：不同平台的同一条内容互不冲突，B站/知乎
// 同一内容落在不同收藏夹时各算一条（取消只能从对应收藏夹里摘掉）。
type Favorite struct {
	ID           int64
	Source       string
	SourceItemID string
	Title        string
	URL          string
	Author       string
	AuthorURL    string
	CoverURL     string
	Summary      string
	Folder       string
	PublishedAt  *time.Time
	SavedAt      time.Time
	// SourceMeta 适配器自己留的 JSON（如 B站收藏夹 id/aid、知乎收藏夹 id、X tweet id），
	// 取消收藏时按它回原平台操作。
	SourceMeta string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}
