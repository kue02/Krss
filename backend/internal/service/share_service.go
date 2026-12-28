//go:generate mockgen -source=$GOFILE -destination=mock/$GOFILE -package=mock
package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/kue02/krss/sdk/model"

	"krss/backend/internal/repository"
)

// 分享链接公开解析阶段的哨兵错误：handler 按它映射 404 / 410 / 404（网页被关）。
var (
	// ErrShareNotFound token 不存在（或已被撤销）。
	ErrShareNotFound = errors.New("share link not found")
	// ErrShareExpired 链接已过有效期。
	ErrShareExpired = errors.New("share link expired")
	// ErrShareWebDisabled 网页版只读页被关掉（仅 HTML 页用；JSON / Atom 不受影响）。
	ErrShareWebDisabled = errors.New("share web page disabled")
	// ErrShareTargetMissing 被分享的视图 / 文件夹 / 订阅已被删除。
	ErrShareTargetMissing = errors.New("share target missing")
	// ErrShareRecommendUnavailable 推荐服务未装配；recommended 公开视图暂时不可用，
	// 不再兜底空列表（handler 映射 503）。管理端接口不经过该路径。
	ErrShareRecommendUnavailable = errors.New("recommend service unavailable")
)

// 公开条目列表的默认与上限（与界面列表口径一致，这里只收口分页）。
const (
	ShareDefaultLimit = 50
	ShareMaxLimit     = 100
	// ShareFeedsMaxCount 一条 feeds 分享最多挂多少个订阅。
	ShareFeedsMaxCount = 100
)

// CreateShareInput 新建分享链接的入参（service 层自有形状，不暴露仓储模型）。
type CreateShareInput struct {
	TargetType string
	TargetID   int64
	// TargetKey 内置内容视图 key（target_type=view 时必填）。
	TargetKey string
	// FeedIDs 目标订阅 id（target_type=feeds 时必填）。
	FeedIDs    []int64
	WebEnabled bool
	ExpiresAt  *time.Time
}

// ShareLinkSummary 管理列表 / 公开解析共用的链接摘要：带上实时查出来的目标名与状态。
type ShareLinkSummary struct {
	model.ShareLink
	// TargetName 目标名（视图名 / 文件夹名 / 订阅标题拼接）；目标已删时为空。
	TargetName string
	// TargetMissing 目标（视图 / 文件夹 / 订阅）已被删除。
	TargetMissing bool
	// Expired 是否已过有效期。
	Expired bool
}

// ShareEntry 对外暴露的条目：只带公开字段，FeedTitle 由订阅补齐。
type ShareEntry struct {
	Entry     model.Entry
	FeedTitle string
}

// ShareEntries 一个分享链接当前的条目列表。
type ShareEntries struct {
	Summary ShareLinkSummary
	Entries []ShareEntry
}

// ShareService 只读分享链接（issue #26）。
type ShareService interface {
	// Create 校验目标存在且类型匹配，生成随机 token 落库。
	Create(ctx context.Context, input CreateShareInput) (ShareLinkSummary, error)
	// List 全部链接，附实时目标名与缺失 / 过期状态。
	List(ctx context.Context) ([]ShareLinkSummary, error)
	// Delete 撤销链接（删行，token 永久失效）。
	Delete(ctx context.Context, id int64) error
	// ResolvePublic 公开解析（含网页开关判定，仅 HTML 页用）。
	ResolvePublic(ctx context.Context, token string) (ShareLinkSummary, error)
	// Entries 按目标实时取条目（与界面同口径）；不判 web_enabled。
	Entries(ctx context.Context, token string, limit int) (ShareEntries, error)
}

type shareService struct {
	shareRepo repository.ShareLinkRepository
	entries   EntryService
	filters   repository.FilterRepository
	folders   repository.FolderRepository
	feeds     repository.FeedRepository
	recommend RecommendService
	now       func() time.Time
}

