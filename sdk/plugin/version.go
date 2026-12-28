package plugin

// SDKVersion 本 SDK 的语义版本（SemVer 2.0.0，三段，不带 `v` 前缀）。
//
// 发版纪律：SDK 随宿主仓 `sdk/` 目录以 Go 子目录 module 形式发布，tag 形如
// `sdk/vX.Y.Z`（见 docs/plugins/README.md「SDK 怎么引用」）。打这个 tag 时，
// 本常量必须与 tag 中的版本号一致；SDK 有破坏性改动就 bump minor/major。
//
// 注意：集合树集成 / 打最终 tag 时，主代理可能把这里 bump 到最终 tag 版本，
// 不要在本文件写死与 tag 不一致的值。当前对应 tag：sdk/v0.1.3。
//
// 本批（remote.access 远程访问）新增权限词、/remote-access 路由与 RemoteAccessProvider 契约，
// 已 bump 到 0.1.4 待发版；合并后打 sdk/v0.1.4 tag 前不要改动。
const SDKVersion = "0.1.4"
