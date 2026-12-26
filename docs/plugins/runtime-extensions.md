# 运行时扩展：异步任务 / Provider 注册表 / 流水线（P4-3 / P4-4 / P4-5）

本文描述插件系统在「处理流水线」「Provider 选择」「后台任务」三类运行时扩展点上的宿主侧契约。
内置轨与外部 HTTP 轨同形：同一组可选接口，外部轨方法体走 Unix socket RPC。

SDK 契约在 `sdk/plugin/`：

| 子系统 | SDK 类型 | 文件 |
| --- | --- | --- |
| 异步任务 | `TaskHandler` / `TaskProvider` / `TaskRequest` / `TaskResult` / `TaskDescriptor` | `task.go` |
| Provider 注册表 | `ProviderDescriptor` / `ProviderProvider` / `ProviderRef` | `provider.go` |
| 流水线 | `PipelineStage` / `PipelineProvider` / `PipelineContext` / 阶段常量 | `pipeline.go` |

## 1. 异步任务（P4-3）

### 状态机

`queued → running → done / failed`；`queued / running → cancelled`。
终态：`done`、`failed`、`cancelled`（`plugin.TerminalTaskState`）。

### 插件侧

实现 `TaskProvider`：

```go
type TaskProvider interface {
    TaskHandlers() []TaskHandler
}

type TaskHandler interface {
    HandlerID() string
    Run(ctx context.Context, req TaskRequest) (TaskResult, error)
}
```

`ctx` 带超时与取消信号，阻塞操作必须尊重 `ctx.Done()`；插件不得 panic（宿主会兜底恢复并把任务记为 failed）。

### 宿主侧

- 任务记录持久化在 `plugin_tasks` 表（迁移 78）；worker 池并发上限默认 4，单任务超时默认 60s。
- 提交不阻塞请求线程：落库 `queued` 后立刻返回，worker 后台执行。
- 归属校验：任务记录带 `plugin_id`；查询 / 取消只认属于该插件的任务，跨插件访问按 404 处理。
- 宿主重启后残留的 `queued / running` 任务在启动期统一收口为 `failed`（孤儿任务，错误原因「宿主重启，任务中断」）。
- 任务 panic / 出错 / 超时只隔离到本任务，不影响其他任务与主流程。
- 设置页每个已启用插件卡片内有任务面板：展示状态 / 进度 / 错误与取消按钮；存在非终态任务时轮询，组件卸载停止轮询。

### HTTP 路由（登录态）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/plugins/:id/tasks` | 列该插件的任务 |
| `POST` | `/api/plugins/:id/tasks` | 提交 `{handler, input}`；返回初始状态 |
| `GET` | `/api/plugins/:id/tasks/:taskId` | 查状态 |
| `POST` | `/api/plugins/:id/tasks/:taskId/cancel` | 取消；已终态回 409 |

列表 / 单任务读取 / 取消对不存在的插件回 404（与 `/grants`、`/data/*` 口径一致）；单任务读取与取消还做归属校验，跨插件访问按 404。停用插件仍可列出其历史任务。

外部插件进程侧：`POST /tasks/<handler>`（`plugin.TaskPath`），宿主 worker 后台调用；`/meta` 上报 `taskHandlers` 清单。

## 2. Provider 注册表（P4-4）

### 模型

一个 Provider 描述：`kind`（设施类别）、`id`（同类内唯一）、`label`、`fields`（可选配置字段）、`caps`（能力标签）、`order`（排序）。

实现 `ProviderProvider`：

```go
type ProviderProvider interface {
    Providers() []ProviderDescriptor
}
```

### 选择与生效

- 宿主在设置页按 `kind` 列出当前可用 Provider，用户选择后落库：设置键 `plugin.provider.<kind>`，值为 `ProviderRef` JSON（`{kind, pluginId, id}`）。
- 生效解析时校验选中项仍在当前可用清单里；插件停用 / 卸载 / 重载后它的 Provider 消失，选中项随之回落安全值（空），不保留指向死进程的引用。
- 未接设置仓储时只读当前清单，不落选择。