// NewShareService 装配分享服务。recommend 为 nil 时，recommended 公开视图返回
// ErrShareRecommendUnavailable（不再兜底空列表）；now 可注入时钟（测试用），nil 回落 time.Now。
func NewShareService(
	shareRepo repository.ShareLinkRepository,
	entries EntryService,
	filters repository.FilterRepository,
	folders repository.FolderRepository,
	feeds repository.FeedRepository,
	recommend RecommendService,
	now func() time.Time,
) ShareService {
	if now == nil {
		now = time.Now
	}
	return &shareService{
		shareRepo: shareRepo,
		entries:   entries,
		filters:   filters,
		folders:   folders,
		feeds:     feeds,
		recommend: recommend,
		now:       now,
	}
}

func (s *shareService) Create(ctx context.Context, input CreateShareInput) (ShareLinkSummary, error) {
	if input.ExpiresAt != nil && !input.ExpiresAt.After(s.now()) {
		return ShareLinkSummary{}, fmt.Errorf("%w: expiry must be in the future", ErrInvalid)
	}

	link := model.ShareLink{
		TargetType: strings.TrimSpace(input.TargetType),
		WebEnabled: input.WebEnabled,
		ExpiresAt:  input.ExpiresAt,
	}

	switch link.TargetType {
	case model.ShareTargetView:
		link.TargetKey = strings.TrimSpace(input.TargetKey)
		if _, ok := model.ShareViewKeyNames[link.TargetKey]; !ok {
			return ShareLinkSummary{}, fmt.Errorf("%w: invalid view key %q", ErrInvalid, link.TargetKey)
		}
	case model.ShareTargetFolder:
		if input.TargetID <= 0 {
			return ShareLinkSummary{}, fmt.Errorf("%w: folder target id required", ErrInvalid)
		}
		link.TargetID = input.TargetID
	case model.ShareTargetSmartFolder:
		if input.TargetID <= 0 {
			return ShareLinkSummary{}, fmt.Errorf("%w: smart folder target id required", ErrInvalid)
		}
		link.TargetID = input.TargetID
	case model.ShareTargetFeeds:
		ids, err := normalizeFeedIDs(input.FeedIDs)
		if err != nil {
			return ShareLinkSummary{}, err
		}
		link.FeedIDs = ids
		// 订阅存在性：缺失的 id 带明确信息返回 404。
		existing, err := s.feeds.GetByIDs(ctx, ids)
		if err != nil {
			return ShareLinkSummary{}, err
		}
		found := make(map[int64]struct{}, len(existing))
		for _, feed := range existing {
			found[feed.ID] = struct{}{}
		}
		for _, id := range ids {
			if _, ok := found[id]; !ok {
				return ShareLinkSummary{}, fmt.Errorf("%w: 订阅 %d 不存在", ErrNotFound, id)
			}
		}
	default:
		return ShareLinkSummary{}, fmt.Errorf("%w: target type must be view, folder, smart_folder or feeds", ErrInvalid)
	}

	name, missing, err := s.resolveTargetName(ctx, link)
	if err != nil {
		return ShareLinkSummary{}, err
	}
	if missing {
		return ShareLinkSummary{}, fmt.Errorf("%w: target not found", ErrNotFound)
	}

	// token：crypto/rand 24 字节 → base64 RawURL（32 字符）；唯一冲突重试。
	var saved model.ShareLink
	for attempt := 0; attempt < 5; attempt++ {
		var token string
		token, err = newShareToken()
		if err != nil {
			return ShareLinkSummary{}, err
		}
		link.Token = token
		saved, err = s.shareRepo.Create(ctx, link)
		if err == nil {
			return ShareLinkSummary{
				ShareLink:  saved,
				TargetName: name,
			}, nil
		}
		// UNIQUE 冲突（24 字节随机下概率极低）→ 换 token 重试；其余错误直接返回。
		if !isUniqueViolation(err) {
			return ShareLinkSummary{}, err
		}
	}
	return ShareLinkSummary{}, fmt.Errorf("share token generation failed")
}

func (s *shareService) List(ctx context.Context) ([]ShareLinkSummary, error) {
	links, err := s.shareRepo.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ShareLinkSummary, 0, len(links))
	for _, link := range links {
		out = append(out, s.toSummary(ctx, link))
	}
	return out, nil
}

func (s *shareService) Delete(ctx context.Context, id int64) error {
	err := s.shareRepo.Delete(ctx, id)
	if errors.Is(err, repository.ErrNotFound) {
		return ErrNotFound
	}
	return err
}

