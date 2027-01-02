package service

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
	goldmarkhtml "github.com/yuin/goldmark/renderer/html"

	"krss/backend/internal/config"
	"krss/backend/internal/selfupdate"
	"krss/backend/pkg/logger"
)

const (
	updateChannelStable     = "stable"
	updateChannelDev        = "dev"
	updateChannelSettingKey = "update.channel"

	// updateManifestMaxBytes manifest.json 大小上限。
	updateManifestMaxBytes int64 = 1 << 20

	// 自更新被拦下的原因码（UpdateInfo.BlockedReason）。
	blockedNotManaged      = "not_managed"
	blockedNoManifest      = "no_manifest"
	blockedNoAsset         = "no_asset"
	blockedSchemaTooNew    = "schema_too_new"
	blockedChannelMismatch = "channel_mismatch"
	// blockedProxyUnavailable 请求「使用代理下载」但全局代理未启用或未配置（原因码随 409 返回）。
	blockedProxyUnavailable = "proxy_unavailable"

	// 版本来源（UpdateInfo.VersionSource）。
	versionSourceSeed  = "seed"
	versionSourceSelf  = "self"
	versionSourceLocal = "local"
)

// updateCandidate 一次检查解析出的自更新所需材料（只在服务内部使用，不暴露给前端）。
type updateCandidate struct {
	manifest *selfupdate.Manifest
	// assetURLs arch → 浏览器下载地址（展示用，GitHub 模式下是 browser_download_url）。
	assetURLs map[string]string
	// downloadURLs arch → 安装器实际下载地址。GitHub 模式下优先用 api.github.com 的资产接口
	// （会 302 到 release-assets.githubusercontent.com），不碰国内经常不可达的 github.com；
	// 为空时回退 assetURLs（静态源 / 旧数据）。
	downloadURLs map[string]string
	// etag / lastBody 仅 GitHub API 路径填充：成功后持久化，供下次 If-None-Match 与 304 回放。
	etag     string
	lastBody string
}

// resolveChannel 读 settings 的 update.channel；未设置或非法值时回落到当前构建的通道。
func (s *updateService) resolveChannel(ctx context.Context) string {
	if s.settingsRepo != nil {
		if st, err := s.settingsRepo.Get(ctx, updateChannelSettingKey); err == nil && st != nil {
			switch ch := strings.TrimSpace(st.Value); ch {
			case updateChannelStable, updateChannelDev:
				return ch
			}
		}
	}
	if s.currentChannel == updateChannelDev {
		return updateChannelDev
	}
	return updateChannelStable
}

// SetChannel 切换更新通道：写 settings（update.channel）并清空检查缓存。
func (s *updateService) SetChannel(ctx context.Context, channel string) error {
	channel = strings.TrimSpace(channel)
	if channel != updateChannelStable && channel != updateChannelDev {
		return fmt.Errorf("%w: invalid update channel %q", ErrInvalid, channel)
	}
	if s.settingsRepo == nil {
		return errors.New("update settings repository is not configured")
	}
	if err := s.settingsRepo.Set(ctx, updateChannelSettingKey, channel); err != nil {
		return fmt.Errorf("save update channel: %w", err)
	}
	s.clearCache()
	return nil
}

func (s *updateService) clearCache() {
	s.mu.Lock()
	s.cached = nil
	s.cachedAt = time.Time{}
	s.cachedCandidate = nil
	s.failedErr = nil
	s.failedAt = time.Time{}
	s.failedChannel = ""
	s.mu.Unlock()
}

func (s *updateService) setCachedCandidate(c *updateCandidate) {
	s.mu.Lock()
	s.cachedCandidate = c
	s.mu.Unlock()
}

func (s *updateService) candidateSnapshot() *updateCandidate {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cachedCandidate == nil {
		return nil
	}
	return s.cachedCandidate
}

type forcedProxyContextKey struct{}

// withForcedProxy 在 ctx 上携带「本次内部拉取强制走代理」的地址，仅用于 Apply(UseProxy=true) 的
// manifest / Release 接口拉取；公开 Check 不携带该值，行为保持不变。
func withForcedProxy(ctx context.Context, proxyURL string) context.Context {
	if proxyURL == "" {
		return ctx
	}
	return context.WithValue(ctx, forcedProxyContextKey{}, proxyURL)
}

func forcedProxyFromContext(ctx context.Context) string {
	v, _ := ctx.Value(forcedProxyContextKey{}).(string)
	return v
}

// clientFor 按 ctx 是否携带强制代理选择 HTTP 客户端（与 getURLBytes 同一套口径）；
// 强制代理校验失败直接返回错误，绝不静默退化成直连。
func (s *updateService) clientFor(ctx context.Context) (*http.Client, error) {
	if forcedProxy := forcedProxyFromContext(ctx); forcedProxy != "" {
		if c, err := s.clientFactory.NewHTTPClientWithForcedProxy(ctx, forcedProxy, updateCheckTimeout); err == nil {
			return c, nil
		} else {
			return nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
		}
	}
	return s.clientFactory.NewHTTPClient(ctx, updateCheckTimeout), nil
}

// getURLBytes 请求一个 JSON/文本接口：统一处理状态码、响应上限与超时。
// persistCooldown 仅对 GitHub API 通道（api.github.com 列表 / legacy tag 接口）为 true：
// 403/429 才解析重置时间并写持久化冷却；feed CDN / 静态源 / 非 API 源的偶发 403/429
// 不锁死 API 通道（只走 30s 失败短缓存），避免静态源限流连累 API 回退。
// 状态码 403/429 → ErrUpdateRateLimited；404 → ErrUpdateReleaseNotFound；其它非 200 → ErrUpdateCheckFailed。
func (s *updateService) getURLBytes(ctx context.Context, rawURL, accept string, maxBytes int64, channel string, persistCooldown bool) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", config.KrssUserAgent)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")

	client, err := s.clientFor(ctx)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusForbidden, http.StatusTooManyRequests:
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		resetAt := rateLimitResetAt(resp.Header, s.now())
		if persistCooldown {
			cooldownUntil := resetAt
			if cooldownUntil.IsZero() {
				cooldownUntil = s.now().Add(updateFailureCacheTTL)
			}
			s.stateStore.saveCooldown(channel, cooldownUntil, resetAt)
		}
		return nil, &UpdateRateLimitedError{
			StatusCode: resp.StatusCode,
			Body:       strings.TrimSpace(string(body)),
			ResetAt:    resetAt,
		}
	case http.StatusNotFound:
		return nil, fmt.Errorf("%w: %s", ErrUpdateReleaseNotFound, rawURL)
	default:
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("%w: github status %d: %s", ErrUpdateCheckFailed, resp.StatusCode, strings.TrimSpace(string(body)))
	}

	return s.readLimitedBody(resp, maxBytes)
}

