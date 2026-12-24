package service

import (
	"context"
	"errors"
	"fmt"
	"html"
	"regexp"
	"strings"
	"time"

	"krss/backend/internal/model"
	"krss/backend/internal/repository"
	"krss/backend/pkg/logger"
)

// TranscriptTranslationRequest 是启动字幕翻译的参数。
type TranscriptTranslationRequest struct {
	TargetLang string `json:"targetLang"` // 目标语言，默认 zh-CN
	Mode       string `json:"mode"`       // fast（翻译 / 免费极速或单遍）或 polished（AI 语境精翻）
}

const (
	translationStepPrepare   = "prepare_context"
	translationStepTranslate = "translate"
	translationStepPolish    = "polish"
	translationStepSave      = "save"
)

var translationTargetLangRe = regexp.MustCompile(`^[a-z]{2,3}(-[a-z0-9]{2,8})?$`)
var htmlTagRe = regexp.MustCompile(`<[^>]+>`)

func normalizeTranslationTargetLang(raw string) (string, error) {
	lang := strings.TrimSpace(strings.ToLower(strings.ReplaceAll(raw, "_", "-")))
	if lang == "" {
		lang = "zh-cn"
	}
	if !translationTargetLangRe.MatchString(lang) {
		return "", fmt.Errorf("%w: invalid target language", ErrInvalid)
	}
	switch lang {
	case "zh", "zh-cn", "zh-hans":
		return "zh-CN", nil
	case "zh-tw", "zh-hk", "zh-hant":
		return "zh-TW", nil
	}
	return lang, nil
}

func normalizeTranslationMode(raw string) string {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode == "" {
		return PodcastTranslationModeFast
	}
	return mode
}

func (s *podcastTranscriptService) registerRunningTranslation(entryID int64, token string, cancel context.CancelFunc) {
	s.runningMu.Lock()
	defer s.runningMu.Unlock()
	if s.runningTranslations == nil {
		s.runningTranslations = make(map[int64]runningTranscriptJob)
	}
	s.runningTranslations[entryID] = runningTranscriptJob{token: token, cancel: cancel}
}

func (s *podcastTranscriptService) unregisterRunningTranslation(entryID int64, token string) {
	s.runningMu.Lock()
	defer s.runningMu.Unlock()
	if current, ok := s.runningTranslations[entryID]; ok && current.token == token {
		delete(s.runningTranslations, entryID)
	}
}

func (s *podcastTranscriptService) cancelRunningTranslation(entryID int64) bool {
	s.runningMu.Lock()
	current, ok := s.runningTranslations[entryID]
	if ok {
		delete(s.runningTranslations, entryID)
	}
	s.runningMu.Unlock()
	if ok && current.cancel != nil {
		current.cancel()
	}
	return ok
}

func (s *podcastTranscriptService) StartTranslation(ctx context.Context, entryID int64, req TranscriptTranslationRequest) (*model.PodcastTranscriptTranslationJob, error) {
	if entryID <= 0 {
		return nil, ErrInvalid
	}
	entry, err := s.getEntry(ctx, entryID)
	if err != nil {
		return nil, err
	}
	mode := normalizeTranslationMode(req.Mode)
	if mode != PodcastTranslationModeFast && mode != PodcastTranslationModePolished {
		return nil, fmt.Errorf("%w: mode must be fast or polished", ErrInvalid)
	}
	targetLang, err := normalizeTranslationTargetLang(req.TargetLang)
	if err != nil {
		return nil, err
	}
	transcripts, err := s.transcripts.ListTranscripts(ctx, entryID)
	if err != nil {
		return nil, err
	}
	active, _ := selectActiveTranscript(ctx, s.transcripts, entryID, transcripts)
	if active == nil || len(active.Segments) == 0 {
		return nil, fmt.Errorf("%w: episode has no transcript to translate", ErrTranscriptUnavailable)
	}
	if s.ai == nil {
		return nil, fmt.Errorf("%w: AI service is not configured", ErrTranscriptUnavailable)
	}
	fastReady, aiReady, modelName := s.ai.PodcastTranslationCapabilities(ctx)
	if mode == PodcastTranslationModePolished && !aiReady {
		return nil, fmt.Errorf("%w: AI model is not configured for polished translation", ErrTranscriptUnavailable)
	}
	if mode == PodcastTranslationModeFast && !fastReady && !aiReady {
		return nil, fmt.Errorf("%w: no free translate channel or AI model configured", ErrTranscriptUnavailable)
	}

	initialStep := translationStepTranslate
	if mode == PodcastTranslationModePolished {
		initialStep = translationStepPrepare
	}
	job := model.PodcastTranscriptTranslationJob{
		EntryID:    entryID,
		Status:     "processing",
		Source:     active.Source,
		TargetLang: targetLang,
		Mode:       mode,
		Step:       initialStep,
		Progress:   1,
		Model:      modelName,
		Token:      newTranscriptJobToken(),
	}
	claimed, err := s.transcripts.ClaimTranslationJob(ctx, job)
	if err != nil {
		return nil, err
	}
	if !claimed {
		return nil, ErrTranscriptBusy
	}
	now := time.Now()
	job.StartedAt = now
	job.UpdatedAt = now

	feedTitle := ""
	if entry.FeedID > 0 {
		if f, ferr := s.feeds.GetByID(ctx, entry.FeedID); ferr == nil {
			feedTitle = f.Title
		}
	}
	title := ""
	if entry.Title != nil {
		title = *entry.Title
	}
	description := podcastEntryDescription(entry)
	texts := make([]string, len(active.Segments))
	for i, seg := range active.Segments {
		texts[i] = strings.TrimSpace(seg.Text)
	}
	aiReq := PodcastSubtitleTranslationRequest{
		EntryID:        entryID,
		Title:          title,
		Show:           feedTitle,
		Description:    description,
		SourceLanguage: active.Language,
		TargetLang:     targetLang,
		Mode:           mode,
		Segments:       texts,
	}

	jobCtx, cancel := context.WithTimeout(context.Background(), transcriptJobTimeout)
	s.registerRunningTranslation(entryID, job.Token, cancel)
	go func() {
		defer cancel()
		defer s.unregisterRunningTranslation(entryID, job.Token)
		defer func() {
			if r := recover(); r != nil {
				logger.Error("podcast subtitle translation panic", "module", "service", "action", "translate_podcast", "resource", "transcript", "entry_id", entryID, "error", r)
				_ = s.transcripts.FailTranslationJob(context.Background(), entryID, job.Token, "subtitle translation panic")
			}
		}()
		s.runTranslation(jobCtx, entryID, job.Token, active.Source, targetLang, mode, aiReq)
	}()
	return &job, nil
}

