# 插件系统升级 · 设计与路线（2026-12-31）

本文件登记 Krss 插件系统升级第一批（A–E）的已锁定契约、扩展语法变化，以及后续批次（F–K）的路线预留。代码由并行子代理在集合树实现；本文档只记录契约与方向，**不代表已实测、已全覆盖**，实测证据待集合树验收后补到 `docs/dev/evidence/plugin-upgrade-20261231/`。

## 1. 背景与目标

第一批聚焦三件事：

- **开放扩展语法**：贡献图标支持插件包内资产，消灭「图标名只能命中宿主白名单」的静默失效；
- **消灭静默失效**：refresh 名单前后端同源、组件树归一化优雅降级、`manifest.capabilities` 定位澄清；
- **可解释诊断 + 结构化错误码**：诊断给出「为什么没显示 / 没生效」的 issues，动作结果带标准错误码与恢复引导；补一条批量入库汇总事件。

纪律：旧插件零改动、旧行为不变；运行期失败一律静默回退不拒装，conformance 开发期严格报错。

## 2. 本批范围（A–E，按契约落地）

### A. 贡献图标支持插件包内资产

- 贡献 `icon` 两种写法：
  - **内置 lucide 图标名**：语法 `^[a-z0-9][a-z0-9-]*$`，仅 `frontend/src/plugins/icon-names.ts` 白名单内有效；未知名回退不显示。
  - **插件包内相对路径**：如 `icons/bilibili.svg`、`assets/logo.png`；扩展名 `.svg/.png/.jpg/.jpeg/.webp/.gif/.ico/.avif`；拒绝外链 URL、绝对路径、`..` 穿越、symlink。
- **回退语义**：未知名、文件缺失、读取失败、非法名静默回退（不显示 / 默认图标），不拒装、不报错、不阻塞其余贡献。
- **公开只读路由**：`GET /api/plugin-icons/:id/assets/*path`，从已安装插件目录读图；2MB 上限、`nosniff`、SVG CSP 禁脚本、404 不泄漏路径。
- **覆盖位置**：area 贡献、modal 标题 / 底栏、RowAction、组件树（含空态图标）、DeclarativePanel / DeclarativeUI 动作、legacy `Contribution`、`manifest.icon`、`badges[].icon`。
- **SDK / conformance**：`plugin.IsIconAssetPath` / `plugin.IsBuiltinIconNameSyntax`；conformance 校验路径合法，可选传 `PluginDir` 时校验文件存在。

### B1. refresh 名单同源

- 语义名固定五个：`entries`、`feeds`、`filters`、`views`、`decorations`；名单外值运行期被前端静默忽略。
- SDK `plugin.RefreshTargets` / `plugin.ValidRefreshTarget`；conformance 对声明中的未知 refresh 值报错。

### B3. 组件树归一化优雅降级

- **运行期归一化**：未知组件节点跳过（保留其余合法节点）；超 8 层 / 超 200 节点截断并 warn；area 贡献不再因组件树问题整条丢弃。
- **conformance**：仍用严格 `ValidateComponentTree` 报错，让作者在开发期发现问题。两条口径并存，互不矛盾。

### B4. `manifest.capabilities` 定位澄清

- `manifest.capabilities` 仅是 manifest 声明标签，**已废弃、不参与 RPC 能力派发**；真正能力看进程 `/meta.capabilities` 自报。
- 诊断比对两者，不一致列 `capability.mismatch` issue；不构成 conformance 硬失败（旧插件标签与 `/meta` 允许不同）。

### C1. 诊断 issues

- `GET /api/plugins/:id/diagnostics` 新增 `issues: PluginDiagnosticIssue[]`，结构 `{scope, subject?, code, severity, params?}`；空数组序列化为 `[]`。
- 覆盖：未知 / 非统一 area 贡献、归一丢弃原因、缺授权 / 未知权限词 / 缺失 host、未知 replaces、SDK / 宿主版本不兼容、依赖缺失 / 未启用、capabilities 不一致、icon 资产缺失。
- 隐私红线：issues 与诊断结构化字段不含设置值、凭证、Cookie、Token、代理配置等敏感值（详见 [security.md](../plugins/security.md) §2.5.3）。

issue code 表：

