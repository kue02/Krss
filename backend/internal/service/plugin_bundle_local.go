package service

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"
)

// 本地插件包（bundle JSON 文件）导入：文件内容直接持久化到 settings，不依赖远端再次拉取；
// 来源用 local:<文件哈希>:<包 id> 标识，前端可复用「移除来源」接口清理，已装记录仍保留本地快照。
const (
	// localBundlesSettingKey 本地导入的插件包 JSON 列表（不含来源链接）。
	localBundlesSettingKey = "market.imported_local_bundles"
	// localBundleSourcePrefix 本地导入来源前缀（与 http(s) 链接来源区分）。
	localBundleSourcePrefix = "local:"
)

type localBundleRecord struct {
	Source     string         `json:"source"`
	Filename   string         `json:"filename,omitempty"`
	ImportedAt string         `json:"importedAt,omitempty"`
	Manifest   bundleManifest `json:"manifest"`
}

func localBundleFilename(filename string) string {
	name := strings.TrimSpace(filepath.Base(strings.ReplaceAll(strings.TrimSpace(filename), "\\", "/")))
	if name == "" || name == "." || name == "/" {
		return "bundle.json"
	}
	return name
}

// localBundleSource 为本地文件生成稳定来源标识：同名文件重新导入覆盖原条目，不重复堆积。
func localBundleSource(filename, manifestID string) string {
	sum := sha1.Sum([]byte(strings.ToLower(localBundleFilename(filename))))
	return localBundleSourcePrefix + hex.EncodeToString(sum[:6]) + ":" + manifestID
}

func normalizeLocalBundleRecords(records []localBundleRecord) []localBundleRecord {
	out := make([]localBundleRecord, 0, len(records))
	seen := make(map[string]bool, len(records))
	for _, rec := range records {
		rec.Source = strings.TrimSpace(rec.Source)
		if !strings.HasPrefix(rec.Source, localBundleSourcePrefix) || seen[rec.Source] {
			continue
		}
		manifest, err := normalizeBundleManifest(rec.Manifest)
		if err != nil {
			continue
		}
		rec.Manifest = manifest
		rec.Filename = localBundleFilename(rec.Filename)
		seen[rec.Source] = true
		out = append(out, rec)
	}
	return out
}

func (s *pluginService) localBundleRecords(ctx context.Context) []localBundleRecord {
	if s.settings == nil {
		return nil
	}
	st, err := s.settings.Get(ctx, localBundlesSettingKey)
	if err != nil || st == nil || strings.TrimSpace(st.Value) == "" {
		return nil
	}
	var records []localBundleRecord
	if err := json.Unmarshal([]byte(st.Value), &records); err != nil {
		slog.Warn("plugin bundle: 本地导入列表损坏，忽略", "err", err)
		return nil
	}
	return normalizeLocalBundleRecords(records)
}

func (s *pluginService) saveLocalBundleRecords(ctx context.Context, records []localBundleRecord) error {
	if s.settings == nil {
		return fmt.Errorf("%w: 当前部署不支持保存导入的插件包", ErrPluginBundleUnavailable)
	}
	body, err := json.Marshal(records)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPluginBundleUnavailable, err)
	}
	if err := s.settings.Set(ctx, localBundlesSettingKey, string(body)); err != nil {
		return fmt.Errorf("%w: 保存本地插件包失败: %v", ErrPluginBundleUnavailable, err)
	}
	return nil
}

func localBundleItemFromRecord(rec localBundleRecord) MarketItem {
	item := bundleMarketItem(rec.Manifest, "imported")
	// 与其他导入包同一命名空间规则：来源哈希 + 清单自报 id，避免不同来源同 id 互相覆盖。
	item.ID = importedBundleID(rec.Source, rec.Manifest.ID)
	item.Imported = true
	item.Source = rec.Source
	item.SourceRemovable = true
	return item
}

// localBundleItems 返回本地导入的插件包条目（最新导入在前）。
func (s *pluginService) localBundleItems(ctx context.Context) []MarketItem {
	records := s.localBundleRecords(ctx)
	if len(records) == 0 {
		return nil
	}
	out := make([]MarketItem, 0, len(records))
	seen := make(map[string]bool, len(records))
	for _, rec := range records {
		item := localBundleItemFromRecord(rec)
		if seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		out = append(out, item)
	}
	return out
}

// ImportLocalBundle 解析并保存一份本地插件包 JSON（bundle.json）；返回与 URL 导入同形态的市场条目。
func (s *pluginService) ImportLocalBundle(ctx context.Context, filename string, raw []byte) (MarketItem, error) {
	if int64(len(raw)) > bundleManifestMaxBytes {
		return MarketItem{}, fmt.Errorf("%w: 插件包文件超过大小上限", ErrPluginBundleInvalid)
	}
	if s.settings == nil {
		return MarketItem{}, fmt.Errorf("%w: 当前部署不支持保存导入的插件包", ErrPluginBundleUnavailable)
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	manifest, err := parseBundleManifestBytes(raw)
	if err != nil {
		return MarketItem{}, err
	}
	filename = localBundleFilename(filename)
	source := localBundleSource(filename, manifest.ID)
	records := s.localBundleRecords(ctx)
	found := false
	for _, rec := range records {
		if rec.Source == source {
			found = true
			break
		}
	}
	if !found && len(records)+len(s.importedBundleURLs(ctx)) >= maxImportedBundles {
		return MarketItem{}, fmt.Errorf("%w: 最多保存 %d 个导入的插件包，请先移除不用的", ErrPluginBundleInvalid, maxImportedBundles)
	}
	rec := localBundleRecord{
		Source:     source,
		Filename:   filename,
		ImportedAt: time.Now().UTC().Format(time.RFC3339),
		Manifest:   manifest,
	}
	// 同一文件重新导入移到列表最前（最新导入在前），并覆盖旧内容。
	next := make([]localBundleRecord, 0, len(records)+1)
	next = append(next, rec)
	for _, old := range records {
		if old.Source == source {
			continue
		}
		next = append(next, old)
	}
	if err := s.saveLocalBundleRecords(ctx, next); err != nil {
		return MarketItem{}, err
	}
	return localBundleItemFromRecord(rec), nil
}

// removeLocalImportedBundle 移除一份本地导入插件包及其已安装记录里的来源标记（保留安装记录快照）。
func (s *pluginService) removeLocalImportedBundle(ctx context.Context, source string) error {
	records := s.localBundleRecords(ctx)
	kept := make([]localBundleRecord, 0, len(records))
	removed := false
	for _, rec := range records {
		if rec.Source == source {
			removed = true
			continue
		}
		kept = append(kept, rec)
	}
	if removed {
		if err := s.saveLocalBundleRecords(ctx, kept); err != nil {
			return err
		}
	}
	if err := s.updateInstalledBundleRecords(ctx, func(records *[]installedBundleRecord) error {
		for i := range *records {
			if (*records)[i].Tier == "imported" && (*records)[i].Source == source {
				(*records)[i].Source = ""
			}
		}
		return nil
	}); err != nil {
		slog.Warn("plugin bundle: 清理本地导入记录的来源失败", "err", err)
	}
	s.importedMu.Lock()
	delete(s.importedCache, source)
	s.importedMu.Unlock()
	return nil
}
