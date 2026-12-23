//go:generate mockgen -source=$GOFILE -destination=mock/$GOFILE -package=mock
package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/mmcdole/gofeed"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/pkg/logger"
	"krss/backend/pkg/network"
)

var (
	// ErrTranscriptBusy 同一集已有字幕任务在跑（下载或生成）。
	ErrTranscriptBusy = errors.New("transcript job already running")
	// ErrTranscriptUnavailable 运行条件不满足（没配云端 ASR / 缺 ffmpeg / 没装 whisper.cpp 或模型）。
	ErrTranscriptUnavailable = errors.New("transcript unavailable")
)

const (
	transcriptJobTimeout     = 2 * time.Hour
	transcriptFeedFetchLimit = 60 * time.Second
	maxTranscriptFileBytes   = 8 << 20
	defaultCloudASRModel     = "whisper-1"
)

// PodcastTranscriptStatus 是详情页打开字幕面板时拿到的完整状态。
type PodcastTranscriptStatus struct {
	EntryID    int64                           `json:"entryId"`
	Transcript *model.PodcastTranscript        `json:"transcript"`
	Sources    []model.PodcastTranscriptSource `json:"sources"`
	Job        *model.PodcastTranscriptJob     `json:"job"`
}

// PodcastTranscriptProviderOption 是生成字幕时可选的已保存 AI 提供商（密钥不下发）。
type PodcastTranscriptProviderOption struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
}

// PodcastTranscriptOptions 给字幕生成设置弹层用：云端可选提供商 + 本机 whisper.cpp/ffmpeg 探测结果。
type PodcastTranscriptOptions struct {
	CloudReady        bool                              `json:"cloudReady"`
	ActiveProviderID  string                            `json:"activeProviderId"`
	DefaultCloudModel string                            `json:"defaultCloudModel"`
	Providers         []PodcastTranscriptProviderOption `json:"providers"`
	FFmpegAvailable   bool                              `json:"ffmpegAvailable"`
	LocalBinary       string                            `json:"localBinary"`
	LocalModel        string                            `json:"localModel"`
	LocalReady        bool                              `json:"localReady"`
	LocalReason       string                            `json:"localReason,omitempty"`
}

// TranscriptGenerationRequest 生成字幕的参数（前端按本机/云端选择传入）。
type TranscriptGenerationRequest struct {
	Engine      string `json:"engine"` // cloud / local
	Language    string `json:"language"`
	ProviderID  string `json:"providerId"`
	CloudModel  string `json:"cloudModel"`
	LocalBinary string `json:"localBinary"`
	LocalModel  string `json:"localModel"`
}

type resolvedASRConfig struct {
	Engine       string
	ProviderID   string
	ProviderName string
	Model        string
	Language     string
	BaseURL      string
	APIKey       string
	LocalBinary  string
	LocalModel   string
	FFmpeg       string
}

// PodcastTranscriptService 负责 feed 字幕拉取、语音识别生成与字幕读取。
type PodcastTranscriptService interface {
	GetStatus(ctx context.Context, entryID int64) (*PodcastTranscriptStatus, error)
	GetOptions(ctx context.Context) (PodcastTranscriptOptions, error)
	StartFeedFetch(ctx context.Context, entryID int64, sourceURL string) (*model.PodcastTranscriptJob, error)
	StartGeneration(ctx context.Context, entryID int64, req TranscriptGenerationRequest) (*model.PodcastTranscriptJob, error)
	RecoverStaleJobs(ctx context.Context) error
}

type podcastTranscriptService struct {
	transcripts repository.PodcastTranscriptRepository
	entries     repository.EntryRepository
	feeds       repository.FeedRepository
	settings    repository.SettingsRepository
	clients     *network.ClientFactory
	dataDir     string
}

func NewPodcastTranscriptService(
	transcripts repository.PodcastTranscriptRepository,
	entries repository.EntryRepository,
	feeds repository.FeedRepository,
	settings repository.SettingsRepository,
	clients *network.ClientFactory,
	dataDir string,
) PodcastTranscriptService {
	return &podcastTranscriptService{
		transcripts: transcripts,
		entries:     entries,
		feeds:       feeds,
		settings:    settings,
		clients:     clients,
		dataDir:     dataDir,
	}
}

func (s *podcastTranscriptService) RecoverStaleJobs(ctx context.Context) error {
	return s.transcripts.FailStaleTranscriptJobs(ctx)
}