| code | 含义 |
| --- | --- |
| `area.unsupported` | 声明了宿主不支持的 area / 表面 |
| `area.not_unified` | 非统一形态的 area 贡献，未走统一归一 |
| `area.dropped` | 归一化丢弃 / 降级的贡献及原因 |
| `permission.missing` | 贡献 / 能力所需权限未授权 |
| `permission.unknown` | 声明了未知权限词 |
| `permission.host_missing` | 授权对照缺少宿主侧必要项 |
| `replaces.unknown` | 声明了未知 replaces 目标 |
| `compatibility.sdk_newer` | 插件 SDK 版本新于宿主可兼容范围 |
| `compatibility.host_older` | 宿主版本低于 `minHostVersion` |
| `dependency.missing` | 必选依赖未安装 |
| `dependency.disabled` | 依赖已安装但未启用 |
| `capability.mismatch` | manifest 标签与 `/meta.capabilities` 自报不一致 |
| `icon.missing` | 图标资产文件缺失 / 不可读 |

### C2. 结构化错误码

- `InvokeResult` 新增可选 `errorCode`（`json:"errorCode,omitempty"`）；标准码 `not_configured` / `auth_expired` / `rate_limited` / `upstream_error`；SDK `plugin.ErrorCode*` / `ErrorCodes` / `ValidErrorCode`。
- 前端恢复引导：`not_configured` → 去设置补齐；`auth_expired` → 去授权 / 凭证；`rate_limited` → 稍后重试；`upstream_error` → 可重试。
- 未知 code 忽略、保持原 `message`；旧插件无 `errorCode` 行为不变。

### D. 批量入库汇总事件

- 新增事件 `entries.bulk_changed`，载荷 `{op, count, source?}`：
  - `op=opml_import`：OPML 导入完成；
  - `op=backup_restore`：备份恢复完成；
  - `count`：本次入库条目数；`source?`：可选来源备注。
- **已覆盖路径**：OPML 导入、备份恢复，完成后各发一次汇总。
- **未覆盖 / 未改动**：规则引擎派生、MCP、同步源回写等其它批量 / 派生路径仍不逐条发 `entry.created`，也暂不发汇总事件。`refresh_service.saveEntries()` 与 `feed_service.Add()` 两条既有入库路径的逐条 `entry.created` 保留不变。

### E. 文档、设计路线与任务登记

- 同步更新 `docs/plugins/` 下 manifest / protocol / ui / security / README / go-api 相关章节；新增本设计文档；任务登记 `docs/dev/todo.md`。

## 3. 契约变化对照

| 位置 | 旧口径（基线） | 新口径（第一批） |
| --- | --- | --- |
| 贡献 `icon` | 仅宿主图标白名单名，未知名不渲染 | 内置名或包内资产路径；缺失 / 非法静默回退，不拒装 |
| `refresh` | 五个值前端隐式消费，文档未列名单，未知名被静默忽略 | 名单同源收敛到 SDK；conformance 校验未知值报错 |
| 组件树归一化 | 校验失败整条 area 贡献丢弃 | 未知节点跳过、超限截断 warn；conformance 仍严格报错 |
| `manifest.capabilities` | 文档标注「宿主不读」，易被误以为生效 | 明确废弃、不参与派发；不一致列 `capability.mismatch` 诊断 issue |
| 诊断响应 | 版本 / 兼容性 / 权限 / 依赖 / 占用 / 日志尾部 | 另增 `issues` 数组（不含敏感值） |
| 动作结果 | `message` / `level` 文案 | 另增可选 `errorCode` 标准码与恢复引导 |
| 事件 | 17 类，批量路径不逐条发事件 | 增 `entries.bulk_changed` 汇总事件（仅 OPML 导入 / 备份恢复） |

## 4. 后续路线（未实现 / 待拍板）

> 以下均属后续批次，**本批未实现**；方向登记于此，具体设计与验收待各批启动时再展开。

### F. 沙箱自绘页扶正为默认逃生舱（部分文档先行）

- 现状：`views` custom / `pageModal` / 富面板 `page` 已可承载自绘页面，bridge v2 能力见 [ui.md](../plugins/ui.md)。
- 待做：核查现有能力清单，找出仍逼作者「回宿主加 area」的通用小缺口并补齐（破坏性协议不动）；文档写清「什么时候优先自绘、与声明式怎么选」；最小可运行模板；与 J 的脚手架衔接。
- 状态：文档口径已在 `ui.md`「沙箱自绘页」小节落地；能力缺口核查与模板脚手架**未实现**。