// readLimitedBody 按上限读响应体：先按上限多读 1 字节区分「过大」与「JSON 坏了」。
func (s *updateService) readLimitedBody(resp *http.Response, maxBytes int64) ([]byte, error) {
	if resp.ContentLength > maxBytes {
		return nil, fmt.Errorf("%w: response too large (%d bytes)", ErrUpdateCheckFailed, resp.ContentLength)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read body: %v", ErrUpdateCheckFailed, err)
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("%w: response too large (>%d bytes)", ErrUpdateCheckFailed, maxBytes)
	}
	return raw, nil
}

// fetchAPIList 请求 GitHub API 列表端点：带 If-None-Match 条件请求（304 不占主配额），
// 403/429 解析重置时间并写持久化冷却。返回响应体与 ETag（304 回放时沿用持久化 ETag）。
func (s *updateService) fetchAPIList(ctx context.Context, endpoint, accept, channel string) ([]byte, string, error) {
	st := s.stateStore.channel(channel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", config.KrssUserAgent)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if st.ETag != "" {
		req.Header.Set("If-None-Match", st.ETag)
	}

	client, err := s.clientFor(ctx)
	if err != nil {
		return nil, "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
		body, err := s.readLimitedBody(resp, updateMaxResponseBytes)
		if err != nil {
			return nil, "", err
		}
		return body, strings.TrimSpace(resp.Header.Get("ETag")), nil
	case http.StatusNotModified:
		if st.LastBody == "" {
			// 没有可回放的旧 body（状态文件被清/首启 304）：按普通失败交给上层兜底链。
			return nil, "", fmt.Errorf("%w: 304 without cached body", ErrUpdateCheckFailed)
		}
		return []byte(st.LastBody), st.ETag, nil
	case http.StatusForbidden, http.StatusTooManyRequests:
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		resetAt := rateLimitResetAt(resp.Header, s.now())
		cooldownUntil := resetAt
		if cooldownUntil.IsZero() {
			cooldownUntil = s.now().Add(updateFailureCacheTTL)
		}
		s.stateStore.saveCooldown(channel, cooldownUntil, resetAt)
		return nil, "", &UpdateRateLimitedError{
			StatusCode: resp.StatusCode,
			Body:       strings.TrimSpace(string(body)),
			ResetAt:    resetAt,
		}
	case http.StatusNotFound:
		return nil, "", fmt.Errorf("%w: %s", ErrUpdateReleaseNotFound, endpoint)
	default:
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, "", fmt.Errorf("%w: github status %d: %s", ErrUpdateCheckFailed, resp.StatusCode, strings.TrimSpace(string(body)))
	}
}

// rateLimitResetAt 解析 GitHub 限流响应里的重置时间：
// 次级限流通常给 Retry-After（秒数或 HTTP 日期），主配额给 X-RateLimit-Reset（Unix 秒）。
// 都解析不出来或已经过去时返回零值（前端退回「稍后再试」文案）。
func rateLimitResetAt(h http.Header, now time.Time) time.Time {
	if raw := strings.TrimSpace(h.Get("Retry-After")); raw != "" {
		if secs, err := strconv.Atoi(raw); err == nil {
			if secs > 0 {
				return now.Add(time.Duration(secs) * time.Second)
			}
		} else if t, err := http.ParseTime(raw); err == nil && t.After(now) {
			return t
		}
	}
	if raw := strings.TrimSpace(h.Get("X-RateLimit-Reset")); raw != "" {
		if secs, err := strconv.ParseInt(raw, 10, 64); err == nil && secs > 0 {
			if t := time.Unix(secs, 0); t.After(now) {
				return t
			}
		}
	}
	return time.Time{}
}

// fetchGitHubStable 稳定通道：沿用现有 GitHub Release 列表逻辑，额外从最新一版的
// manifest.json 附件解析自更新信息（老 Release 没有该附件时仍能正常显示「有更新」）。
func (s *updateService) fetchGitHubStable(ctx context.Context) (*UpdateInfo, *updateCandidate, error) {
	// 用列表接口而不是 /releases/latest：详情页要展示「当前版本之后的全部更新」，
	// 一次拿回整张列表，顺带省掉一次出网（GitHub 匿名限流每小时只有 60 次）。
	endpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d", s.apiBase, s.repo, updateMaxReleases)
	// html 媒体类型：GitHub 直接返回渲染好的 body_html，前端不必自己解析 Markdown。
	raw, etag, err := s.fetchAPIList(ctx, endpoint, "application/vnd.github.html+json", updateChannelStable)
	if err != nil {
		return nil, nil, err
	}

	var rels []githubRelease
	if err := json.Unmarshal(raw, &rels); err != nil {
		return nil, nil, fmt.Errorf("%w: decode: %v", ErrUpdateCheckFailed, err)
	}

	// 草稿与预发布不算正式版本：草稿根本不该被外人看到，
	// 预发布版给所有人推「可更新」会把 beta 用户之外的人带到不稳定的版本上。
	published := make([]githubRelease, 0, len(rels))
	for _, rel := range rels {
		if rel.Draft || rel.Prerelease {
			continue
		}
		tag := strings.TrimSpace(rel.TagName)
		if tag == "" {
			continue
		}
		// 版本形态兜底：prerelease 标记缺失/为 false，但 tag 带预发布后缀（-dev / -alpha 等）也不进稳定通道。
		if selfupdate.IsPrerelease(tag) {
			continue
		}
		published = append(published, rel)
	}
	if len(published) == 0 {
		return nil, nil, fmt.Errorf("%w: %s", ErrUpdateReleaseNotFound, s.repo)
	}

	// 列表接口按创建时间倒序，但版本号未必同序（热修版本可能后发却号更小），
	// 显式按版本号排序，保证「最新」真的是最大的那个。
	sort.SliceStable(published, func(i, j int) bool {
		return compareVersions(published[i].TagName, published[j].TagName) > 0
	})

	newer := make([]UpdateRelease, 0, len(published))
	var currentRelease *UpdateRelease
	for _, rel := range published {
		tag := strings.TrimSpace(rel.TagName)
		cmp := compareVersions(tag, s.currentVersion)
		if cmp < 0 {
			continue
		}
		built := toUpdateRelease(rel)
		if cmp == 0 {
			// 与当前版本完全一致的那一版：不进「更新列表」，单独留给详情弹窗
			// 在「已是最新」时展示这版更新了什么。
			cr := built
			currentRelease = &cr
			continue
		}
		newer = append(newer, built)
	}

	latest := published[0]
	latestTag := strings.TrimSpace(latest.TagName)
	latestName := strings.TrimSpace(latest.Name)
	if latestName == "" {
		latestName = latestTag
	}
	info := &UpdateInfo{
		CurrentVersion:   s.currentVersion,
		LatestVersion:    latestTag,
		HasUpdate:        len(newer) > 0,
		ReleaseName:      latestName,
		ReleaseURL:       latest.HTMLURL,
		PublishedAt:      latest.PublishedAt,
		ReleaseNotesHTML: latest.BodyHTML,
		Assets:           toUpdateAssets(latest.Assets),
		Releases:         newer,
		CurrentRelease:   currentRelease,
	}

	// 找最新一版的 manifest.json 附件；缺失/损坏不算检查失败（老 Release 仍可提示「去 GitHub 看」）。
	cand, err := s.candidateFromGitHubRelease(ctx, latest, updateChannelStable)
	if err != nil {
		logger.Warn("update manifest unavailable", "module", "service", "action", "check", "resource", "update", "result", "failed", "error", err)
		cand = nil
	}
	// 即使这版没有 manifest，也要把 API 列表的 ETag/原始 body 持久化，供下次 304 回放。
	if cand == nil {
		cand = &updateCandidate{}
	}
	cand.etag = etag
	cand.lastBody = string(raw)
	s.decorateInfo(ctx, info, updateChannelStable, cand, latestTag)
	return info, cand, nil
}

