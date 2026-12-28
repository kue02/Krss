package handler

import (
	"math"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/labstack/echo/v4"
)

// 公开分享端点的限流口径：60 次/分钟、突发 20；只作用于 /share/*，不影响登录 API。
const (
	shareRateLimitPerMinute = 60
	shareRateLimitBurst     = 20
	// 闲置桶清理：超过这段时间没访问的 IP 桶从内存摘掉，防无界增长。
	shareBucketTTL      = 2 * time.Minute
	shareCleanupEvery   = time.Minute
)

type shareBucket struct {
	tokens float64
	last   time.Time
}

// ShareRateLimiter 公开 /share/* 的内存令牌桶（按 IP）。
//
// 键用 RemoteAddr 的 host（直连地址），不信任可伪造的 X-Forwarded-For；
// 互斥锁并发安全；闲置桶定期清理。时钟可注入，便于测试。
type ShareRateLimiter struct {
	mu            sync.Mutex
	buckets       map[string]*shareBucket
	refillPerSec  float64
	burst         float64
	now           func() time.Time
	lastCleanup   time.Time
}

func NewShareRateLimiter(now func() time.Time) *ShareRateLimiter {
	if now == nil {
		now = time.Now
	}
	return &ShareRateLimiter{
		buckets:      map[string]*shareBucket{},
		refillPerSec: float64(shareRateLimitPerMinute) / 60,
		burst:        float64(shareRateLimitBurst),
		now:          now,
		lastCleanup:  now(),
	}
}

// Middleware 挂在 /share 组上：超限回 429 + Retry-After。
func (l *ShareRateLimiter) Middleware() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			host := clientHost(c.Request().RemoteAddr)
			ok, retryAfter := l.allow(host)
			if !ok {
				seconds := int(retryAfter.Round(time.Second).Seconds())
				if seconds < 1 {
					seconds = 1
				}
				c.Response().Header().Set("Retry-After", strconv.Itoa(seconds))
				return c.JSON(http.StatusTooManyRequests, errorResponse{Error: "rate limited"})
			}
			return next(c)
		}
	}
}

func (l *ShareRateLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	l.cleanupLocked(now)

	b, ok := l.buckets[key]
	if !ok {
		b = &shareBucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		b.tokens = math.Min(l.burst, b.tokens+elapsed*l.refillPerSec)
		b.last = now
	}
	if b.tokens >= 1 {
		b.tokens -= 1
		return true, 0
	}
	retryAfter := time.Duration((1-b.tokens)/l.refillPerSec*float64(time.Second))
	return false, retryAfter
}

func (l *ShareRateLimiter) cleanupLocked(now time.Time) {
	if now.Sub(l.lastCleanup) < shareCleanupEvery {
		return
	}
	l.lastCleanup = now
	for key, b := range l.buckets {
		if now.Sub(b.last) > shareBucketTTL {
			delete(l.buckets, key)
		}
	}
}

// clientHost 从 RemoteAddr 取 host；解析失败时整串当键（不读 X-Forwarded-For）。
func clientHost(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil || host == "" {
		return remoteAddr
	}
	return host
}
