package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"

	"golang.org/x/net/html"

	"krss/backend/internal/model"
)

// FavoriteContent 收藏详情按内容形态按需解析出的可加载内容：
// 文章 -> 可读正文 HTML；音乐 -> 可播放音频地址；视频/其他由前端现有视图直接渲染。
type FavoriteContent struct {
	Kind            string  `json:"kind"`
	Content         string  `json:"content,omitempty"`
	AudioURL        string  `json:"audioUrl,omitempty"`
	DurationSeconds float64 `json:"durationSeconds,omitempty"`
	AudioReferer    string  `json:"audioReferer,omitempty"`
}

type favoriteReadability interface {
	FetchReadableFromURL(ctx context.Context, rawURL, cookie string) (string, error)
}

type favoriteAudioResolver interface {
	ResolveAudio(ctx context.Context, feedID int64, rawURL string) (*BilibiliAudioResult, error)
}

// WithReadability 注入正文抓取能力（收藏文章按需加载全文）。
func (s *favoriteService) WithReadability(readability favoriteReadability) *favoriteService {
	s.readability = readability
	return s
}

// WithAudioResolver 注入 B 站音频直链解析（收藏音乐走播客播放器）。
func (s *favoriteService) WithAudioResolver(resolver favoriteAudioResolver) *favoriteService {
	s.audioResolver = resolver
	return s
}

// ResolveContent 按收藏当前内容形态解析详情页要加载的内容。
func (s *favoriteService) ResolveContent(ctx context.Context, favoriteID int64) (FavoriteContent, error) {
	item, err := s.Get(ctx, favoriteID)
	if err != nil {
		return FavoriteContent{}, err
	}
	result := FavoriteContent{Kind: item.Kind}
	switch item.Kind {
	case model.FavoriteKindArticle:
		content, err := s.fetchFavoriteArticle(ctx, item)
		if err != nil {
			return FavoriteContent{}, err
		}
		result.Content = content
	case model.FavoriteKindMusic:
		audioURL, duration, referer := s.resolveFavoriteAudio(ctx, item)
		result.AudioURL = audioURL
		result.DurationSeconds = duration
		result.AudioReferer = referer
	}
	return result, nil
}

func (s *favoriteService) favoriteCookie(ctx context.Context, item model.Favorite) string {
	if s.creds == nil {
		return ""
	}
	return s.creds.GetCookie(ctx, item.Source)
}

func (s *favoriteService) fetchFavoriteArticle(ctx context.Context, item model.Favorite) (string, error) {
	if strings.TrimSpace(item.URL) == "" && strings.TrimSpace(item.Content) == "" {
		return "", errors.New("这条收藏没有原文链接，无法加载正文")
	}
	// 1) 同步时平台接口已经带回正文（知乎收藏/赞同接口会随条目返回 content HTML）。
	if content := strings.TrimSpace(item.Content); content != "" && !looksLikeStructuredJSONContent(content) {
		return content, nil
	}
	// 2) 复用订阅条目里已入库的同链接全文（如 RSSHub 的知乎动态），不必再打一次源站。
	if content := s.findCachedEntryContent(ctx, item); content != "" && !looksLikeStructuredJSONContent(content) {
		return content, nil
	}
	if strings.TrimSpace(item.URL) == "" {
		return "", errors.New("这条收藏没有原文链接，无法加载正文")
	}
	// 3) 知乎优先走 v4 内容接口（带系统 Cookie + 签名，比抓 HTML 稳，回答/文章/想法都能拿到正文 HTML）。
	if content, ok := s.fetchZhihuArticleAPI(ctx, item); ok {
		return content, nil
	}
	// api.zhihu.com 本身是 JSON 接口，抓 HTML 只会把 JSON 当正文渲染，失败就直接走摘要兜底。
	if parsed, parseErr := url.Parse(item.URL); parseErr == nil && strings.EqualFold(parsed.Hostname(), "api.zhihu.com") {
		return "", errors.New("知乎接口未返回正文，请检查登录状态")
	}
	if s.readability == nil {
		return "", errors.New("正文抓取服务不可用")
	}
	content, err := s.readability.FetchReadableFromURL(ctx, item.URL, s.favoriteCookie(ctx, item))
	if err != nil {
		return "", errors.New("加载原文失败: " + err.Error())
	}
	if strings.TrimSpace(content) == "" || looksLikeStructuredJSONContent(content) {
		return "", errors.New("没有提取到可读正文")
	}
	return content, nil
}