// devPrereleaseTagRE 版本化开发版 prerelease 的 tag 形态：v1.4.8-dev.45+56e15c1（v 前缀可有可无）。
var devPrereleaseTagRE = regexp.MustCompile(`^v?\d+\.\d+\.\d+-dev\.\d+(\+[0-9A-Za-z.-]+)?$`)

// stableReleaseTagRE 稳定版 tag 形态：v1.5.0（可带构建元数据），排除 sdk/v0.1.8、<plugin>/v0.0.2 等非应用版本标签。
var stableReleaseTagRE = regexp.MustCompile(`^v?\d+\.\d+\.\d+(\+[0-9A-Za-z.-]+)?$`)

// fetchGitHubDev 开发通道：每个开发版是独立 prerelease（tag 为 v<版本>、标题为版号），
// 从 releases 列表里按版本号挑最新的版本化 dev 预发布；同时对最新稳定版做一次比较：
// 稳定版版本号更高时（例如 1.5.0 > 1.5.0-dev.47）改用稳定版作为更新目标，
// 避免稳定版发布后开发版一直停在「已是最新」。列表里没有 dev 预发布时回退到旧版固定 tag develop。
func (s *updateService) fetchGitHubDev(ctx context.Context) (*UpdateInfo, *updateCandidate, error) {
	devRel, stableRel, listEtag, listBody, err := s.latestDevChannelReleases(ctx)
	if err != nil {
		return nil, nil, err
	}

	var legacyRel *githubRelease
	rel := devRel
	if rel == nil {
		// 列表里没有版本化 dev 预发布：保留对旧版固定 tag develop 的回退；
		// 不能因为仓库里有稳定版就直接跳过 legacy，否则过渡期会漏掉 develop 的更新。
		if lr, lerr := s.legacyDevelopRelease(ctx); lerr == nil {
			legacyRel = lr
			rel = lr
			listEtag, listBody = "", ""
		} else if stableRel != nil {
			rel = stableRel
		} else {
			return nil, nil, lerr
		}
	}
	if legacyRel == nil && stableRel != nil && (rel == nil || selfupdate.CompareVersions(stableRel.TagName, rel.TagName) > 0) {
		rel = stableRel
	}

	cand, err := s.candidateFromGitHubRelease(ctx, *rel, updateChannelDev)
	stableManifestUnavailable := false

	if legacyRel != nil && rel == legacyRel {
		// legacy develop 的 manifest 版本可能高于最新稳定版；legacy 候选不可用或低于稳定版时，
		// 若稳定版版本号高于当前开发版，改用稳定版作为更新目标。
		needStable := err != nil || cand == nil || cand.manifest == nil ||
			(stableRel != nil && selfupdate.CompareVersions(stableRel.TagName, cand.manifest.Version) > 0)
		if needStable && stableRel != nil && selfupdate.CompareVersions(stableRel.TagName, s.currentVersion) > 0 {
			if stableCand, serr := s.candidateFromGitHubRelease(ctx, *stableRel, updateChannelDev); serr == nil &&
				stableCand != nil && stableCand.manifest != nil && s.devChannelHasUpdate(stableCand.manifest) {
				rel, cand, err = stableRel, stableCand, nil
			}
		}
	} else if rel == stableRel && devRel != nil && (err != nil || cand == nil || cand.manifest == nil) {
		// 稳定版 manifest 缺失、下载失败或解析/校验失败时退回开发版候选，
		// 不让一次稳定版附件故障把整个开发通道更新检查打失败。
		if devCand, derr := s.candidateFromGitHubRelease(ctx, *devRel, updateChannelDev); derr == nil &&
			devCand != nil && devCand.manifest != nil {
			rel, cand, err = devRel, devCand, nil
			stableManifestUnavailable = true
		} else if err == nil {
			err = derr
		}
	}
	if err != nil {
		return nil, nil, err
	}
	// 即使这版没有 manifest，也要把 API 列表的 ETag/原始 body 持久化，供下次 304 回放。
	if cand == nil {
		cand = &updateCandidate{}
	}
	cand.etag = listEtag
	cand.lastBody = listBody
	if cand.manifest == nil {
		// 列表本身成功：把 API 列表 ETag/body 落盘供下次 304 回放（与 stable 无 manifest 分支同口径），
		// 再返回缺 manifest 的失败，否则下次又得带全量请求打匿名配额。
		s.stateStore.saveListState(updateChannelDev, listEtag, listBody)
		return nil, nil, fmt.Errorf("%w: dev release has no manifest.json", ErrUpdateCheckFailed)
	}
	// dev 预发布版本号可能高于稳定版但构建时间不晚于当前开发版（devHasUpdate 不成立），
	// 此时若稳定版版本号仍高于当前开发版，回退到稳定版，避免更新被更高的 dev 误挡。
	if rel == devRel && !stableManifestUnavailable && !s.devChannelHasUpdate(cand.manifest) &&
		stableRel != nil && selfupdate.CompareVersions(stableRel.TagName, s.currentVersion) > 0 {
		if stableCand, serr := s.candidateFromGitHubRelease(ctx, *stableRel, updateChannelDev); serr == nil &&
			stableCand != nil && stableCand.manifest != nil && s.devChannelHasUpdate(stableCand.manifest) {
			rel, cand = stableRel, stableCand
			cand.etag = listEtag
			cand.lastBody = listBody
		}
	}
	m := cand.manifest
	name := strings.TrimSpace(rel.Name)
	if name == "" {
		name = strings.TrimSpace(rel.TagName)
	}
	if name == "" {
		name = "develop"
	}
	assets := manifestAssetsToUpdateAssets(m, cand.assetURLs)
	notesHTML := notesToHTML(m.Notes)
	info := &UpdateInfo{
		CurrentVersion:   s.currentVersion,
		LatestVersion:    m.Version,
		ReleaseName:      name,
		ReleaseURL:       rel.HTMLURL,
		PublishedAt:      m.BuiltAt,
		ReleaseNotesHTML: notesHTML,
		Assets:           assets,
		Releases:         []UpdateRelease{},
	}
	info.HasUpdate = s.devChannelHasUpdate(m)
	if info.HasUpdate {
		info.Releases = []UpdateRelease{{
			Version:     m.Version,
			Name:        name,
			URL:         rel.HTMLURL,
			PublishedAt: m.BuiltAt,
			NotesHTML:   notesHTML,
			Assets:      assets,
		}}
	}
	s.decorateInfo(ctx, info, updateChannelDev, cand, m.Version)
	return info, cand, nil
}