func (s *podcastTranscriptService) GetStatus(ctx context.Context, entryID int64) (*PodcastTranscriptStatus, error) {
	if entryID <= 0 {
		return nil, ErrInvalid
	}
	if _, err := s.getEntry(ctx, entryID); err != nil {
		return nil, err
	}
	transcript, err := s.transcripts.GetTranscript(ctx, entryID)
	if err != nil {
		return nil, err
	}
	sources, err := s.transcripts.GetTranscriptSources(ctx, entryID)
	if err != nil {
		return nil, err
	}
	job, err := s.transcripts.GetTranscriptJob(ctx, entryID)
	if err != nil {
		return nil, err
	}
	if sources == nil {
		sources = []model.PodcastTranscriptSource{}
	}
	return &PodcastTranscriptStatus{
		EntryID:    entryID,
		Transcript: transcript,
		Sources:    sources,
		Job:        job,
	}, nil
}

func (s *podcastTranscriptService) getEntry(ctx context.Context, entryID int64) (model.Entry, error) {
	entry, err := s.entries.GetByID(ctx, entryID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return model.Entry{}, ErrNotFound
		}
		return model.Entry{}, err
	}
	return entry, nil
}

func (s *podcastTranscriptService) StartFeedFetch(ctx context.Context, entryID int64, sourceURL string) (*model.PodcastTranscriptJob, error) {
	entry, err := s.getEntry(ctx, entryID)
	if err != nil {
		return nil, err
	}
	sources, err := s.transcripts.GetTranscriptSources(ctx, entryID)
	if err != nil {
		return nil, err
	}
	if len(sources) == 0 {
		// 老库在迁移 50 前的条目没有来源快照：首次点「从订阅源获取字幕」时回填一次。
		backfilled, backfillErr := s.backfillTranscriptSources(ctx, entry)
		if backfillErr != nil {
			return nil, fmt.Errorf("%w: refresh transcript sources: %s", ErrTranscriptUnavailable, backfillErr.Error())
		}
		sources = backfilled
	}
	source, err := pickTranscriptSource(sources, strings.TrimSpace(sourceURL))
	if err != nil {
		return nil, err
	}
	resolvedURL, err := s.resolveTranscriptURL(ctx, entry.FeedID, source.URL)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid transcript URL", ErrInvalid)
	}
	source.URL = resolvedURL

	job := model.PodcastTranscriptJob{
		EntryID:  entryID,
		Status:   "processing",
		Engine:   "feed",
		Step:     "download",
		Progress: 5,
		Language: source.Language,
		Provider: "feed",
	}
	claimed, err := s.transcripts.ClaimTranscriptJob(ctx, job)
	if err != nil {
		return nil, err
	}
	if !claimed {
		return nil, ErrTranscriptBusy
	}
	now := time.Now()
	job.StartedAt = now
	job.UpdatedAt = now

	jobCtx, cancel := context.WithTimeout(context.Background(), transcriptFeedFetchLimit)
	go func() {
		defer cancel()
		defer func() {
			if r := recover(); r != nil {
				logger.Error("transcript feed fetch panic", "module", "service", "action", "fetch_feed", "resource", "transcript", "entry_id", entryID, "error", r)
				_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "transcript fetch panic")
			}
		}()
		s.runFeedFetch(jobCtx, entryID, source)
	}()
	return &job, nil
}

func pickTranscriptSource(sources []model.PodcastTranscriptSource, requestedURL string) (model.PodcastTranscriptSource, error) {
	if len(sources) == 0 {
		return model.PodcastTranscriptSource{}, fmt.Errorf("%w: episode has no feed transcript", ErrInvalid)
	}
	if requestedURL != "" {
		for _, source := range sources {
			if source.URL == requestedURL {
				return source, nil
			}
		}
		return model.PodcastTranscriptSource{}, fmt.Errorf("%w: requested transcript source not found", ErrInvalid)
	}
	best := sources[0]
	bestRank := transcriptSourceRank(best)
	for _, source := range sources[1:] {
		rank := transcriptSourceRank(source)
		if rank > bestRank {
			best, bestRank = source, rank
		}
	}
	return best, nil
}

func transcriptSourceRank(source model.PodcastTranscriptSource) int {
	typ := strings.ToLower(source.Type)
	url := strings.ToLower(source.URL)
	switch {
	case strings.Contains(typ, "vtt") || strings.HasSuffix(url, ".vtt"):
		return 4
	case strings.Contains(typ, "srt") || strings.Contains(typ, "subrip") || strings.HasSuffix(url, ".srt"):
		return 3
	case strings.Contains(typ, "json") || strings.HasSuffix(url, ".json"):
		return 2
	default:
		return 1
	}
}