func (s *shareService) ResolvePublic(ctx context.Context, token string) (ShareLinkSummary, error) {
	summary, err := s.resolve(ctx, token)
	if err != nil {
		return ShareLinkSummary{}, err
	}
	if summary.TargetMissing {
		return ShareLinkSummary{}, ErrShareTargetMissing
	}
	if !summary.WebEnabled {
		return summary, ErrShareWebDisabled
	}
	return summary, nil
}

func (s *shareService) Entries(ctx context.Context, token string, limit int) (ShareEntries, error) {
	summary, err := s.resolve(ctx, token)
	if err != nil {
		return ShareEntries{}, err
	}
	if summary.TargetMissing {
		return ShareEntries{}, ErrShareTargetMissing
	}

	if limit <= 0 {
		limit = ShareDefaultLimit
	}
	if limit > ShareMaxLimit {
		limit = ShareMaxLimit
	}

	var entries []model.Entry
	switch summary.TargetType {
	case model.ShareTargetView:
		entries, err = s.entriesByView(ctx, summary.TargetKey, limit)
	case model.ShareTargetFolder:
		folderID := summary.TargetID
		entries, err = s.entries.List(ctx, EntryListParams{FolderID: &folderID, Limit: limit})
	case model.ShareTargetSmartFolder:
		viewID := summary.TargetID
		entries, err = s.entries.List(ctx, EntryListParams{ViewID: &viewID, Limit: limit})
	case model.ShareTargetFeeds:
		entries, err = s.listFeedEntries(ctx, summary.FeedIDs, limit)
	default:
		return ShareEntries{}, ErrShareTargetMissing
	}
	if err != nil {
		return ShareEntries{}, err
	}

	out := make([]ShareEntry, 0, len(entries))
	for _, entry := range entries {
		feedTitle := ""
		if entry.FeedID > 0 {
			if feed, err := s.feeds.GetByID(ctx, entry.FeedID); err == nil {
				feedTitle = feed.Title
			}
		}
		out = append(out, ShareEntry{Entry: entry, FeedTitle: feedTitle})
	}
	return ShareEntries{Summary: summary, Entries: out}, nil
}

// entriesByView 内置内容视图取条目：recommended 走推荐服务，其余按内容类型取列表。
func (s *shareService) entriesByView(ctx context.Context, key string, limit int) ([]model.Entry, error) {
	if key == model.ShareViewKeyRecommended {
		if s.recommend == nil {
			// 依赖未装配（老装配路径 / 测试替身缺省）：明确返回不可用错误，不兜底空列表。
			return nil, ErrShareRecommendUnavailable
		}
		result, err := s.recommend.ListRecommended(ctx, limit, 0, RecommendQuery{})
		if err != nil {
			return nil, err
		}
		return result.Entries, nil
	}
	contentType := key
	return s.entries.List(ctx, EntryListParams{ContentType: &contentType, Limit: limit})
}