### HTTP 路由（登录态）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/plugins/providers?kind=` | 列出可用 Provider（可按 kind 过滤），附带 `selected` 标记 |
| `PUT` | `/api/plugins/providers/:kind` | 选择 `{pluginId, id}`；后端校验该项确实存在 |

外部插件通过 `/meta.providers` 上报描述清单。

## 3. 流水线（P4-5）

### 阶段

固定顺序（`plugin.PipelineStages`）：

| 阶段 | 时机 |
| --- | --- |
| `fetch.request` | 发请求前：改请求头 / URL / 跳过抓取 |
| `fetch.response` | 拿到响应后：判定这次抓取是否可信 |
| `extract` | 正文抽取后：清洗 / 抽取正文 HTML |
| `entry.enrich` | 条目入库前：补全标题 / 摘要 / 缩略图 / 作者 |
| `entry.classify` | 条目入库前：分类 / 打标 / 判定是否保留 |
| `rank` | 排序前：调整排序权重 |

### 插件侧

实现 `PipelineProvider`：

```go
type PipelineProvider interface {
    PipelineStages() []PipelineStage
}

type PipelineStage interface {
    StageName() string
    Process(ctx context.Context, req PipelineContext) (PipelineContext, error)
}
```

`PipelineContext` 携带 `Feed`、`Entry` 与阶段间透传的 `Payload`（不透明 JSON）。

### 调度纪律

- 宿主按固定阶段顺序、按插件 ID 稳定顺序调度；单阶段默认超时 2s。
- 单个插件出错 / panic / 超时都隔离：记日志、跳过该阶段，条目保持上一步结果，绝不中断主流程。
- 可观测：失败与 panic 走结构化日志（`module=service, action=pipeline`）。

### 接入的真实链路

两条入库路径都在条目持久化前跑 `entry.enrich` → `entry.classify`：

1. `refresh_service.saveEntries()`（定时刷新 / MCP 同步入库）；
2. `feed_service.Add()` 与 MCP 新建订阅的首批条目入库。

阅读期（条目详情读取链路）在既有 `EntryProcessor` 循环之后，再跑编排器的 `entry.enrich` 阶段（编排器内部已做超时 / panic / 错误隔离）；`entry.classify`、`rank` 仍只在入库 / 排序链路触发，未并入阅读期，后续可再统一调度。

外部插件的流水线阶段走通用能力派发入口 `/capabilities/pipeline.<stage>`，请求载荷为 `PipelineContext`，响应 payload 回写 `entry` / `feed`。

## 错误映射（HTTP）

| 后端错误 | 状态码 |
| --- | --- |
| `ErrInvalid` | 400 |
| `ErrPluginNotFound` / `ErrTaskNotFound` / `ErrTaskHandlerNotFound` | 404 |
| `ErrPluginDisabled` / `ErrTaskAlreadyFinished` | 409 |
| `ErrTaskStorageUnavailable` | 500 |

## 4. 查看原文站点接管（OriginalSiteRenderer）

实现 `OriginalSiteRenderer`（`MatchOriginalSite` / `RenderOriginalSite`）的插件，可把禁止被 iframe 内嵌的站点（如微信公众号）转成 Krss 同源托管的可内嵌页面。宿主侧的接管发现是通用的，不按具体站点硬编码：

- 前端在阅读页加载条目时，向 `GET /api/plugins/original-site?url=<encoded>` 询问该条目原文是否由已启用插件接管；
- 后端按注册表顺序遍历已启用、实现了 `OriginalSiteRenderer` 的插件，首个 `MatchOriginalSite(ctx, parsedURL)` 命中者即接管；空 / 非法 URL、无命中、插件调用异常一律返回 `matched:false`，不报错；
- 响应形状：`{ "matched": true, "pluginId": "<id>" }` 或 `{ "matched": false }`；
- 命中后前端「查看原文」iframe 走同源代理入口 `GET /api/entries/:id/original-site`（由命中插件 `RenderOriginalSite` 渲染）；未命中 / 接口失败 / 未回包则回退直接嵌原 URL，阅读不被这个查询阻塞。

宿主不枚举微信 / B 站等站点，接哪些站点完全由插件声明决定；`replaces` 门禁当前尚未接入这条链路（见 manifest.md 的「门禁覆盖范围」）。
