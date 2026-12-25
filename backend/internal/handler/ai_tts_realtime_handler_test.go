package handler_test

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"

	"github.com/coder/websocket"
	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"

	"krss/backend/internal/handler"
	"krss/backend/internal/service"
	"krss/backend/internal/service/mock"
)

// rtTestMessage 解码服务端事件与上行消息，便于在假上游里断言字段。
type rtTestMessage struct {
	Type    string `json:"type"`
	Session struct {
		OutputModalities []string `json:"output_modalities"`
		Audio            struct {
			Output struct {
				Voice  string   `json:"voice"`
				Speed  *float64 `json:"speed"`
				Format struct {
					Type string `json:"type"`
					Rate int    `json:"rate"`
				} `json:"format"`
			} `json:"output"`
		} `json:"audio"`
	} `json:"session"`
	Response struct {
		Instructions string `json:"instructions"`
		Status       string `json:"status"`
		Audio        struct {
			Output struct {
				Voice string `json:"voice"`
			} `json:"output"`
		} `json:"audio"`
	} `json:"response"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
	// Raw 是原始 JSON，便于断言某个嵌套字段「没有出现」。
	Raw map[string]any `json:"-"`
}

// realtimeUpstream 在 httptest 上起一个假 Realtime 上游。serve 在 WebSocket 连接内串行处理事件。
func realtimeUpstream(t *testing.T, serve func(conn *websocket.Conn, r *http.Request)) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer conn.CloseNow()
		serve(conn, r)
	}))
}

func readRtMessage(t *testing.T, ctx context.Context, conn *websocket.Conn) rtTestMessage {
	t.Helper()
	_, body, err := conn.Read(ctx)
	require.NoError(t, err)
	var msg rtTestMessage
	require.NoError(t, json.Unmarshal(body, &msg))
	msg.Raw = map[string]any{}
	require.NoError(t, json.Unmarshal(body, &msg.Raw))
	return msg
}

func writeRtMessage(t *testing.T, ctx context.Context, conn *websocket.Conn, msg any) {
	t.Helper()
	body, err := json.Marshal(msg)
	require.NoError(t, err)
	require.NoError(t, conn.Write(ctx, websocket.MessageText, body))
}

// decodeWAV 解析 WAV 头，返回 PCM 载荷与头字段。
func decodeWAV(t *testing.T, raw []byte) (pcm []byte, sampleRate uint32, channels uint16) {
	t.Helper()
	require.GreaterOrEqual(t, len(raw), 44)
	require.Equal(t, "RIFF", string(raw[0:4]))
	require.Equal(t, "WAVE", string(raw[8:12]))
	require.Equal(t, "data", string(raw[36:40]))
	sampleRate = binary.LittleEndian.Uint32(raw[24:28])
	channels = binary.LittleEndian.Uint16(raw[22:24])
	dataSize := binary.LittleEndian.Uint32(raw[40:44])
	require.Equal(t, int(dataSize), len(raw)-44)
	return raw[44:], sampleRate, channels
}

func TestAIHandler_SynthesizeSpeech_RealtimeFullFlowAndCache(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	chunk1 := []byte{0x01, 0x02, 0x03, 0x04}
	chunk2 := []byte{0x05, 0x06, 0x07, 0x08}

	var (
		mu       sync.Mutex
		accepted int
		gotModel string
		gotAuth  string
		gotSpeed *float64
		gotVoice string
	)
	upstream := realtimeUpstream(t, func(conn *websocket.Conn, r *http.Request) {
		mu.Lock()
		accepted++
		mu.Unlock()
		gotModel = r.URL.Query().Get("model")
		gotAuth = r.Header.Get("Authorization")

		ctx := context.Background()
		session := readRtMessage(t, ctx, conn)
		require.Equal(t, "session.update", session.Type)
		require.Equal(t, []string{"audio"}, session.Session.OutputModalities)
		require.Equal(t, "audio/pcm", session.Session.Audio.Output.Format.Type)
		require.Equal(t, 24000, session.Session.Audio.Output.Format.Rate)
		gotVoice = session.Session.Audio.Output.Voice
		gotSpeed = session.Session.Audio.Output.Speed

		writeRtMessage(t, ctx, conn, map[string]string{"type": "session.updated"})

		resp := readRtMessage(t, ctx, conn)
		require.Equal(t, "response.create", resp.Type)
		require.Contains(t, resp.Response.Instructions, "hello realtime")
		require.Equal(t, "alloy", resp.Response.Audio.Output.Voice)
		// response.audio.output 的官方 schema 只有 format/voice，speed 只属于 session.audio.output。
		respObj, ok := resp.Raw["response"].(map[string]any)
		require.True(t, ok)
		respAudio, ok := respObj["audio"].(map[string]any)
		require.True(t, ok)
		respAudioOutput, ok := respAudio["output"].(map[string]any)
		require.True(t, ok)
		_, respHasSpeed := respAudioOutput["speed"]
		require.False(t, respHasSpeed, "response.create 的 audio.output 不应带 speed")

		writeRtMessage(t, ctx, conn, map[string]any{
			"type":  "response.output_audio.delta",
			"delta": base64.StdEncoding.EncodeToString(chunk1),
		})
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":  "response.output_audio.delta",
			"delta": base64.StdEncoding.EncodeToString(chunk2),
		})
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":     "response.done",
			"response": map[string]string{"status": "completed"},
		})
	})
	defer upstream.Close()

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{
			BaseURL: upstream.URL,
			APIKey:  "sk-test",
			Model:   "gpt-realtime-2.1-mini",
			Voice:   "alloy",
		}, nil).AnyTimes()

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()

	// 第一次：回源合成。
	req1 := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "hello realtime"})
	c1, rec1 := newTestContext(e, req1)
	require.NoError(t, h.SynthesizeSpeech(c1))
	require.Equal(t, http.StatusOK, rec1.Code)
	require.Equal(t, "audio/wav", rec1.Header().Get("Content-Type"))
	require.Equal(t, "false", rec1.Header().Get("X-TTS-Cached"))

	pcm, rate, channels := decodeWAV(t, rec1.Body.Bytes())
	require.Equal(t, uint32(24000), rate)
	require.Equal(t, uint16(1), channels)
	require.Equal(t, append(chunk1, chunk2...), pcm)

	require.Equal(t, "gpt-realtime-2.1-mini", gotModel)
	require.Equal(t, "Bearer sk-test", gotAuth)
	require.Equal(t, "alloy", gotVoice)
	require.Nil(t, gotSpeed, "未给语速时 session.update 不应带 speed")

	// 第二次：命中缓存，不再开新 WebSocket 连接。
	req2 := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "hello realtime"})
	c2, rec2 := newTestContext(e, req2)
	require.NoError(t, h.SynthesizeSpeech(c2))
	require.Equal(t, http.StatusOK, rec2.Code)
	require.Equal(t, "true", rec2.Header().Get("X-TTS-Cached"))
	require.Equal(t, rec1.Body.Bytes(), rec2.Body.Bytes())
	require.Equal(t, 1, accepted, "缓存命中时不应再连接上游")
}

func TestAIHandler_SynthesizeSpeech_RealtimeSpeedClamped(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	var gotSpeed *float64
	upstream := realtimeUpstream(t, func(conn *websocket.Conn, r *http.Request) {
		ctx := context.Background()
		session := readRtMessage(t, ctx, conn)
		gotSpeed = session.Session.Audio.Output.Speed
		writeRtMessage(t, ctx, conn, map[string]string{"type": "session.updated"})
		resp := readRtMessage(t, ctx, conn)
		respObj, ok := resp.Raw["response"].(map[string]any)
		require.True(t, ok)
		respAudio, ok := respObj["audio"].(map[string]any)
		require.True(t, ok)
		respAudioOutput, ok := respAudio["output"].(map[string]any)
		require.True(t, ok)
		_, respHasSpeed := respAudioOutput["speed"]
		require.False(t, respHasSpeed, "给语速时 response.create 的 audio.output 也不应带 speed")
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":  "response.output_audio.delta",
			"delta": base64.StdEncoding.EncodeToString([]byte{0x01, 0x02}),
		})
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":     "response.done",
			"response": map[string]string{"status": "completed"},
		})
	})
	defer upstream.Close()

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{BaseURL: upstream.URL, APIKey: "sk-test", Model: "gpt-realtime-2.1-mini", Voice: "alloy"}, nil).AnyTimes()

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "speed", "speed": 2.0})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.SynthesizeSpeech(c))
	require.Equal(t, http.StatusOK, rec.Code)
	require.NotNil(t, gotSpeed)
	require.Equal(t, 1.5, *gotSpeed, "语速超过上限应夹到 1.5")
}

func TestAIHandler_SynthesizeSpeech_RealtimeErrorEvent(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	upstream := realtimeUpstream(t, func(conn *websocket.Conn, r *http.Request) {
		ctx := context.Background()
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]string{"type": "session.updated"})
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":  "error",
			"error": map[string]string{"message": "boom"},
		})
	})
	defer upstream.Close()

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{BaseURL: upstream.URL, APIKey: "sk-test", Model: "gpt-realtime-2.1-mini", Voice: "alloy"}, nil)

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "fail"})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.SynthesizeSpeech(c))
	require.Equal(t, http.StatusBadGateway, rec.Code)
	require.Contains(t, rec.Body.String(), "boom")
}

func TestAIHandler_SynthesizeSpeech_RealtimeDoneNotCompleted(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	upstream := realtimeUpstream(t, func(conn *websocket.Conn, r *http.Request) {
		ctx := context.Background()
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]string{"type": "session.updated"})
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":     "response.done",
			"response": map[string]string{"status": "failed"},
		})
	})
	defer upstream.Close()

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{BaseURL: upstream.URL, APIKey: "sk-test", Model: "gpt-realtime-2.1-mini", Voice: "alloy"}, nil)

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "fail"})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.SynthesizeSpeech(c))
	require.Equal(t, http.StatusBadGateway, rec.Code)
	require.Contains(t, rec.Body.String(), "failed")
}

func TestAIHandler_SynthesizeSpeech_RealtimeEmptyAudio(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	upstream := realtimeUpstream(t, func(conn *websocket.Conn, r *http.Request) {
		ctx := context.Background()
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]string{"type": "session.updated"})
		_ = readRtMessage(t, ctx, conn)
		writeRtMessage(t, ctx, conn, map[string]any{
			"type":     "response.done",
			"response": map[string]string{"status": "completed"},
		})
	})
	defer upstream.Close()

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{BaseURL: upstream.URL, APIKey: "sk-test", Model: "gpt-realtime-2.1-mini", Voice: "alloy"}, nil)

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "empty"})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.SynthesizeSpeech(c))
	require.Equal(t, http.StatusBadGateway, rec.Code)
	require.Contains(t, rec.Body.String(), "empty audio")
}

func TestAIHandler_SynthesizeSpeech_LegacyModelOnOfficialHostRoutesRealtime(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()

	// 替换握手 stub：捕获实际 dial URL，避免真的连到 api.openai.com。
	oldDial := *handler.RealtimeDial
	defer func() { *handler.RealtimeDial = oldDial }()
	var dialURL string
	*handler.RealtimeDial = func(ctx context.Context, u string, opts *websocket.DialOptions) (*websocket.Conn, *http.Response, error) {
		dialURL = u
		return nil, nil, io.EOF
	}

	mockService := mock.NewMockAIService(ctrl)
	mockService.EXPECT().
		GetTTSConfig(gomock.Any(), gomock.Any()).
		Return(service.TTSConfig{BaseURL: "https://api.openai.com/v1", APIKey: "sk-test", Model: "tts-1", Voice: "alloy"}, nil)

	h := handler.NewAIHandlerHelper(mockService)
	e := newTestEcho()
	req := newJSONRequest(http.MethodPost, "/tts", map[string]any{"text": "legacy"})
	c, rec := newTestContext(e, req)
	require.NoError(t, h.SynthesizeSpeech(c))
	require.Equal(t, http.StatusBadGateway, rec.Code)

	u, err := url.Parse(dialURL)
	require.NoError(t, err)
	require.Equal(t, "wss", u.Scheme)
	require.Equal(t, "api.openai.com", u.Host)
	require.Equal(t, "/v1/realtime", u.Path)
	require.Equal(t, "gpt-realtime-2.1-mini", u.Query().Get("model"), "旧 tts-1 应被改写为 Realtime 默认模型")
}
