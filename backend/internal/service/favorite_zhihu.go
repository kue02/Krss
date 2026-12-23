package service

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"krss/backend/internal/model"
)

type zhihuFavoriteAdapter struct {
	baseURL        string
	collectionsCap int
	pagesPerCap    int
}

func NewZhihuFavoriteAdapter(baseURL string) *zhihuFavoriteAdapter {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = "https://www.zhihu.com"
	}
	return &zhihuFavoriteAdapter{
		baseURL:        strings.TrimRight(baseURL, "/"),
		collectionsCap: 100,
		pagesPerCap:    25, // 每个收藏夹最多 500 条
	}
}

func (a *zhihuFavoriteAdapter) ID() string   { return model.FavoriteSourceZhihu }
func (a *zhihuFavoriteAdapter) Name() string { return "知乎" }

func (a *zhihuFavoriteAdapter) do(ctx context.Context, client *http.Client, method, fullURL, cookie string, body io.Reader) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, method, fullURL, body)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", favoriteUserAgent)
	req.Header.Set("Referer", "https://www.zhihu.com/")
	req.Header.Set("Origin", "https://www.zhihu.com")
	req.Header.Set("Accept", "application/json, text/plain, */*")
	req.Header.Set("x-requested-with", "fetch")
	req.Header.Set("x-zse-93", zhihuZSE93)
	req.Header.Set("x-zse-96", zhihuCreateZSE96(fullURL, extractCookieValue(cookie, "d_c0")))
	if xsrf := extractCookieValue(cookie, "_xsrf"); xsrf != "" {
		req.Header.Set("x-xsrftoken", xsrf)
	}
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	data, err := readJSONBody(resp)
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return data, resp.StatusCode, nil
}

func zhihuCheckAuth(status int, body []byte) error {
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return fmt.Errorf("%w: 知乎 Cookie 未登录或已过期", ErrFavoriteLoginRequired)
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("知乎接口返回 HTTP %d: %s", status, strings.TrimSpace(string(body[:minInt(len(body), 160)])))
	}
	return nil
}

type zhihuCollection struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	ItemCount int    `json:"item_count"`
}

type zhihuPaging struct {
	IsEnd bool `json:"is_end"`
}

type zhihuMe struct {
	// 知乎 /api/v4/me 的 id 现在是 32 位十六进制字符串（如 e8002099...），
	// 老接口/测试里可能是数字；用 RawMessage 两种都吃得下，否则整段 Unmarshal 失败
	// 会被误判成「无法读取知乎账号信息，请重新登录」。
	ID       json.RawMessage `json:"id"`
	URLToken string          `json:"url_token"`
	Name     string          `json:"name"`
}

// zhihuMeID 把 id 统一成字符串（字符串去引号，数字去空白；空值返回空串）。
func zhihuMeID(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var asString string
	if err := json.Unmarshal(raw, &asString); err == nil {
		return strings.TrimSpace(asString)
	}
	return trimmed
}

func (a *zhihuFavoriteAdapter) fetchCollections(ctx context.Context, client *http.Client, cookie, urlToken string) ([]zhihuCollection, bool, error) {
	// /people/{token}/collections 是「我创建的收藏夹」；少数账号没有 url_token 时退回 /collections。
	endpoints := []string{
		fmt.Sprintf("%s/api/v4/people/%s/collections", a.baseURL, url.PathEscape(urlToken)),
		fmt.Sprintf("%s/api/v4/collections", a.baseURL),
	}
	var lastErr error
	for _, endpoint := range endpoints {
		collections := make([]zhihuCollection, 0)
		truncated := false
		ok := true
		for offset := 0; offset < a.collectionsCap*20; offset += 20 {
			fullURL := endpoint + "?offset=" + strconv.Itoa(offset) + "&limit=20"
			body, status, err := a.do(ctx, client, http.MethodGet, fullURL, cookie, nil)
			if err != nil {
				return nil, false, fmt.Errorf("获取知乎收藏夹失败: %w", err)
			}
			if err := zhihuCheckAuth(status, body); err != nil {
				// 401/403 直接冒泡；其它状态码换下一个端点试一次
				if strings.Contains(err.Error(), ErrFavoriteLoginRequired.Error()) {
					return nil, false, err
				}
				lastErr = err
				ok = false
				break
			}
			var resp struct {
				Data   []zhihuCollection `json:"data"`
				Paging zhihuPaging       `json:"paging"`
			}
			if err := json.Unmarshal(body, &resp); err != nil {
				lastErr = fmt.Errorf("解析知乎收藏夹失败: %w", err)
				ok = false
				break
			}
			collections = append(collections, resp.Data...)
			if resp.Paging.IsEnd || len(resp.Data) == 0 {
				break
			}
			if len(collections) >= a.collectionsCap {
				if len(collections) > a.collectionsCap {
					collections = collections[:a.collectionsCap]
				}
				truncated = true
				break
			}
		}
		if ok {
			return collections, truncated, nil
		}
	}
	return nil, false, lastErr
}