### G. 声明式外部运行时 cli-json

- 在现有「Go 二进制 + Unix socket HTTP 协议」之外，新增一类「声明式 JSON 清单包装外部 CLI」的运行时（命名 `cli-json`，与 manifest 字段风格协调）。
- 先选一个契约最清晰的现有用例做深（同步源 / 收藏源 / 翻译源之一，待评估拍板）：manifest 声明命令参数数组（不经 shell）、超时、输出 JSON 映射到该契约的 SDK 结果结构。
- 安全边界：无 shell 拼接、参数注入边界、最小环境变量、输出大小上限、退出码 → 结构化错误（可映射 SyncError / errorCode）；设置值 / 凭证不进日志；CLI 自行出网宿主拦不住，需在权限 / 文档明确约束。
- 状态：**未实现 / 待拍板**（用例选型、出网约束口径待确认）。

### H. 能力派发正式化 + 插件间互调 / 自定义 capability key

- 现状：`POST /api/plugins/:id/capabilities/<key>` 已有，但只认宿主权限词；SDK capability 词白名单 13 词；插件不能自定义 key、不能互调。
- 待做：
  1. 插件自定义命名空间 capability key（如 `<pluginId>.<name>`），与内置词共存、向后兼容；manifest / SDK 声明 provides，校验字符集 / 长度，`/capabilities/<key>` 可派发；
  2. 插件间互调至少一条真实路径（SDK Host 方法或 bridge 方法，选一条做深），带调用方权限与目标启用校验、循环 / 深度限制、超时、错误传递；旧插件零改动。
- 状态：**未实现**。

### I. 声明式数据契约加宽（areas / components）

- 已落地（旧插件零改动，复用既有 16 surfaces / 10 areas / 10 组件）：
  - 查询区声明式 `filters` / `sortOptions` + `pageSize`；游标分页（载荷 `nextCursor` / `hasMore`，动作参数带回 `filters` / `sort` / `cursor`）；
  - 按需详情：`query.detail.action`，点行才二次请求，结果走既有 `data` ResultKind 渲染详情层；
  - 状态：既有 idle / loading 骨架 / empty / error 保留，整页错误态补「重试」按钮，列表底部补「加载更多」；
  - 字段补缺：面板行内动作 `disabled`（不可点、不调插件）。
- 既有能力复用、未重复造：刷新走结果 `refresh` 失效缓存；复制走 linkResult / info 项 `copyable`；宿主内导航（条目 / 视图 / 设置 / 外链）仍走沙箱 bridge `navigate` 与既有 ResultKind，本批未为声明式动作新增宿主内导航通道。
- 状态：**部分实现**；声明式动作的宿主内 `navigate` 通道待后续批次接路由 plumbing。

### J. 作者工具链

- 仓内提供作者侧最小 CLI（如 `sdk/cmd/krss-plugin`）：`init` 脚手架（manifest + 入口 + conformance 测试，至少 2 种模板，衔接 F 自绘页模板）、`validate`（静态校验 id / semver / 权限词 / refresh 名单 / 图标资产路径存在 / 必填项 / areas conformance 规则）、`test` 辅助（`go test` 包装或契约断言 helper，能跑真实 action / capability 并断言结果 kind / refresh / errorCode 合法）。
- 状态：**未实现**；若范围过大只能落 2 个命令，`validate` 与契约断言 helper 必须落地。

### K. 权限逐项撤销与升级重批核查

- 现状线索：主树已有 `plugin_grants.go`（revocation、consent 快照）与设置页权限确认流程。
- 待做：核查撤销 / 重批 / 单个开关是否接全，有缺口再修；已验证无缺口则在报告写「主树已有，已验证」。
- 状态：**待核查**。

## 5. 边界与不做项

- 本批不改变进程 / 权限 / 沙箱隔离模型，不做插件间互调、自定义能力 key、外部 CLI 运行时（见 §4）。
- 事件不宣称全覆盖：除 OPML 导入 / 备份恢复外的批量路径仍无逐条事件（见 §2 D）。
- 文档内引用的 SDK 函数名、issue code、事件载荷以集合树最终实现为准；若实现侧命名调整，文档需同步修订。