// latestDevChannelReleases 从 GitHub releases 列表里同时挑出最新的版本化开发版 prerelease
// 与最新稳定版：开发通道需要比较两者版本，稳定版更高时改用稳定版作为更新目标。
// 列表接口 404（老仓库/接口不可用）也按「没有」处理，交给调用方回退固定 tag develop。
func (s *updateService) latestDevChannelReleases(ctx context.Context) (*githubRelease, *githubRelease, string, string, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/releases?per_page=%d", s.apiBase, s.repo, updateMaxReleases)
	raw, etag, err := s.fetchAPIList(ctx, endpoint, "application/vnd.github+json", updateChannelDev)
	if err != nil {
		if errors.Is(err, ErrUpdateReleaseNotFound) {
			return nil, nil, "", "", nil
		}
		return nil, nil, "", "", err
	}
	var rels []githubRelease
	if err := json.Unmarshal(raw, &rels); err != nil {
		return nil, nil, "", "", fmt.Errorf("%w: decode: %v", ErrUpdateCheckFailed, err)
	}
	var dev, stable *githubRelease
	for i := range rels {
		rel := rels[i]
		tag := strings.TrimSpace(rel.TagName)
		if rel.Draft || tag == "" {
			continue
		}
		if rel.Prerelease {
			if !devPrereleaseTagRE.MatchString(tag) {
				continue
			}
			if dev == nil || selfupdate.CompareVersions(tag, dev.TagName) > 0 {
				cp := rel
				dev = &cp
			}
			continue
		}
		// 非 prerelease：只认应用版本形态的正式版（排除 sdk/<版本>、插件 tag 与预发布后缀）。
		if selfupdate.IsPrerelease(tag) || !stableReleaseTagRE.MatchString(tag) {
			continue
		}
		if stable == nil || selfupdate.CompareVersions(tag, stable.TagName) > 0 {
			cp := rel
			stable = &cp
		}
	}
	return dev, stable, etag, string(raw), nil
}

// legacyDevelopRelease 读旧版固定 tag develop 的滚动 prerelease（兼容过渡期）。
func (s *updateService) legacyDevelopRelease(ctx context.Context) (*githubRelease, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/releases/tags/develop", s.apiBase, s.repo)
	raw, err := s.getURLBytes(ctx, endpoint, "application/vnd.github+json", updateMaxResponseBytes, updateChannelDev, true)
	if err != nil {
		return nil, err
	}
	var rel githubRelease
	if err := json.Unmarshal(raw, &rel); err != nil {
		return nil, fmt.Errorf("%w: decode: %v", ErrUpdateCheckFailed, err)
	}
	return &rel, nil
}

// fetchStatic 静态源模式：GET {base}/{channel}/manifest.json，资产在 {base}/{channel}/{name}。
// 本地模拟（python3 -m http.server）与自建镜像源都用这条路径。
// 开发通道同时读取 /dev/manifest.json 与 /stable/manifest.json，版本号更高的那份作为更新目标
// （稳定版发布后 1.5.0 > 1.5.0-dev.x，开发版应能看到稳定版更新）。
func (s *updateService) fetchStatic(ctx context.Context, channel string) (*UpdateInfo, *updateCandidate, error) {
	if channel == updateChannelDev {
		return s.fetchStaticDev(ctx)
	}
	m, manifestURL, cand, err := s.loadStaticManifest(ctx, channel)
	if err != nil {
		return nil, nil, err
	}
	return s.staticUpdateInfo(ctx, channel, m, manifestURL, cand), cand, nil
}