type zhihuMeResponse struct {
	Data zhihuMe `json:"data"`
}
type zhihuContent struct {
	Type        string `json:"type"`
	ID          int64  `json:"id"`
	Title       string `json:"title"`
	URL         string `json:"url"`
	Excerpt     string `json:"excerpt"`
	Thumbnail   string `json:"thumbnail"`
	ImageURL    string `json:"image_url"`
	CreatedTime int64  `json:"created_time"`
	UpdatedTime int64  `json:"updated_time"`
	Question    struct {
		ID    int64  `json:"id"`
		Title string `json:"title"`
	} `json:"question"`
	Author struct {
		Name      string `json:"name"`
		URLToken  string `json:"url_token"`
		AvatarURL string `json:"avatar_url"`
	} `json:"author"`
}

type zhihuCollectionItem struct {
	ID          int64        `json:"id"`
	CreatedTime int64        `json:"created_time"`
	UpdatedTime int64        `json:"updated_time"`
	Content     zhihuContent `json:"content"`
}

type zhihuFavoriteMeta struct {
	CollectionID int64  `json:"collectionId"`
	ContentType  string `json:"contentType"`
	ContentID    int64  `json:"contentId"`
}

var zhihuTagPattern = regexp.MustCompile(`<[^>]+>`)

func stripZhihuExcerpt(raw string) string {
	text := zhihuTagPattern.ReplaceAllString(raw, "")
	text = html.UnescapeString(text)
	text = strings.Join(strings.Fields(text), " ")
	return strings.TrimSpace(text)
}

func zhihuItemURL(content zhihuContent) string {
	raw := strings.TrimSpace(content.URL)
	if raw != "" {
		if strings.HasPrefix(raw, "//") {
			return "https:" + raw
		}
		if strings.HasPrefix(raw, "/") {
			return "https://www.zhihu.com" + raw
		}
		if strings.HasPrefix(raw, "http://") || strings.HasPrefix(raw, "https://") {
			return raw
		}
		return "https://www.zhihu.com/" + raw
	}
	switch content.Type {
	case "answer":
		if content.Question.ID > 0 && content.ID > 0 {
			return fmt.Sprintf("https://www.zhihu.com/question/%d/answer/%d", content.Question.ID, content.ID)
		}
	case "article":
		return fmt.Sprintf("https://zhuanlan.zhihu.com/p/%d", content.ID)
	case "pin":
		return fmt.Sprintf("https://www.zhihu.com/pin/%d", content.ID)
	case "question":
		return fmt.Sprintf("https://www.zhihu.com/question/%d", content.ID)
	}
	return "https://www.zhihu.com/"
}

func zhihuItemTitle(content zhihuContent, excerpt string) string {
	if t := strings.TrimSpace(content.Title); t != "" {
		return t
	}
	if t := strings.TrimSpace(content.Question.Title); t != "" {
		if content.Type == "answer" && content.Author.Name != "" {
			return t + " · " + content.Author.Name
		}
		return t
	}
	if excerpt != "" {
		runes := []rune(excerpt)
		if len(runes) > 60 {
			runes = runes[:60]
		}
		return string(runes)
	}
	return "知乎收藏"
}