// backfillTranscriptSources 给老库条目从当前订阅源 XML 找回 <podcast:transcript> 并落库。
func (s *podcastTranscriptService) backfillTranscriptSources(ctx context.Context, entry model.Entry) ([]model.PodcastTranscriptSource, error) {
	if entry.FeedID <= 0 || entry.URL == nil || strings.TrimSpace(*entry.URL) == "" || entry.EnclosureURL == nil {
		return nil, nil
	}
	feed, err := s.feeds.GetByID(ctx, entry.FeedID)
	if err != nil {
		return nil, err
	}
	body, err := s.downloadText(ctx, strings.TrimSpace(feed.URL))
	if err != nil {
		return nil, err
	}
	parsed, err := gofeed.NewParser().ParseString(string(body))
	if err != nil {
		return nil, err
	}
	entryURL := strings.TrimSpace(*entry.URL)
	for _, item := range parsed.Items {
		if item == nil {
			continue
		}
		matched := strings.TrimSpace(item.Link) == entryURL
		if !matched && entry.Title != nil && strings.TrimSpace(item.Title) == strings.TrimSpace(*entry.Title) {
			matched = true
		}
		if !matched {
			continue
		}
		sources := extractTranscriptSources(item)
		if len(sources) == 0 {
			continue
		}
		if err := s.transcripts.ReplaceTranscriptSources(ctx, entry.ID, sources); err != nil {
			return nil, err
		}
		return sources, nil
	}
	return nil, nil
}

func (s *podcastTranscriptService) resolveTranscriptURL(ctx context.Context, feedID int64, rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", ErrInvalid
	}
	// 绝对 URL 直接用；相对路径按订阅源地址补全。
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		return trimmed, nil
	}
	feed, err := s.feeds.GetByID(ctx, feedID)
	if err != nil {
		return "", err
	}
	base := strings.TrimSpace(feed.URL)
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		return "", fmt.Errorf("%w: cannot resolve relative transcript URL", ErrInvalid)
	}
	baseURL, err := url.Parse(base)
	if err != nil || baseURL.Scheme == "" || baseURL.Host == "" {
		return "", fmt.Errorf("%w: cannot resolve relative transcript URL", ErrInvalid)
	}
	ref, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: cannot resolve relative transcript URL", ErrInvalid)
	}
	return baseURL.ResolveReference(ref).String(), nil
}

func (s *podcastTranscriptService) runFeedFetch(ctx context.Context, entryID int64, source model.PodcastTranscriptSource) {
	_ = s.transcripts.UpdateTranscriptJob(ctx, entryID, "download", 15)
	body, err := s.downloadText(ctx, source.URL)
	if err != nil {
		_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "download transcript: "+err.Error())
		return
	}
	_ = s.transcripts.UpdateTranscriptJob(ctx, entryID, "parse", 65)
	segments, format, err := ParsePodcastTranscript(body, source.Type)
	if err != nil {
		_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "parse transcript: "+err.Error())
		return
	}
	segments = ResegmentTranscript(CleanTranscriptSegments(segments))
	if len(segments) == 0 {
		_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "parse transcript: "+ErrTranscriptNoContent.Error())
		return
	}
	_ = s.transcripts.UpdateTranscriptJob(ctx, entryID, "save", 90)
	transcript := model.PodcastTranscript{
		EntryID:   entryID,
		Source:    "feed",
		Format:    format,
		Language:  source.Language,
		Text:      TranscriptPlainText(segments),
		Segments:  segments,
		Provider:  "feed",
		UpdatedAt: time.Now(),
	}
	if err := s.transcripts.CompleteTranscriptJob(ctx, transcript); err != nil {
		_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "save transcript: "+err.Error())
		return
	}
	logger.Info("podcast transcript fetched from feed", "module", "service", "action", "fetch_feed", "resource", "transcript", "result", "ok",
		"entry_id", entryID, "segments", len(segments), "format", format, "language", source.Language)
}