func (s *podcastTranscriptService) runTranslation(
	ctx context.Context,
	entryID int64,
	token, source, targetLang, mode string,
	req PodcastSubtitleTranslationRequest,
) {
	lastStep := ""
	lastProgress := -1
	onProgress := func(step string, done, total int) {
		progress := progressForTranslationStep(step, done, total)
		if step == lastStep && progress <= lastProgress && progress < 100 {
			return
		}
		lastStep = step
		lastProgress = progress
		_ = s.transcripts.UpdateTranslationJob(context.Background(), entryID, token, step, progress)
	}
	result, err := s.ai.TranslatePodcastSubtitles(ctx, req, onProgress)
	if err != nil {
		if ctx.Err() != nil {
			// 取消时仓库行已被标 cancelled，旧协程不要再改状态。
			_, _ = s.transcripts.CancelTranslationJob(context.Background(), entryID)
			return
		}
		_ = s.transcripts.FailTranslationJob(context.Background(), entryID, token, err.Error())
		return
	}
	lines := make([]string, len(req.Segments))
	for i := range req.Segments {
		if i < len(result.Segments) {
			lines[i] = strings.TrimSpace(result.Segments[i])
		}
		if lines[i] == "" {
			lines[i] = strings.TrimSpace(req.Segments[i])
		}
	}
	_ = s.transcripts.UpdateTranslationJob(context.Background(), entryID, token, translationStepSave, 96)
	translation := model.PodcastTranscriptTranslation{
		EntryID:    entryID,
		Source:     source,
		TargetLang: targetLang,
		Mode:       mode,
		Segments:   lines,
		Text:       strings.Join(lines, "\n"),
		Provider:   result.Provider,
		Model:      result.Model,
		UpdatedAt:  time.Now(),
	}
	if err := s.transcripts.CompleteTranslationJob(context.Background(), translation, token); err != nil {
		if errors.Is(err, repository.ErrTranscriptJobNotActive) {
			return
		}
		_ = s.transcripts.FailTranslationJob(context.Background(), entryID, token, err.Error())
		return
	}
	logger.Info("podcast subtitle translated", "module", "service", "action", "translate_podcast", "resource", "transcript", "result", "ok",
		"entry_id", entryID, "source", source, "mode", mode, "target_lang", targetLang, "segments", len(lines), "provider", result.Provider, "model", result.Model)
}

func progressForTranslationStep(step string, done, total int) int {
	if total <= 0 {
		total = 1
	}
	if done < 0 {
		done = 0
	}
	if done > total {
		done = total
	}
	ratio := float64(done) / float64(total)
	switch step {
	case translationStepPrepare:
		return 2 + int(ratio*6)
	case translationStepTranslate:
		return 8 + int(ratio*52)
	case translationStepPolish:
		return 60 + int(ratio*34)
	case translationStepSave:
		return 96
	default:
		return 1
	}
}

func (s *podcastTranscriptService) CancelTranslation(ctx context.Context, entryID int64) (*PodcastTranscriptStatus, error) {
	if entryID <= 0 {
		return nil, ErrInvalid
	}
	if _, err := s.getEntry(ctx, entryID); err != nil {
		return nil, err
	}
	if _, err := s.transcripts.CancelTranslationJob(ctx, entryID); err != nil {
		return nil, err
	}
	s.cancelRunningTranslation(entryID)
	return s.GetStatus(ctx, entryID)
}

func podcastEntryDescription(entry model.Entry) string {
	var raw string
	if entry.Content != nil && strings.TrimSpace(*entry.Content) != "" {
		raw = *entry.Content
	} else if entry.ReadableContent != nil {
		raw = *entry.ReadableContent
	}
	text := html.UnescapeString(htmlTagRe.ReplaceAllString(raw, " "))
	text = strings.Join(strings.Fields(text), " ")
	runes := []rune(text)
	if len(runes) > 1800 {
		runes = runes[:1800]
	}
	return string(runes)
}