// loadStaticManifest 读取指定通道目录下的 manifest.json 并校验通道一致。
func (s *updateService) loadStaticManifest(ctx context.Context, manifestChannel string) (*selfupdate.Manifest, string, *updateCandidate, error) {
	manifestURL := fmt.Sprintf("%s/%s/manifest.json", s.baseURL, manifestChannel)
	raw, err := s.getURLBytes(ctx, manifestURL, "application/json", updateManifestMaxBytes, manifestChannel, false)
	if err != nil {
		return nil, "", nil, err
	}
	m, err := selfupdate.ParseManifest(raw)
	if err != nil {
		return nil, "", nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	if m.Channel != manifestChannel {
		return nil, "", nil, fmt.Errorf("%w: manifest channel %q != requested %q", ErrUpdateCheckFailed, m.Channel, manifestChannel)
	}
	assetURLs := make(map[string]string, len(m.Assets))
	for _, a := range m.Assets {
		assetURLs[a.Arch] = fmt.Sprintf("%s/%s/%s", s.baseURL, manifestChannel, a.Name)
	}
	return m, manifestURL, &updateCandidate{manifest: m, assetURLs: assetURLs}, nil
}

// fetchStaticDev 开发通道静态源：dev / stable 两份 manifest 都尝试，版本号更高的胜出；
// 稳定版缺失或损坏时仍用 dev manifest，不影响既有开发版检查。
func (s *updateService) fetchStaticDev(ctx context.Context) (*UpdateInfo, *updateCandidate, error) {
	devM, devURL, devCand, devErr := s.loadStaticManifest(ctx, updateChannelDev)
	stableM, stableURL, stableCand, stableErr := s.loadStaticManifest(ctx, updateChannelStable)
	if devErr != nil && stableErr != nil {
		return nil, nil, devErr
	}
	// dev manifest 损坏/不可达且稳定版也不比当前新时，保持报错，别把 dev 源故障静默成「已是最新」。
	if devErr != nil && stableErr == nil && (stableM == nil || selfupdate.CompareVersions(stableM.Version, s.currentVersion) <= 0) {
		return nil, nil, devErr
	}
	m, manifestURL, cand := devM, devURL, devCand
	if stableM != nil && (devM == nil || selfupdate.CompareVersions(stableM.Version, devM.Version) > 0) {
		m, manifestURL, cand = stableM, stableURL, stableCand
	}
	// 版本更高的 dev 预发布未必满足 dev 更新条件（commit 相同或构建时间不更晚）：
	// 选中的是 dev 但判定为无更新时，若稳定版版本号仍高于当前开发版，改选稳定版。
	if m != nil && m.Channel == updateChannelDev && !s.devChannelHasUpdate(m) &&
		stableM != nil && selfupdate.CompareVersions(stableM.Version, s.currentVersion) > 0 {
		m, manifestURL, cand = stableM, stableURL, stableCand
	}
	return s.staticUpdateInfo(ctx, updateChannelDev, m, manifestURL, cand), cand, nil
}

// staticUpdateInfo 由静态源 manifest 组装 UpdateInfo：开发通道用 devChannelHasUpdate
// （稳定版候选比版本号、开发版候选沿用 devHasUpdate），稳定通道比版本号。
func (s *updateService) staticUpdateInfo(ctx context.Context, channel string, m *selfupdate.Manifest, manifestURL string, cand *updateCandidate) *UpdateInfo {
	assets := manifestAssetsToUpdateAssets(m, cand.assetURLs)
	notesHTML := notesToHTML(m.Notes)
	var hasUpdate bool
	if channel == updateChannelDev {
		hasUpdate = s.devChannelHasUpdate(m)
	} else {
		hasUpdate = selfupdate.CompareVersions(m.Version, s.currentVersion) > 0
	}
	release := UpdateRelease{
		Version:     m.Version,
		Name:        m.Version,
		URL:         manifestURL,
		PublishedAt: m.BuiltAt,
		NotesHTML:   notesHTML,
		Assets:      assets,
	}
	info := &UpdateInfo{
		CurrentVersion:   s.currentVersion,
		LatestVersion:    m.Version,
		HasUpdate:        hasUpdate,
		ReleaseName:      m.Version,
		ReleaseURL:       manifestURL,
		PublishedAt:      m.BuiltAt,
		ReleaseNotesHTML: notesHTML,
		Assets:           assets,
		Releases:         []UpdateRelease{},
	}
	if hasUpdate {
		info.Releases = []UpdateRelease{release}
	}
	if selfupdate.CompareVersions(m.Version, s.currentVersion) == 0 {
		cr := release
		info.CurrentRelease = &cr
	}
	s.decorateInfo(ctx, info, channel, cand, m.Version)
	return info
}

// fetchNonAPI feed 与 GitHub API 都失败后的非 API 兜底：不经过 api.github.com，
// 走 github.com/<repo>/releases/latest 的 302 拿最新 tag（stable），或解析 releases.atom
// 找最新 dev 预发布（dev），再从 releases/download/<tag>/manifest.json 取包元数据。
func (s *updateService) fetchNonAPI(ctx context.Context, channel string) (*UpdateInfo, *updateCandidate, error) {
	if channel != updateChannelDev {
		tag, err := s.resolveLatestStableTagNonAPI(ctx)
		if err != nil {
			return nil, nil, err
		}
		return s.fetchNonAPITag(ctx, channel, tag)
	}
	devTag, devErr := s.latestDevPrereleaseFromAtom(ctx)
	stableTag, stableErr := s.resolveLatestStableTagNonAPI(ctx)
	if devErr != nil && stableErr != nil {
		return nil, nil, devErr
	}
	first, second := devTag, stableTag
	if devErr != nil {
		first, second = stableTag, ""
	}
	if stableErr != nil {
		first, second = devTag, ""
	}
	if devErr == nil && stableErr == nil && selfupdate.CompareVersions(stableTag, devTag) > 0 {
		first, second = stableTag, devTag
	}
	info, cand, err := s.fetchNonAPITag(ctx, updateChannelDev, first)
	if err == nil && info.HasUpdate {
		return info, cand, nil
	}
	// 首个目标拉取失败，或版本更高的 dev 预发布不满足 dev 更新条件时，
	// 尝试另一个候选 tag（稳定版版本号高于当前开发版 / 失败时回退 dev 均可）。
	if second != "" && (err != nil || selfupdate.CompareVersions(second, s.currentVersion) > 0) {
		if altInfo, altCand, altErr := s.fetchNonAPITag(ctx, updateChannelDev, second); altErr == nil {
			if altInfo.HasUpdate || err != nil {
				return altInfo, altCand, nil
			}
		}
	}
	if err != nil {
		return nil, nil, err
	}
	return info, cand, nil
}

func (s *updateService) fetchNonAPITag(ctx context.Context, channel, tag string) (*UpdateInfo, *updateCandidate, error) {
	manifestURL := fmt.Sprintf("%s/%s/releases/download/%s/manifest.json", s.nonAPIBase, s.repo, tag)
	// SSRF 兜底：manifest 下载地址先过下载白名单 / scheme 校验，非法地址直接失败，不出网。
	if err := selfupdate.ValidateDownloadURL(manifestURL, s.allowedHosts, s.allowHTTP); err != nil {
		return nil, nil, fmt.Errorf("%w: manifest url: %v", ErrUpdateCheckFailed, err)
	}
	raw, err := s.getURLBytes(ctx, manifestURL, "application/octet-stream", updateManifestMaxBytes, channel, false)
	if err != nil {
		return nil, nil, err
	}
	m, err := selfupdate.ParseManifest(raw)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	if !manifestChannelAccepted(channel, m.Channel) {
		return nil, nil, fmt.Errorf("%w: manifest channel %q does not match %q", ErrUpdateCheckFailed, m.Channel, channel)
	}
	assetURLs := make(map[string]string, len(m.Assets))
	for _, a := range m.Assets {
		assetURLs[a.Arch] = fmt.Sprintf("%s/%s/releases/download/%s/%s", s.nonAPIBase, s.repo, tag, a.Name)
	}
	cand := &updateCandidate{manifest: m, assetURLs: assetURLs, downloadURLs: assetURLs}
	assets := manifestAssetsToUpdateAssets(m, assetURLs)
	notesHTML := notesToHTML(m.Notes)
	releaseURL := fmt.Sprintf("%s/%s/releases/tag/%s", s.nonAPIBase, s.repo, tag)
	hasUpdate := selfupdate.CompareVersions(m.Version, s.currentVersion) > 0
	if channel == updateChannelDev {
		hasUpdate = s.devChannelHasUpdate(m)
	}
	info := &UpdateInfo{
		CurrentVersion:   s.currentVersion,
		LatestVersion:    m.Version,
		HasUpdate:        hasUpdate,
		ReleaseName:      m.Version,
		ReleaseURL:       releaseURL,
		PublishedAt:      m.BuiltAt,
		ReleaseNotesHTML: notesHTML,
		Assets:           assets,
		Releases:         []UpdateRelease{},
	}
	if info.HasUpdate {
		info.Releases = []UpdateRelease{{
			Version:     m.Version,
			Name:        m.Version,
			URL:         releaseURL,
			PublishedAt: m.BuiltAt,
			NotesHTML:   notesHTML,
			Assets:      assets,
		}}
	}
	s.decorateInfo(ctx, info, channel, cand, m.Version)
	return info, cand, nil
}

// resolveLatestStableTagNonAPI 走 github.com/<repo>/releases/latest 的 302 解析最新稳定版 tag。
func (s *updateService) resolveLatestStableTagNonAPI(ctx context.Context) (string, error) {
	latestURL := fmt.Sprintf("%s/%s/releases/latest", s.nonAPIBase, s.repo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestURL, nil)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	req.Header.Set("User-Agent", config.KrssUserAgent)
	client, err := s.clientFor(ctx)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return "", fmt.Errorf("%w: %s", ErrUpdateReleaseNotFound, s.repo)
	}
	if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
		// 非 API web 源（github.com 302 / releases.atom）限流不写持久化冷却：
		// 这是静态源偶发错误，不能锁死 API 通道，避免连累 API 回退。
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", &UpdateRateLimitedError{
			StatusCode: resp.StatusCode,
			Body:       strings.TrimSpace(string(body)),
		}
	}
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("%w: github status %d: %s", ErrUpdateCheckFailed, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	tag := tagFromReleasesURL(resp.Request.URL.String())
	if tag == "" {
		return "", fmt.Errorf("%w: cannot resolve latest tag from %s", ErrUpdateCheckFailed, resp.Request.URL.String())
	}
	return tag, nil
}