func (s *podcastTranscriptService) StartGeneration(ctx context.Context, entryID int64, req TranscriptGenerationRequest) (*model.PodcastTranscriptJob, error) {
	entry, err := s.getEntry(ctx, entryID)
	if err != nil {
		return nil, err
	}
	if entry.EnclosureURL == nil || strings.TrimSpace(*entry.EnclosureURL) == "" {
		return nil, fmt.Errorf("%w: episode has no audio URL", ErrInvalid)
	}
	engine := strings.ToLower(strings.TrimSpace(req.Engine))
	if engine == "" {
		engine = "cloud"
	}
	if engine != "cloud" && engine != "local" {
		return nil, fmt.Errorf("%w: engine must be cloud or local", ErrInvalid)
	}
	rawLanguage := strings.TrimSpace(strings.ToLower(req.Language))
	if rawLanguage != "" && rawLanguage != "auto" && !transcriptLanguageRe.MatchString(rawLanguage) {
		return nil, fmt.Errorf("%w: invalid language code", ErrInvalid)
	}
	language := normalizeTranscriptLanguage(req.Language)

	var cfg resolvedASRConfig
	if engine == "cloud" {
		cfg, err = s.resolveCloudASRConfig(ctx, strings.TrimSpace(req.ProviderID), strings.TrimSpace(req.CloudModel))
		if err != nil {
			return nil, fmt.Errorf("%w: %s", ErrTranscriptUnavailable, err.Error())
		}
	} else {
		cfg, err = s.resolveLocalASRConfig(strings.TrimSpace(req.LocalBinary), strings.TrimSpace(req.LocalModel))
		if err != nil {
			return nil, fmt.Errorf("%w: %s", ErrTranscriptUnavailable, err.Error())
		}
	}
	cfg.Engine = engine
	if language != "" {
		cfg.Language = language
	}

	job := model.PodcastTranscriptJob{
		EntryID:  entryID,
		Status:   "processing",
		Engine:   engine,
		Step:     "download_audio",
		Progress: 2,
		Language: language,
		Model:    cfg.Model,
		Provider: cfg.ProviderName,
	}
	claimed, err := s.transcripts.ClaimTranscriptJob(ctx, job)
	if err != nil {
		return nil, err
	}
	if !claimed {
		return nil, ErrTranscriptBusy
	}
	now := time.Now()
	job.StartedAt = now
	job.UpdatedAt = now

	var feed model.Feed
	if entry.FeedID > 0 {
		if f, ferr := s.feeds.GetByID(ctx, entry.FeedID); ferr == nil {
			feed = f
		}
	}
	jobCtx, cancel := context.WithTimeout(context.Background(), transcriptJobTimeout)
	go func() {
		defer cancel()
		defer func() {
			if r := recover(); r != nil {
				logger.Error("transcript generation panic", "module", "service", "action", "generate", "resource", "transcript", "entry_id", entryID, "error", r)
				_ = s.transcripts.FailTranscriptJob(context.Background(), entryID, "transcript generation panic")
			}
		}()
		s.runGeneration(jobCtx, entry, feed, cfg, language)
	}()
	return &job, nil
}

func normalizeTranscriptLanguage(raw string) string {
	language := strings.TrimSpace(strings.ToLower(raw))
	if language == "" || language == "auto" {
		return "auto"
	}
	if !transcriptLanguageRe.MatchString(language) {
		return "auto"
	}
	return language
}

var transcriptLanguageRe = regexp.MustCompile(`^[a-z]{2,3}(-[a-z0-9]{2,8})*$`)

