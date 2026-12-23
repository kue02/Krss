package model

import "time"

// PodcastProgress 单集播客的收听进度（issue #13，迁移 49）。
// 每个条目最多一行：Position 为已听到的秒数，Duration 为音频总时长（秒，0 表示未知）。
type PodcastProgress struct {
	EntryID   int64
	Position  float64
	Duration  float64
	UpdatedAt time.Time
}