// atomEntry / atomLink 是 GitHub releases.atom 的最小解析结构。
type atomEntry struct {
	Title string     `xml:"title"`
	Links []atomLink `xml:"link"`
}

type atomLink struct {
	Rel  string `xml:"rel,attr"`
	Href string `xml:"href,attr"`
}

// latestDevPrereleaseFromAtom 解析 releases.atom，挑符合 dev 预发布 tag 形态的最新一条。
func (s *updateService) latestDevPrereleaseFromAtom(ctx context.Context) (string, error) {
	atomURL := fmt.Sprintf("%s/%s/releases.atom", s.nonAPIBase, s.repo)
	raw, err := s.getURLBytes(ctx, atomURL, "application/atom+xml", updateMaxResponseBytes, updateChannelDev, false)
	if err != nil {
		return "", err
	}
	var feed struct {
		Entries []atomEntry `xml:"entry"`
	}
	if err := xml.Unmarshal(raw, &feed); err != nil {
		return "", fmt.Errorf("%w: decode atom: %v", ErrUpdateCheckFailed, err)
	}
	best := ""
	for _, e := range feed.Entries {
		tag := ""
		for _, l := range e.Links {
			if t := tagFromReleasesURL(l.Href); t != "" {
				tag = t
				break
			}
		}
		if !devPrereleaseTagRE.MatchString(tag) {
			continue
		}
		if best == "" || selfupdate.CompareVersions(tag, best) > 0 {
			best = tag
		}
	}
	if best == "" {
		return "", fmt.Errorf("%w: no dev prerelease in atom", ErrUpdateReleaseNotFound)
	}
	return best, nil
}

// tagFromReleasesURL 从 /owner/repo/releases/tag/<tag> 路径里取 tag；
// 路径段先 URL 解码（atom 里 + 常被编码成 %2B），再用于版本形态匹配。
func tagFromReleasesURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	for i, p := range parts {
		if p == "tag" && i+1 < len(parts) {
			tag, err := url.PathUnescape(parts[i+1])
			if err != nil {
				return ""
			}
			return tag
		}
	}
	return ""
}

// githubAssetDownloadURL 附件在 GitHub API 下的内容地址（Accept: application/octet-stream 时 302 到
// release-assets.githubusercontent.com）。Release 列表里带 id 时优先走它：国内网络经常只有
// api.github.com 可达，github.com 的 browser_download_url 会直接超时。没有 id 的旧数据回退原地址。
func (s *updateService) githubAssetDownloadURL(a githubAsset) string {
	if a.ID > 0 {
		return fmt.Sprintf("%s/repos/%s/releases/assets/%d", s.apiBase, s.repo, a.ID)
	}
	return a.BrowserDownloadURL
}

// persistCooldownForURL 判断下载地址是否属于 API 接口（与 apiBase 同 origin：scheme + hostname + 端口
// 三项全一致）：只有 API origin 上的 403/429 才写持久化冷却；资产无 id 回退到静态源
// （github.com releases/download 等）时，静态源的偶发限流不锁 API 通道，避免连累后续 API 列表请求。
//
// 按 origin 而非仅 hostname 比对：同 hostname 但 scheme/端口不同属于不同源（RFC 6454），
// 例如 http 本地桩 vs https 默认、同 host 显式不同端口。误把非 API 源的限流当成 API 冷却会
// 持久锁死 API 通道，保守口径宁可漏记冷却（只走 30s 失败短缓存），也不把别的源的 429 算到 API 头上。
//
// 端口按 scheme 默认值归一化：https 省略端口等价于 :443、http 等价于 :80，显式写的默认端口
// （https://host:443 / http://host:80）与省略端口归为同一 origin，避免默认端口被误判异源漏记冷却。
func persistCooldownForURL(apiBase, rawURL string) bool {
	api, err := url.Parse(apiBase)
	if err != nil || api.Scheme == "" || api.Hostname() == "" {
		return false
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme == "" || u.Hostname() == "" {
		return false
	}
	if !strings.EqualFold(api.Scheme, u.Scheme) {
		return false
	}
	if !strings.EqualFold(api.Hostname(), u.Hostname()) {
		return false
	}
	return originPort(api) == originPort(u)
}

// originPort 归一化 URL 端口：省略端口时返回 scheme 默认端口（https=443、http=80），
// 与 RFC 6454 同源口径一致；显式写的默认端口与省略端口视为同一端口。
func originPort(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return "443"
	case "http":
		return "80"
	}
	return ""
}