func (s *podcastTranscriptService) resolveCloudASRConfig(ctx context.Context, providerID, modelOverride string) (resolvedASRConfig, error) {
	settings, err := s.settings.GetByPrefix(ctx, "ai.")
	if err != nil {
		return resolvedASRConfig{}, fmt.Errorf("read AI settings: %w", err)
	}
	values := make(map[string]string, len(settings))
	for _, item := range settings {
		values[item.Key] = item.Value
	}
	var (
		baseURL, apiKey, providerType, providerName string
	)
	if providerID != "" {
		var saved []AIProviderConfig
		if raw := values["ai.providers"]; raw != "" {
			_ = json.Unmarshal([]byte(raw), &saved)
		}
		for _, item := range saved {
			if item.ID != providerID || item.Placeholder || strings.EqualFold(item.Provider, "typesafe") {
				continue
			}
			baseURL = strings.TrimSpace(item.BaseURL)
			apiKey = strings.TrimSpace(item.APIKey)
			providerType = item.Provider
			providerName = item.Name
			if providerName == "" {
				providerName = item.Provider
			}
			break
		}
		if baseURL == "" || apiKey == "" {
			if baseURL == "" && strings.EqualFold(providerType, "openai") {
				baseURL = "https://api.openai.com/v1"
			}
			if baseURL == "" || apiKey == "" {
				return resolvedASRConfig{}, fmt.Errorf("AI provider %q not found or missing base URL / API key", providerID)
			}
		}
	} else {
		providerType = strings.TrimSpace(values["ai.provider"])
		baseURL = strings.TrimSpace(values["ai.base_url"])
		apiKey = strings.TrimSpace(values["ai.api_key"])
		// 平铺字段为空时，尝试当前使用中的提供商（老实例 / 只保存了列表的情况）。
		if baseURL == "" && apiKey == "" {
			activeID := strings.TrimSpace(values["ai.active_provider_id"])
			var saved []AIProviderConfig
			if raw := values["ai.providers"]; raw != "" {
				_ = json.Unmarshal([]byte(raw), &saved)
			}
			for _, item := range saved {
				if item.Placeholder || strings.EqualFold(item.Provider, "typesafe") || (activeID != "" && item.ID != activeID) {
					continue
				}
				if strings.TrimSpace(item.BaseURL) == "" || strings.TrimSpace(item.APIKey) == "" {
					continue
				}
				baseURL = strings.TrimSpace(item.BaseURL)
				apiKey = strings.TrimSpace(item.APIKey)
				providerType = item.Provider
				providerName = item.Name
				break
			}
		}
	}
	if baseURL == "" && strings.EqualFold(providerType, "openai") {
		baseURL = "https://api.openai.com/v1"
	}
	if baseURL == "" || apiKey == "" {
		return resolvedASRConfig{}, fmt.Errorf("cloud ASR is not configured: set an AI provider with base URL and API key")
	}
	model := strings.TrimSpace(modelOverride)
	if model == "" {
		model = strings.TrimSpace(values["podcast.asr_cloud_model"])
	}
	if model == "" {
		model = strings.TrimSpace(values["ai.asr_model"])
	}
	if model == "" {
		model = defaultCloudASRModel
	}
	if providerName == "" {
		if providerType != "" {
			providerName = providerType
		} else {
			providerName = "OpenAI-compatible"
		}
	}
	return resolvedASRConfig{
		ProviderID:   providerID,
		ProviderName: providerName,
		Model:        model,
		BaseURL:      strings.TrimRight(baseURL, "/"),
		APIKey:       apiKey,
	}, nil
}

func (s *podcastTranscriptService) resolveLocalASRConfig(binaryOverride, modelOverride string) (resolvedASRConfig, error) {
	ffmpeg, ffmpegErr := exec.LookPath("ffmpeg")
	if ffmpegErr != nil {
		return resolvedASRConfig{}, fmt.Errorf("local ASR requires ffmpeg in PATH")
	}
	binary := strings.TrimSpace(binaryOverride)
	if binary == "" {
		binary = detectLocalWhisperBinary()
	}
	if binary == "" {
		return resolvedASRConfig{}, fmt.Errorf("whisper.cpp binary not found; set the whisper-cli path in transcript settings")
	}
	binary = expandHomePath(binary)
	if info, err := os.Stat(binary); err != nil || info.IsDir() {
		return resolvedASRConfig{}, fmt.Errorf("whisper.cpp binary not found at %s", binary)
	}
	model := strings.TrimSpace(modelOverride)
	if model == "" {
		model = detectLocalWhisperModel(s.dataDir)
	}
	if model == "" {
		return resolvedASRConfig{}, fmt.Errorf("whisper.cpp model file not found; set the ggml model path in transcript settings")
	}
	model = expandHomePath(model)
	if info, err := os.Stat(model); err != nil || info.IsDir() {
		return resolvedASRConfig{}, fmt.Errorf("whisper.cpp model not found at %s", model)
	}
	return resolvedASRConfig{
		ProviderName: "whisper.cpp",
		Model:        filepath.Base(model),
		LocalBinary:  binary,
		LocalModel:   model,
		FFmpeg:       ffmpeg,
	}, nil
}

