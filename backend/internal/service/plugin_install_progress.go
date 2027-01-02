package service

import "context"

// 插件安装阶段（通过 context 注入回调，流式安装接口据此推送真实进度）。
const (
	InstallStageLocating    = "locating"
	InstallStageDownloading = "downloading"
	InstallStageVerifying   = "verifying"
	InstallStageInstalling  = "installing"
	InstallStageFinalizing  = "finalizing"
	InstallStageDone        = "done"
)

// InstallProgress 安装过程中的一条进度事件。
// Percent 为 0-100 的整体进度；DownloadedBytes / TotalBytes 仅在下载阶段填充，
// TotalBytes=0 表示服务端与索引都没给出包大小（前端据此退回不确定进度动画）。
type InstallProgress struct {
	Stage           string `json:"stage"`
	Percent         int    `json:"percent"`
	DownloadedBytes int64  `json:"downloadedBytes,omitempty"`
	TotalBytes      int64  `json:"totalBytes,omitempty"`
}

// InstallProgressFunc 安装进度回调；同一请求内同步调用，调用方需自行保证写入并发安全。
type InstallProgressFunc func(InstallProgress)

type installProgressContextKey struct{}

// WithInstallProgress 给安装请求注入进度回调（流式接口使用；普通同步接口不注入则零开销）。
func WithInstallProgress(ctx context.Context, fn InstallProgressFunc) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, installProgressContextKey{}, fn)
}

func reportInstallProgress(ctx context.Context, progress InstallProgress) {
	if ctx == nil {
		return
	}
	fn, _ := ctx.Value(installProgressContextKey{}).(InstallProgressFunc)
	if fn == nil {
		return
	}
	if progress.Percent < 0 {
		progress.Percent = 0
	}
	if progress.Percent > 100 {
		progress.Percent = 100
	}
	fn(progress)
}