// candidateFromGitHubRelease 从 Release 附件里找 manifest.json 并解析；
// 找不到 manifest 附件返回 (nil, nil)（老 Release 兼容）；附件损坏/通道不符返回错误。
func (s *updateService) candidateFromGitHubRelease(ctx context.Context, rel githubRelease, channel string) (*updateCandidate, error) {
	var manifestAsset *githubAsset
	for i := range rel.Assets {
		if rel.Assets[i].Name == "manifest.json" {
			manifestAsset = &rel.Assets[i]
			break
		}
	}
	if manifestAsset == nil {
		return nil, nil
	}
	manifestURL := s.githubAssetDownloadURL(*manifestAsset)
	if err := selfupdate.ValidateDownloadURL(manifestURL, s.allowedHosts, s.allowHTTP); err != nil {
		return nil, fmt.Errorf("%w: manifest url: %v", ErrUpdateCheckFailed, err)
	}
	// 仅 API host 上的 403/429 写持久化冷却；无 id 回退静态源时不锁 API 通道。
	raw, err := s.getURLBytes(ctx, manifestURL, "application/octet-stream", updateManifestMaxBytes, channel, persistCooldownForURL(s.apiBase, manifestURL))
	if err != nil {
		return nil, err
	}
	m, err := selfupdate.ParseManifest(raw)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpdateCheckFailed, err)
	}
	if !manifestChannelAccepted(channel, m.Channel) {
		return nil, fmt.Errorf("%w: manifest channel %q does not match %q", ErrUpdateCheckFailed, m.Channel, channel)
	}
	urlByName := make(map[string]string, len(rel.Assets))
	downloadURLByName := make(map[string]string, len(rel.Assets))
	for _, a := range rel.Assets {
		urlByName[a.Name] = a.BrowserDownloadURL
		downloadURLByName[a.Name] = s.githubAssetDownloadURL(a)
	}
	assetURLs := make(map[string]string, len(m.Assets))
	downloadURLs := make(map[string]string, len(m.Assets))
	for _, a := range m.Assets {
		if u, ok := urlByName[a.Name]; ok {
			assetURLs[a.Arch] = u
		}
		if u, ok := downloadURLByName[a.Name]; ok {
			downloadURLs[a.Arch] = u
		}
	}
	return &updateCandidate{manifest: m, assetURLs: assetURLs, downloadURLs: downloadURLs}, nil
}

// manifestChannelAccepted 判断 manifest 声明的通道能否用于当前请求通道：
// 同通道直接接受；开发通道额外接受稳定版 manifest —— 稳定版版本号高于当前开发版
// （例如 1.5.0 > 1.5.0-dev.47）时应提示升级到稳定版，而不是只看 dev 预发布。
func manifestChannelAccepted(requested, manifestChannel string) bool {
	if manifestChannel == requested {
		return true
	}
	return requested == updateChannelDev && manifestChannel == updateChannelStable
}

// devHasUpdate 开发通道的更新判定：版本号必须比当前新，且 commit 不同、manifest 构建时间更晚。
// 版本号守卫保证不会把开发通道切到比当前稳定版更旧的构建（不提供降级）。
func (s *updateService) devHasUpdate(m *selfupdate.Manifest) bool {
	if m == nil || m.Commit == "" || m.Commit == s.currentCommit {
		return false
	}
	if selfupdate.CompareVersions(m.Version, s.currentVersion) <= 0 {
		return false
	}
	latest, err := time.Parse(time.RFC3339, m.BuiltAt)
	if err != nil {
		return false
	}
	if s.currentBuiltAt == "" {
		return true
	}
	current, err := time.Parse(time.RFC3339, s.currentBuiltAt)
	if err != nil {
		return true
	}
	return latest.After(current)
}

// devChannelHasUpdate 开发通道对候选 manifest 的判定：
// 稳定版候选只比版本号（稳定版 > 当前开发版即算更新）；开发版候选沿用 devHasUpdate
// （要求 commit 不同且构建时间更晚）。
func (s *updateService) devChannelHasUpdate(m *selfupdate.Manifest) bool {
	if m == nil {
		return false
	}
	if m.Channel == updateChannelStable {
		return selfupdate.CompareVersions(m.Version, s.currentVersion) > 0
	}
	return s.devHasUpdate(m)
}

// decorateInfo 填充通道 / 构建信息 / 目标模板 / 自更新能力与拦截原因 / 版本来源 / 上次结果。
func (s *updateService) decorateInfo(ctx context.Context, info *UpdateInfo, channel string, cand *updateCandidate, targetVersion string) {
	info.Channel = channel
	info.CurrentCommit = s.currentCommit
	info.CurrentBuiltAt = s.currentBuiltAt
	info.CurrentChannel = s.currentChannel

	target := selfupdate.NormalizeVersion(targetVersion)
	if cand != nil && cand.manifest != nil {
		m := cand.manifest
		target = selfupdate.NormalizeVersion(m.Version)
		info.LatestCommit = m.Commit
		info.LatestBuiltAt = m.BuiltAt
		info.TargetSchemaVersion = m.SchemaVersion
	}
	if target == "" {
		target = selfupdate.NormalizeVersion(info.LatestVersion)
	}
	info.TargetVersion = target
	// 不提供降级：目标版本旧于当前版本时不算更新，Apply 会返回 up_to_date；
	// 只给界面一个「当前版本已高于通道最新版，等待新版发布」的提示。
	info.CurrentAheadOfChannel = target != "" &&
		selfupdate.CompareVersions(selfupdate.NormalizeVersion(s.currentVersion), target) > 0

	switch {
	case s.updateMode != "managed":
		info.BlockedReason = blockedNotManaged
	case cand == nil || cand.manifest == nil:
		info.BlockedReason = blockedNoManifest
	default:
		m := cand.manifest
		if !manifestChannelAccepted(channel, m.Channel) {
			info.BlockedReason = blockedChannelMismatch
			break
		}
		asset, ok := m.AssetFor(s.arch)
		if !ok || cand.assetURLs[asset.Arch] == "" {
			info.BlockedReason = blockedNoAsset
			break
		}
		info.AssetAvailable = true
		if localSchema, err := s.localSchemaVersion(ctx); err == nil && m.SchemaVersion < localSchema {
			info.BlockedReason = blockedSchemaTooNew
		}
	}
	info.CanSelfUpdate = info.BlockedReason == ""
	info.VersionSource = s.versionSource()
	info.LastResult = s.lastResult()
}

func (s *updateService) localSchemaVersion(ctx context.Context) (int, error) {
	if s.db == nil {
		return 0, nil
	}
	return selfupdate.UserVersion(ctx, s.db)
}

func (s *updateService) versionSource() string {
	if s.updateMode != "managed" {
		return versionSourceLocal
	}
	if _, err := os.Stat(selfupdate.MarkerPath(s.dataDir)); err == nil {
		return versionSourceSelf
	}
	return versionSourceSeed
}

func (s *updateService) lastResult() *UpdateResult {
	r := selfupdate.ReadResult(s.dataDir)
	if r == nil {
		return nil
	}
	return &UpdateResult{
		Result:    r.Result,
		From:      r.From,
		To:        r.To,
		Reason:    r.Reason,
		Backup:    r.Backup,
		UpdatedAt: r.UpdatedAt,
	}
}

