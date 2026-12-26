package service

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"krss/backend/internal/selfupdate"
)

// updateStateFileName 检查更新的 API 配额状态持久化文件（data 卷内；裸机无 dataDir 时只留内存）。
const updateStateFileName = "update-check-state.json"

// updateChannelState 单个更新通道的 API 配额状态。
// 目的：跨重启保留 ETag（304 不占配额）、限流冷却截止时间与最近一次成功结果
// （限流期间 stale-while-limited 回退）。
type updateChannelState struct {
	// ETag 最近一次 API 列表响应的 ETag，下次请求带 If-None-Match。
	ETag string `json:"etag,omitempty"`
	// LastBody 最近一次 API 列表成功响应的原始 JSON（304 时回放，避免重复解码失败）。
	LastBody string `json:"lastBody,omitempty"`
	// LastInfo 最近一次成功检查组装出的 UpdateInfo（限流冷却期无内存缓存时兜底回放）。
	LastInfo *UpdateInfo `json:"lastInfo,omitempty"`
	// CooldownUntil 限流冷却截止时间：此时间之前绝不再打 GitHub API。
	CooldownUntil time.Time `json:"cooldownUntil,omitempty"`
	// ResetAt GitHub 响应头给出的配额重置时间（随错误回给前端展示）。
	ResetAt time.Time `json:"resetAt,omitempty"`
}

// updateCheckStateFile 状态文件顶层结构。
type updateCheckStateFile struct {
	Channels map[string]updateChannelState `json:"channels"`
}

// updateStateStore 进程内缓存 + 可选文件持久化的 API 配额状态仓。
type updateStateStore struct {
	mu       sync.Mutex
	dataDir  string
	filePath string
	state    updateCheckStateFile
	loaded   bool
}

func newUpdateStateStore(dataDir string) *updateStateStore {
	s := &updateStateStore{dataDir: dataDir}
	if dataDir != "" {
		s.filePath = filepath.Join(dataDir, updateStateFileName)
	}
	return s
}

// load 懒加载状态文件（失败按空状态处理，不影响检查主流程）。
func (s *updateStateStore) load() {
	if s.loaded {
		return
	}
	s.loaded = true
	if s.filePath == "" {
		return
	}
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return
	}
	var f updateCheckStateFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return
	}
	if f.Channels != nil {
		s.state.Channels = f.Channels
	}
}

// channel 返回某通道的状态副本（不存在返回零值）。
func (s *updateStateStore) channel(channel string) updateChannelState {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.load()
	if s.state.Channels == nil {
		return updateChannelState{}
	}
	return s.state.Channels[channel]
}

// mutate 加锁改某通道状态并持久化；persist 失败不回滚内存状态（内存态优先，文件只是跨重启兜底）。
func (s *updateStateStore) mutate(channel string, fn func(*updateChannelState)) {
	s.mu.Lock()
	s.load()
	if s.state.Channels == nil {
		s.state.Channels = map[string]updateChannelState{}
	}
	cur := s.state.Channels[channel]
	fn(&cur)
	s.state.Channels[channel] = cur
	s.mu.Unlock()
	s.persist()
}

// persist 原子写状态文件；dataDir 为空（裸机）时跳过。
func (s *updateStateStore) persist() {
	if s.filePath == "" {
		return
	}
	s.mu.Lock()
	raw, err := json.MarshalIndent(s.state, "", "  ")
	s.mu.Unlock()
	if err != nil {
		return
	}
	_ = selfupdate.WriteAtomic(s.filePath, raw, 0o644)
}

// saveSuccess 一次 API 成功后：记录 ETag / 原始响应体 / 组装结果，并清掉冷却。
func (s *updateStateStore) saveSuccess(channel, etag, body string, info *UpdateInfo) {
	s.mutate(channel, func(c *updateChannelState) {
		c.ETag = etag
		c.LastBody = body
		c.LastInfo = cloneUpdateInfo(info)
		c.CooldownUntil = time.Time{}
		c.ResetAt = time.Time{}
	})
}

// saveCooldown 一次限流后：记录冷却截止与重置时间；保留旧成功结果供 stale 回放。
func (s *updateStateStore) saveCooldown(channel string, cooldownUntil, resetAt time.Time) {
	s.mutate(channel, func(c *updateChannelState) {
		c.CooldownUntil = cooldownUntil
		c.ResetAt = resetAt
	})
}

// cooldownActive 当前是否处于限流冷却期；返回重置时间与持久化的旧成功结果（stale 回放用）。
func (s *updateStateStore) cooldownActive(channel string, now time.Time) (bool, time.Time, *UpdateInfo) {
	st := s.channel(channel)
	if st.CooldownUntil.IsZero() || !now.Before(st.CooldownUntil) {
		return false, time.Time{}, nil
	}
	return true, st.ResetAt, st.LastInfo
}