// looksLikeStructuredJSONContent 有些 JSON 接口地址会被 readability 当成网页，
// 把整段 JSON 包成正文；这种内容不能当文章渲染，交给前端显示加载失败与摘要兜底。
func looksLikeStructuredJSONContent(content string) bool {
	text := structurlessHTMLText(content)
	if len(text) < 20 {
		return false
	}
	if text[0] != '{' && text[0] != '[' {
		return false
	}
	head := text[:minInt(len(text), 120)]
	return strings.Contains(head, `"`) && (strings.Contains(head, `":`) || strings.Contains(head, `": `))
}

func structurlessHTMLText(content string) string {
	stripped := regexp.MustCompile(`(?s)<[^>]*>`).ReplaceAllString(content, "")
	return strings.TrimSpace(html.UnescapeString(stripped))
}

func (s *favoriteService) findCachedEntryContent(ctx context.Context, item model.Favorite) string {
	if s.repo == nil || strings.TrimSpace(item.URL) == "" && item.Source != model.FavoriteSourceZhihu {
		return ""
	}
	patterns := make([]string, 0, 3)
	if item.Source == model.FavoriteSourceZhihu {
		var meta zhihuFavoriteMeta
		if err := json.Unmarshal([]byte(item.SourceMeta), &meta); err == nil && meta.ContentID != "" {
			id := meta.ContentID.String()
			switch meta.ContentType {
			case "article":
				patterns = append(patterns, "%/p/"+id+"%")
			case "answer":
				patterns = append(patterns, "%/answer/"+id+"%", "%/answers/"+id+"%")
			case "pin":
				patterns = append(patterns, "%/pin/"+id+"%")
			case "question":
				patterns = append(patterns, "%/question/"+id+"%")
			}
		}
	}
	content, err := s.repo.FindCachedEntryContent(ctx, item.URL, patterns)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(content)
}

var (
	zhihuAnswerURLPattern  = regexp.MustCompile(`^/question/\d+/answer/(\d+)`)
	zhihuArticleURLPattern = regexp.MustCompile(`^/p/(\d+)`)
	zhihuPinURLPattern     = regexp.MustCompile(`^/pin/(\d+)`)
)

// zhihuContentAPIPath 把知乎常见内容链接（回答 / 专栏文章 / 想法 / api.zhihu.com 域名）映射到 v4 接口。
func zhihuContentAPIPath(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return ""
	}
	host := strings.ToLower(strings.TrimPrefix(u.Hostname(), "www."))
	pathValue := u.Path
	if host == "api.zhihu.com" {
		segs := strings.Split(strings.Trim(pathValue, "/"), "/")
		if len(segs) >= 2 && segs[1] != "" {
			switch segs[0] {
			case "answers", "articles", "pins":
				return "/api/v4/" + segs[0] + "/" + segs[1]
			}
		}
		return ""
	}
	if host != "zhihu.com" && !strings.HasSuffix(host, ".zhihu.com") {
		return ""
	}
	if m := zhihuAnswerURLPattern.FindStringSubmatch(pathValue); len(m) == 2 {
		return "/api/v4/answers/" + m[1]
	}
	if m := zhihuArticleURLPattern.FindStringSubmatch(pathValue); len(m) == 2 {
		return "/api/v4/articles/" + m[1]
	}
	if m := zhihuPinURLPattern.FindStringSubmatch(pathValue); len(m) == 2 {
		return "/api/v4/pins/" + m[1]
	}
	return ""
}