// listFeedEntries 合并多个订阅的条目：逐订阅取列表 → 按 entry id 去重 → publishedAt 倒序
// （同刻 id 倒序；nil 时间排最后）→ 截断 limit。
func (s *shareService) listFeedEntries(ctx context.Context, feedIDs []int64, limit int) ([]model.Entry, error) {
	seen := make(map[int64]struct{})
	merged := make([]model.Entry, 0)
	for _, id := range feedIDs {
		list, err := s.entries.List(ctx, EntryListParams{FeedID: &id, Limit: limit})
		if errors.Is(err, ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
			// 订阅被删：跳过缺失订阅，剩余订阅照常合并（全部缺失时调用方已按 TargetMissing 处理）。
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range list {
			if _, ok := seen[entry.ID]; ok {
				continue
			}
			seen[entry.ID] = struct{}{}
			merged = append(merged, entry)
		}
	}
	sort.SliceStable(merged, func(i, j int) bool {
		pi, pj := merged[i].PublishedAt, merged[j].PublishedAt
		switch {
		case pi == nil && pj == nil:
			return merged[i].ID > merged[j].ID
		case pi == nil:
			return false
		case pj == nil:
			return true
		case !pi.Equal(*pj):
			return pi.After(*pj)
		default:
			return merged[i].ID > merged[j].ID
		}
	})
	if len(merged) > limit {
		merged = merged[:limit]
	}
	return merged, nil
}

// resolve 取链接并补目标名 / 缺失 / 过期状态；不判网页开关。
func (s *shareService) resolve(ctx context.Context, token string) (ShareLinkSummary, error) {
	link, err := s.shareRepo.GetByToken(ctx, token)
	if errors.Is(err, repository.ErrNotFound) {
		return ShareLinkSummary{}, ErrShareNotFound
	}
	if err != nil {
		return ShareLinkSummary{}, err
	}
	summary := s.toSummary(ctx, link)
	if summary.Expired {
		return summary, ErrShareExpired
	}
	return summary, nil
}

// toSummary 补实时目标名与状态；目标删除不报错，只标 TargetMissing。
func (s *shareService) toSummary(ctx context.Context, link model.ShareLink) ShareLinkSummary {
	name, missing, err := s.resolveTargetName(ctx, link)
	if err != nil {
		missing = true
	}
	expired := link.ExpiresAt != nil && !s.now().Before(*link.ExpiresAt)
	return ShareLinkSummary{
		ShareLink:     link,
		TargetName:    name,
		TargetMissing: missing,
		Expired:       expired,
	}
}

// resolveTargetName 按目标类型取名字；目标不存在返回 ( "", true, nil )。
func (s *shareService) resolveTargetName(ctx context.Context, link model.ShareLink) (string, bool, error) {
	switch link.TargetType {
	case model.ShareTargetView:
		name, ok := model.ShareViewKeyNames[link.TargetKey]
		if !ok {
			return "", true, nil
		}
		return name, false, nil
	case model.ShareTargetFolder:
		folder, err := s.folders.GetByID(ctx, link.TargetID)
		if errors.Is(err, sql.ErrNoRows) {
			return "", true, nil
		}
		if err != nil {
			return "", false, err
		}
		return folder.Name, false, nil
	case model.ShareTargetSmartFolder:
		filter, err := s.filters.GetByID(ctx, link.TargetID)
		if errors.Is(err, sql.ErrNoRows) {
			return "", true, nil
		}
		if err != nil {
			return "", false, err
		}
		if filter.Kind != model.FilterKindView {
			return "", true, nil
		}
		return filter.Name, false, nil
	case model.ShareTargetFeeds:
		existing, err := s.feeds.GetByIDs(ctx, link.FeedIDs)
		if err != nil {
			return "", false, err
		}
		if len(existing) == 0 {
			return "", true, nil
		}
		byID := make(map[int64]string, len(existing))
		for _, feed := range existing {
			byID[feed.ID] = feed.Title
		}
		titles := make([]string, 0, len(existing))
		for _, id := range link.FeedIDs {
			if title, ok := byID[id]; ok {
				titles = append(titles, title)
			}
		}
		if len(titles) == 0 {
			return "", true, nil
		}
		if len(titles) <= 3 {
			return strings.Join(titles, "、"), false, nil
		}
		return titles[0] + "、" + titles[1] + fmt.Sprintf(" 等 %d 个订阅", len(titles)), false, nil
	}
	return "", true, nil
}

// normalizeFeedIDs 去重、过滤非法 id；空列表 / 超限返回 ErrInvalid。
func normalizeFeedIDs(ids []int64) ([]int64, error) {
	seen := make(map[int64]struct{})
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if id <= 0 {
			return nil, fmt.Errorf("%w: feed id must be positive", ErrInvalid)
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: feeds target requires at least one feed", ErrInvalid)
	}
	if len(out) > ShareFeedsMaxCount {
		return nil, fmt.Errorf("%w: feeds target exceeds %d feeds", ErrInvalid, ShareFeedsMaxCount)
	}
	return out, nil
}

// isUniqueViolation 识别 modernc.org/sqlite 的 UNIQUE 冲突（仓储层未包错误码）。
func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

// newShareToken 24 字节随机数 → base64 RawURL（32 字符，URL 段安全字符）。
func newShareToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}