func (a *zhihuFavoriteAdapter) Fetch(ctx context.Context, client *http.Client, cookie string) ([]model.Favorite, bool, error) {
	// 1) 我是谁（拿 url_token）
	meURL := a.baseURL + "/api/v4/me"
	body, status, err := a.do(ctx, client, http.MethodGet, meURL, cookie, nil)
	if err != nil {
		return nil, false, fmt.Errorf("知乎登录态检查失败: %w", err)
	}
	if err := zhihuCheckAuth(status, body); err != nil {
		return nil, false, err
	}
	var meResp zhihuMe
	// /api/v4/me 直接返回用户对象；也兼容 {data: ...} 包一层
	_ = json.Unmarshal(body, &meResp)
	if strings.TrimSpace(meResp.URLToken) == "" && len(meResp.ID) == 0 {
		var wrapped zhihuMeResponse
		if err := json.Unmarshal(body, &wrapped); err == nil {
			meResp = wrapped.Data
		}
	}
	urlToken := strings.TrimSpace(meResp.URLToken)
	if urlToken == "" {
		urlToken = zhihuMeID(meResp.ID)
	}
	if urlToken == "" {
		return nil, false, fmt.Errorf("%w: 无法读取知乎账号信息，请重新登录", ErrFavoriteLoginRequired)
	}

	// 2) 收藏夹列表
	collections, truncated, err := a.fetchCollections(ctx, client, cookie, urlToken)
	if err != nil {
		return nil, false, err
	}

	items := make([]model.Favorite, 0, 64)
	for _, collection := range collections {
		collectionTruncated := false
		for offset, page := 0, 1; page <= a.pagesPerCap; offset, page = offset+20, page+1 {
			fullURL := fmt.Sprintf("%s/api/v4/collections/%d/items?offset=%d&limit=20", a.baseURL, collection.ID, offset)
			body, status, err := a.do(ctx, client, http.MethodGet, fullURL, cookie, nil)
			if err != nil {
				return nil, false, fmt.Errorf("获取知乎收藏夹「%s」失败: %w", collection.Title, err)
			}
			if err := zhihuCheckAuth(status, body); err != nil {
				return nil, false, err
			}
			var resp struct {
				Data   []zhihuCollectionItem `json:"data"`
				Paging zhihuPaging           `json:"paging"`
			}
			if err := json.Unmarshal(body, &resp); err != nil {
				return nil, false, fmt.Errorf("解析知乎收藏夹失败: %w", err)
			}
			for _, rawItem := range resp.Data {
				content := rawItem.Content
				if content.ID == 0 && content.Type == "" && rawItem.ID != 0 {
					// 少数接口版本把内容字段直接铺在 item 上
					plain, _ := json.Marshal(rawItem)
					var direct zhihuContent
					if json.Unmarshal(plain, &direct) == nil {
						content = direct
					}
				}
				if content.ID == 0 && content.Type == "" {
					continue
				}
				excerpt := stripZhihuExcerpt(content.Excerpt)
				cover := strings.TrimSpace(content.Thumbnail)
				if cover == "" {
					cover = strings.TrimSpace(content.ImageURL)
				}
				if strings.HasPrefix(cover, "//") {
					cover = "https:" + cover
				}
				authorURL := ""
				if content.Author.URLToken != "" {
					authorURL = "https://www.zhihu.com/people/" + content.Author.URLToken
				}
				published := content.CreatedTime
				if published <= 0 {
					published = content.UpdatedTime
				}
				meta, _ := json.Marshal(zhihuFavoriteMeta{
					CollectionID: collection.ID,
					ContentType:  content.Type,
					ContentID:    content.ID,
				})
				item := model.Favorite{
					Source:       model.FavoriteSourceZhihu,
					SourceItemID: fmt.Sprintf("%d:%s:%d", collection.ID, content.Type, content.ID),
					Title:        zhihuItemTitle(content, excerpt),
					URL:          zhihuItemURL(content),
					Author:       strings.TrimSpace(content.Author.Name),
					AuthorURL:    authorURL,
					CoverURL:     cover,
					Summary:      excerpt,
					Folder:       collection.Title,
					PublishedAt:  unixTimePtr(published),
					SourceMeta:   string(meta),
				}
				saved := rawItem.CreatedTime
				if saved <= 0 {
					saved = rawItem.UpdatedTime
				}
				if saved <= 0 {
					saved = content.CreatedTime
				}
				if saved > 0 {
					item.SavedAt = time.Unix(saved, 0).UTC()
				}
				items = append(items, item)
			}
			if resp.Paging.IsEnd || len(resp.Data) == 0 {
				break
			}
			if page == a.pagesPerCap {
				collectionTruncated = true
			}
		}
		if collectionTruncated {
			truncated = true
		}
	}
	return items, truncated, nil
}

func (a *zhihuFavoriteAdapter) Remove(ctx context.Context, client *http.Client, cookie string, fav model.Favorite) error {
	var meta zhihuFavoriteMeta
	if err := json.Unmarshal([]byte(fav.SourceMeta), &meta); err != nil || meta.CollectionID == 0 || meta.ContentID == 0 {
		return fmt.Errorf("知乎收藏条目缺少收藏夹信息，无法取消收藏")
	}
	fullURL := fmt.Sprintf("%s/api/v4/collections/%d/items/%d", a.baseURL, meta.CollectionID, meta.ContentID)
	body, status, err := a.do(ctx, client, http.MethodDelete, fullURL, cookie, nil)
	if err != nil {
		return fmt.Errorf("知乎取消收藏失败: %w", err)
	}
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return fmt.Errorf("%w: 知乎 Cookie 未登录或已过期", ErrFavoriteLoginRequired)
	}
	if status == http.StatusNotFound {
		// 平台侧已经不存在（可能手动取消过）—— 视为成功，本地跟着删
		return nil
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("知乎取消收藏失败: HTTP %d %s", status, strings.TrimSpace(string(body[:minInt(len(body), 120)])))
	}
	return nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