func (s *favoriteService) fetchZhihuArticleAPI(ctx context.Context, item model.Favorite) (string, bool) {
	apiPath := zhihuContentAPIPath(item.URL)
	if apiPath == "" {
		return "", false
	}
	adapter := NewZhihuFavoriteAdapter("")
	fullURL := adapter.baseURL + apiPath + "?include=content,content_html,excerpt"
	body, status, err := adapter.do(ctx, s.httpClient(ctx), http.MethodGet, fullURL, s.favoriteCookie(ctx, item), nil)
	if err != nil || status < 200 || status >= 300 {
		return "", false
	}
	var resp struct {
		Content     string `json:"content"`
		ContentHTML string `json:"content_html"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return "", false
	}
	content := strings.TrimSpace(resp.Content)
	if content == "" {
		content = strings.TrimSpace(resp.ContentHTML)
	}
	if content == "" {
		return "", false
	}
	return content, true
}

// resolveFavoriteAudio 找到可直接播放的音频地址：
// 1) 链接本身就是音频文件；2) B 站链接用系统 Cookie 换 DASH 音频直链；3) 从页面 og:audio / <audio> 里找。
func (s *favoriteService) resolveFavoriteAudio(ctx context.Context, item model.Favorite) (audioURL string, duration float64, referer string) {
	rawURL := strings.TrimSpace(item.URL)
	if rawURL == "" {
		return "", 0, ""
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return "", 0, ""
	}
	if isDirectAudioURL(u) {
		return rawURL, 0, rawURL
	}
	host := strings.ToLower(strings.TrimPrefix(u.Hostname(), "www."))
	if host == "bilibili.com" || strings.HasSuffix(host, ".bilibili.com") || host == "b23.tv" {
		if s.audioResolver != nil {
			if res, err := s.audioResolver.ResolveAudio(ctx, 0, rawURL); err == nil && res != nil && res.URL != "" {
				return res.URL, res.DurationSeconds, "https://www.bilibili.com/"
			}
		}
	}
	if fromHTML := s.discoverAudioFromHTML(ctx, item, u); fromHTML != "" {
		return fromHTML, 0, rawURL
	}
	return "", 0, ""
}

func isDirectAudioURL(u *url.URL) bool {
	switch strings.ToLower(path.Ext(u.Path)) {
	case ".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".flac":
		return true
	default:
		return false
	}
}

func (s *favoriteService) discoverAudioFromHTML(ctx context.Context, item model.Favorite, pageURL *url.URL) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.URL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	if cookie := s.favoriteCookie(ctx, item); cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	resp, err := s.httpClient(ctx).Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ""
	}
	return extractAudioURLFromHTML(io.LimitReader(resp.Body, 2<<20), pageURL)
}

// extractAudioURLFromHTML 从页面里找 og:audio / twitter:player:stream / <audio> / <source> / enclosure。
func extractAudioURLFromHTML(r io.Reader, base *url.URL) string {
	tokenizer := html.NewTokenizer(r)
	found := ""
	resolve := func(raw string) string {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return ""
		}
		parsed, err := base.Parse(raw)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return ""
		}
		return parsed.String()
	}
	for {
		tt := tokenizer.Next()
		switch tt {
		case html.ErrorToken:
			return found
		case html.StartTagToken, html.SelfClosingTagToken:
			name, hasAttr := tokenizer.TagName()
			if !hasAttr {
				continue
			}
			attrs := map[string]string{}
			for {
				k, v, more := tokenizer.TagAttr()
				attrs[strings.ToLower(string(k))] = string(v)
				if !more {
					break
				}
			}
			switch strings.ToLower(string(name)) {
			case "meta":
				prop := strings.ToLower(attrs["property"])
				if prop == "" {
					prop = strings.ToLower(attrs["name"])
				}
				if (prop == "og:audio" || prop == "og:audio:url" || prop == "og:audio:secure_url" || prop == "twitter:player:stream") && attrs["content"] != "" {
					return resolve(attrs["content"])
				}
			case "audio", "source":
				if src := attrs["src"]; src != "" {
					return resolve(src)
				}
			case "link":
				if strings.Contains(strings.ToLower(attrs["rel"]), "enclosure") && attrs["href"] != "" {
					return resolve(attrs["href"])
				}
			}
		}
	}
}