func detectLocalWhisperBinary() string {
	for _, env := range []string{"KRSS_WHISPER_BIN", "WHISPER_CPP_BIN"} {
		if value := strings.TrimSpace(os.Getenv(env)); value != "" {
			return value
		}
	}
	for _, name := range []string{"whisper-cli", "whisper-cpp", "whisper"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	for _, candidate := range []string{
		"/opt/homebrew/bin/whisper-cli",
		"/usr/local/bin/whisper-cli",
		"/opt/homebrew/bin/whisper-cpp",
		"/usr/local/bin/whisper-cpp",
	} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func detectLocalWhisperModel(dataDir string) string {
	if value := strings.TrimSpace(os.Getenv("KRSS_WHISPER_MODEL")); value != "" {
		return value
	}
	if dataDir == "" {
		return ""
	}
	dir := filepath.Join(dataDir, "models")
	for _, name := range []string{"ggml-base.bin", "ggml-small.bin", "ggml-large-v3-turbo.bin", "ggml-medium.bin"} {
		path := filepath.Join(dir, name)
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path
		}
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "*.bin"))
	for _, match := range matches {
		if strings.HasPrefix(strings.ToLower(filepath.Base(match)), "ggml-") {
			return match
		}
	}
	return ""
}

func expandHomePath(path string) string {
	if path == "~" || strings.HasPrefix(path, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, strings.TrimPrefix(path, "~"))
		}
	}
	return path
}

func (s *podcastTranscriptService) GetOptions(ctx context.Context) (PodcastTranscriptOptions, error) {
	opts := PodcastTranscriptOptions{DefaultCloudModel: defaultCloudASRModel, Providers: []PodcastTranscriptProviderOption{}}
	settings, err := s.settings.GetByPrefix(ctx, "ai.")
	if err != nil {
		return opts, err
	}
	values := make(map[string]string, len(settings))
	for _, item := range settings {
		values[item.Key] = item.Value
	}
	opts.ActiveProviderID = strings.TrimSpace(values["ai.active_provider_id"])
	if v := strings.TrimSpace(values["podcast.asr_cloud_model"]); v != "" {
		opts.DefaultCloudModel = v
	} else if v := strings.TrimSpace(values["ai.asr_model"]); v != "" {
		opts.DefaultCloudModel = v
	}
	var saved []AIProviderConfig
	if raw := values["ai.providers"]; raw != "" {
		_ = json.Unmarshal([]byte(raw), &saved)
	}
	for _, item := range saved {
		if item.Placeholder || strings.TrimSpace(item.ID) == "" {
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = item.Provider
		}
		opts.Providers = append(opts.Providers, PodcastTranscriptProviderOption{
			ID:      item.ID,
			Name:    name,
			BaseURL: item.BaseURL,
			Model:   item.Model,
		})
		if strings.TrimSpace(item.BaseURL) != "" && strings.TrimSpace(item.APIKey) != "" && item.Provider != "typesafe" {
			opts.CloudReady = true
		}
	}
	flatBase := strings.TrimSpace(values["ai.base_url"])
	flatKey := strings.TrimSpace(values["ai.api_key"])
	if strings.EqualFold(strings.TrimSpace(values["ai.provider"]), "openai") && flatKey != "" {
		opts.CloudReady = true
	} else if flatBase != "" && flatKey != "" {
		opts.CloudReady = true
	}
	if !opts.CloudReady && opts.ActiveProviderID != "" {
		for _, p := range saved {
			if p.ID == opts.ActiveProviderID && !p.Placeholder && strings.TrimSpace(p.BaseURL) != "" && strings.TrimSpace(p.APIKey) != "" && p.Provider != "typesafe" {
				opts.CloudReady = true
				break
			}
		}
	}

	_, ffmpegErr := exec.LookPath("ffmpeg")
	opts.FFmpegAvailable = ffmpegErr == nil
	opts.LocalBinary = detectLocalWhisperBinary()
	opts.LocalModel = detectLocalWhisperModel(s.dataDir)
	switch {
	case !opts.FFmpegAvailable:
		opts.LocalReason = "ffmpeg_missing"
	case opts.LocalBinary == "":
		opts.LocalReason = "binary_missing"
	case opts.LocalModel == "":
		opts.LocalReason = "model_missing"
	default:
		opts.LocalReady = true
	}
	return opts, nil
}

func (s *podcastTranscriptService) downloadText(ctx context.Context, rawURL string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "KrssPodcastTranscript/1.0")
	resp, err := s.httpClient(ctx, 30*time.Second).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		msg := strings.TrimSpace(string(snippet))
		if msg == "" {
			msg = fmt.Sprintf("upstream status %d", resp.StatusCode)
		}
		return nil, fmt.Errorf("upstream status %d: %s", resp.StatusCode, msg)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxTranscriptFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxTranscriptFileBytes {
		return nil, fmt.Errorf("transcript file exceeds %d bytes", maxTranscriptFileBytes)
	}
	if len(body) == 0 {
		return nil, ErrTranscriptNoContent
	}
	return body, nil
}