// globalProxyURL 当前已启用的全局代理地址（空串 = 未启用或未配置）。
// 设置服务返回的 GetProxyURL 本身就是裸地址（不含智能档前缀）；「使用代理下载」不读代理模式，
// 直接固定走该地址，从而绕开智能档的直连探测与域记忆。
func (s *updateService) globalProxyURL(ctx context.Context) string {
	if s.proxyProvider == nil {
		return ""
	}
	return strings.TrimSpace(s.proxyProvider.GetProxyURL(ctx))
}

// Apply 开始安装当前通道的最新版本（不提供降级）。
func (s *updateService) Apply(ctx context.Context, opts UpdateApplyOptions) error {
	if s.updateMode != "managed" {
		return ErrUpdateNotManaged
	}
	if s.installer == nil || s.db == nil {
		return fmt.Errorf("%w: installer_not_configured", ErrUpdateBlocked)
	}

	// UseProxy=true：先确认全局代理可用，再让 Apply 内部的 manifest / Release 接口拉取
	// 与后续资产下载都强制走该代理（绕开智能档直连判定）。
	proxyURL := ""
	if opts.UseProxy {
		proxyURL = s.globalProxyURL(ctx)
		if proxyURL == "" {
			// 未启用/未配置代理：明确返回原因码，前端据此提示「先到设置→网络启用全局代理」。
			return fmt.Errorf("%w: %s", ErrUpdateBlocked, blockedProxyUnavailable)
		}
		ctx = withForcedProxy(ctx, proxyURL)
	}

	// 不无条件清缓存：用户刚检查成功才会点「立即更新」，这份结果 10 分钟 TTL 内完全可用，
	// 再强制清一次会额外打一轮 GitHub 匿名接口（配额每小时只有 60 次，容易触发限流）。
	// 切通道时 SetChannel 已经清过缓存；新版本发布后缓存也会按 TTL 自然过期。
	info, err := s.Check(ctx)
	if err != nil {
		return err
	}
	if !info.HasUpdate {
		return fmt.Errorf("%w: up_to_date", ErrUpdateBlocked)
	}
	cand := s.candidateSnapshot()
	if cand == nil || cand.manifest == nil {
		reason := info.BlockedReason
		if reason == "" {
			reason = blockedNoManifest
		}
		return fmt.Errorf("%w: %s", ErrUpdateBlocked, reason)
	}
	target := selfupdate.NormalizeVersion(cand.manifest.Version)
	if selfupdate.CompareVersions(target, s.currentVersion) <= 0 {
		// 只安装比当前更新的版本，任何降级请求都拒绝。
		return fmt.Errorf("%w: up_to_date", ErrUpdateBlocked)
	}
	if info.BlockedReason != "" {
		return fmt.Errorf("%w: %s", ErrUpdateBlocked, info.BlockedReason)
	}
	asset, ok := cand.manifest.AssetFor(s.arch)
	if !ok {
		return fmt.Errorf("%w: %s", ErrUpdateBlocked, blockedNoAsset)
	}
	assetURL := cand.downloadURLs[s.arch]
	if assetURL == "" {
		assetURL = cand.assetURLs[s.arch]
	}
	if assetURL == "" {
		return fmt.Errorf("%w: %s", ErrUpdateBlocked, blockedNoAsset)
	}
	plan := selfupdate.InstallPlan{
		Manifest:      *cand.manifest,
		Asset:         asset,
		AssetURL:      assetURL,
		ForceProxyURL: proxyURL,
	}
	if err := s.installer.Start(plan); err != nil {
		if errors.Is(err, selfupdate.ErrInstallInProgress) {
			return ErrUpdateInProgress
		}
		return fmt.Errorf("%w: %v", ErrUpdateBlocked, err)
	}
	return nil
}

// Cancel 取消正在进行的更新（仅 downloading 阶段有效；进入校验/解包/备份/切换/重启返回 ErrUpdateCancelTooLate）。
func (s *updateService) Cancel(ctx context.Context) error {
	if s.updateMode != "managed" {
		return ErrUpdateNotManaged
	}
	if s.installer == nil {
		return ErrUpdateNotInProgress
	}
	if err := s.installer.Cancel(); err != nil {
		switch {
		case errors.Is(err, selfupdate.ErrInstallNotRunning):
			return ErrUpdateNotInProgress
		case errors.Is(err, selfupdate.ErrCancelTooLate):
			return ErrUpdateCancelTooLate
		default:
			return err
		}
	}
	return nil
}

// Status 返回更新器当前阶段、进度、错误与上次结果。
func (s *updateService) Status(ctx context.Context) (*UpdateStatus, error) {
	st := selfupdate.ReadStatus(s.dataDir)
	out := &UpdateStatus{
		Channel:         s.resolveChannel(ctx),
		State:           st.State,
		Progress:        st.Progress,
		DownloadedBytes: st.DownloadedBytes,
		TotalBytes:      st.TotalBytes,
		TargetVersion:   st.TargetVersion,
		Error:           st.Error,
		UpdatedAt:       st.UpdatedAt,
		LastResult:      s.lastResult(),
		ProxyAvailable:  s.globalProxyURL(ctx) != "",
	}
	if out.State == "" {
		out.State = selfupdate.StateIdle
	}
	return out, nil
}

// manifestAssetsToUpdateAssets 把 manifest 资产转成前端展示结构（URL 按架构解析）。
func manifestAssetsToUpdateAssets(m *selfupdate.Manifest, assetURLs map[string]string) []UpdateAsset {
	assets := make([]UpdateAsset, 0, len(m.Assets))
	for _, a := range m.Assets {
		assets = append(assets, UpdateAsset{
			Name:   a.Name,
			URL:    assetURLs[a.Arch],
			Size:   a.Size,
			Arch:   a.Arch,
			SHA256: a.SHA256,
		})
	}
	return assets
}

// notesToHTML 把 manifest 里的 Markdown 更新说明转成可安全渲染的 HTML。
// 开发版 / 静态更新源没有 GitHub 渲染好的 body_html，需要后端自己把
// `### Fixed`、`- **...**` 这类 Markdown 转成标题、列表与加粗，不能直接转义后原样显示源码。
func notesToHTML(notes string) string {
	notes = strings.TrimSpace(notes)
	if notes == "" {
		return ""
	}
	md := goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithRendererOptions(goldmarkhtml.WithHardWraps()),
	)
	var buf bytes.Buffer
	if err := md.Convert([]byte(notes), &buf); err != nil {
		escaped := html.EscapeString(notes)
		return "<p>" + strings.ReplaceAll(escaped, "\n", "<br>") + "</p>"
	}
	return strings.TrimSpace(buf.String())
}
