# 外部进程协议（Unix socket + JSON）

外部插件由宿主拉起后可执行文件，监听宿主指定的 Unix socket。协议版本为 **v1**（`apiVersion: 1`）；它与前端沙箱 postMessage bridge（当前 v2）是两套独立协议，各自演进。

## 连接与鉴权

- socket 路径：`KRSS_PLUGIN_SOCKET`（宿主创建在 `plugins/<id>/plugin.sock`，权限 0600）。
- token：`KRSS_PLUGIN_TOKEN`，**每个请求**都必须带 `X-Krss-Plugin-Token` 头，否则 401。
- 插件 id：`KRSS_PLUGIN_ID`，宿主以此覆盖 `/meta` 里的 `id` 并强制 `builtin=false`。
- 宿主 API 基址：`KRSS_PLUGIN_API`（插件需要回调宿主时使用）。
- 不开 TCP、不监听局域网。

## 端点

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/ready` | 就绪探针，200 即就绪 |
| GET | `/meta` | Meta + 扩展点清单 + `apiVersion` |
| GET | `/settings` | 读插件设置 `{"values":{...}}` |
| PUT | `/settings` | 覆盖设置 `{"values":{...}}` |
| POST | `/actions/<actionId>/execute` | 执行动作 |
| POST | `/actions/<actionId>/test` | 动作自测 |
| POST | `/actions/<actionId>/invoke` | 界面直调 |
| POST | `/entry-processors/<id>` | 阅读期处理 |
| POST | `/fetch-classifiers/<id>` | 抓取失败归类 |
| POST | `/decorate` | 正文装饰 |
| POST | `/feed-icon` | 订阅源图标（`{feed}` → `{icon}` / `{error}`；插件声明 `feed-icon` 能力时宿主才问） |
| POST | `/readability/match` | 这份原文 URL 是否由本插件抽正文（`{url}` → `{match}`） |
| POST | `/readability/extract` | 抽正文（`{url, body(base64)}` → `{html}` / `{error}`） |
| POST | `/original-site/match` | 这个站点是否由本插件接管（`{url}` → `{match}`） |
| POST | `/original-site/render` | 原文整页转可内嵌文档（`{url, body(base64)}` → `{html}` / `{error}`） |
| POST | `/public` | 匿名公开只读路由转发（`PublicHTTPProvider`；宿主只在插件已启用、已授权 `public:http` 且 `/meta.capabilities` 自报 `public-http` 时调用） |
| GET | `/ui/<path>` | 插件自带界面资源 |
| GET | `/remote-access` | 远程访问状态快照（`RemoteAccessProvider`；宿主只在插件声明并获授权 `remote.access` 时问） |

`/feed-icon`、`/readability/*`、`/original-site/*`、`/public`、`/remote-access` 等扩展点端点是**按能力门控**的：`/meta` 的 `capabilities` 没声明对应项，宿主根本不会发这些 RPC（`remote.go` 先查自报能力 / `CapabilityReporter` 再连 socket），所以没实现这些接口的插件不受影响。`/decorate` 与 `/ui/` 不走这套门控：前者未实现时回空数组，后者由 `ui:custom` 权限和 `UIAssets` 接口共同决定。

SDK `sdk.Serve(ctx, p)` 已实现上述全部路由，插件作者只需要实现 Go 接口。下面给出协议报文，便于非 Go 实现或调试。

## GET /meta

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "description": "一句话说明",
  "version": "0.0.1",
  "builtin": false,
  "apiVersion": 1,
  "actions": [
    {"actionId": "notify", "label": "发通知", "fields": [
      {"key": "url", "label": "地址", "type": "text", "required": true}
    ]}
  ],
  "sections": [
    {"id": "main", "title": "设置", "fields": []}
  ],
  "entryProcessors": [{"id": "marker"}],
  "fetchClassifiers": [{"id": "rsshub"}],
  "capabilities": ["decorator", "feed-icon", "readability", "original-site", "ui"]
}
```

`capabilities` 由 SDK 按插件实际实现的接口自动推导，取值有 `ui`（`UIAssets`）、`decorator`（`RenderDecorator`）、`feed-icon`（`FeedIconProvider`）、`readability`（`ReadabilityExtractor`）、`original-site`（`OriginalSiteRenderer`）、`remote-access`（`RemoteAccessProvider`）、`public-http`（`PublicHTTPProvider`）等，插件不用手写。

宿主校验 `apiVersion`；不匹配时拒绝启动该插件（不进入崩溃重启循环）。

## 设置

```json
GET /settings  →  {"values": {"token": "abc"}}
PUT /settings  ←  {"values": {"token": "abc"}}
PUT /settings  →  {"values": {"token": "abc"}}
```

`PUT` 是**整体覆盖**：请求体里没出现的键会被删掉，写完回一份新的全量 `values`。SDK 把设置写到插件目录下的 `settings.json`（0600，先写临时文件再 rename）。外部插件不直接写 Krss 数据库。

`/settings` 这条 RPC 返回的是**原始值**；把敏感字段换成 `***` 是宿主（后端 service 层）在返回给前端时做的，不在这条协议里。

## 远程访问（remote.access）

插件在 manifest 声明 `permissions: ["remote.access"]` 并实现 `plugin.RemoteAccessProvider`（Go：`RemoteAccess(ctx) RemoteAccessStatus`）后，SDK 自动提供 `GET /remote-access` 并在 `/meta` 里自报 `capabilities: [..., "remote-access"]` 与 `remoteAccess: true`。宿主只在**已启用且已授权**时调用，单次超时 1.5s，失败只把该插件降级为 `error`。

```json
{
  "state": "running",
  "message": "隧道已运行",
  "endpoints": [
    { "label": "临时隧道", "url": "https://demo.trycloudflare.com", "kind": "public" }
  ]
}
```

- `state`：`unconfigured` | `starting` | `needs_login` | `running` | `error` | `stopped`（宿主另加 `disabled` / `unauthorized` 两态，不来自插件）。
- `endpoints[].kind`：`public`（公网）| `tailnet`（Tailnet 内）| `login`（登录引导链接，不是 Krss 访问地址）。
- 实现方必须**只读内存快照**、并发安全、不阻塞；**不许**把 token / authKey 等凭据写进 `message` 或 `endpoints`（这些字段会下发到前端）。
- 实现该接口（或宿主注入 `KRSS_PLUGIN_REMOTE_ACCESS=1`）的长驻隧道插件，SDK 与宿主包装进程跳过累计 CPU / 地址空间两项 rlimit（保留 NOFILE / FSIZE / NPROC），macOS 沙箱额外放行回环出站 / 回环入站 / 本地地址绑定，fork 拒绝与文件隔离不变。

## 公开只读路由（public.http）

插件在 manifest 声明 `public:http` 权限与 `publicRoutes`（见 [manifest.md](manifest.md#publicroutes)），并实现 `plugin.PublicHTTPProvider` 后，SDK 自动提供 `POST /public` 并在 `/meta.capabilities` 自报 `"public-http"`。

```json
POST /public
← {
    "method": "GET",
    "path": "/t/abc/json",
    "query": "x=1",
    "headers": {"Accept": "application/json", "Accept-Language": "zh-CN"},
    "baseUrl": "https://krss.example"
  }
→ {
    "status": 200,
    "contentType": "application/json; charset=utf-8",
    "headers": {"Content-Language": "zh-CN"},
    "body": "<base64 或 JSON 数组字节>"
  }
→ {"error": "token expired"}
```

字段说明：

- `method`：只可能是 `GET` 或 `HEAD`；`path` 是去掉公开前缀后的相对路径（以 `/` 开头，已由宿主拒绝 `//`、`.`、`..` 与含 NUL / 反斜杠的形态）；`query` 是原始查询串（不含 `?`）。
- `headers`：只透传白名单 `Accept` / `Accept-Language` / `User-Agent` / `If-None-Match` / `If-Modified-Since`（值 ≤ 512 字节）；Cookie、Authorization、X-Forwarded-* 等一律不转给插件。
- `baseUrl`：宿主按当前请求推导的对外 origin（如 `https://krss.example`，无尾斜杠），供插件拼完整分享链接；推导不出时为空串。
- 响应：`status` 为空/0 按 200；必须为合法 HTTP 状态码（100–599）；`contentType` 为空时回落 `text/plain; charset=utf-8`；`headers` 仅允许 `Content-Language`；`body` ≤ 4 MiB（超限宿主按 502 处理）。
- 宿主侧统一行为：仅 `GET`/`HEAD`（其它方法 405 + `Allow: GET, HEAD`）；安全头固定覆盖（`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`、`Cache-Control: no-store`）；HEAD 返回同头但不写 body。
- 限额与错误：单次超时 10s；令牌桶限流按「插件 id + 客户端 IP（只认 RemoteAddr，不信 X-Forwarded-For）」60 次/分钟、突发 20，超限 429 + `Retry-After`；插件不存在 / 停用 404，未授权 `public:http` 403，未实现 `PublicHTTPProvider` / 自报无 `public-http` 501，插件报错、超时或响应超限 502。

SDK 的 `sdk.Host` 提供只读数据 helper（见下），外部插件用 `sdk.NewHost()` 读取宿主数据；`ServePublic` 的请求/响应结构与 `plugin.PublicHTTPRequest` / `PublicHTTPResponse` 一致。

## 插件自有数据（回调宿主）

插件进程通过 `KRSS_PLUGIN_API` 基址回调宿主读写自己的键值；注入的 token 只放行 `/api/plugins/<自己>/data/*`，别人的 collection 连路径都拼不出来。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/plugins/:id/data/:collection?entryId=&prefix=&limit=` | 列该 collection 的键值（`?prefix=` 前缀过滤，`?limit=` 缺省 200、上限 1000） |
| GET | `/api/plugins/:id/data/:collection/:key?entryId=` | 读单个键 |
| PUT | `/api/plugins/:id/data/:collection/:key?entryId=` | 写 / 覆盖一个键 |
| DELETE | `/api/plugins/:id/data/:collection/:key?entryId=` | 删单个键（不存在算成功） |
| DELETE | `/api/plugins/:id/data/:collection?entryId=` | 删整个 collection（只清当前作用域） |

- `entryId` 缺省 / 0 = 插件级作用域；非 0 = 条目级作用域。条目之间数据隔离：列、删 collection、删键都只作用于当前条目，条目 A 读不到条目 B 写的键；不带 `entryId` 的旧调用行为零变化。非数字 / 负数回 400。
- 响应：读单键 `{"key": "...", "value": "..."}`；列键值 `{"values": {"k": "v"}}`；写 / 删成功 200 / 204。
- 停用插件 409，未知插件 404；值 ≤ 256KB，键 ≤ 200 字节，每插件键数有配额。

## 宿主只读数据 API（插件 token 域）

插件进程用 `X-Krss-Plugin-Token` 回调宿主的通用只读数据端点，路径形如 `/api/plugins/<自己>/host/*`；中间件只放行自己的插件 id 且仅这四个固定端点（不开放子路径），其余路径仍要登录态 JWT。每个端点都校验插件已启用且用户已授予对应权限：

| 方法 | 路径 | 所需权限 | 返回 |
| --- | --- | --- | --- |
| GET | `/api/plugins/:id/host/feeds` | `feeds:read` | `{"feeds":[{"id","title","url","siteUrl","folderId","type","sourceType"}]}` |
| GET | `/api/plugins/:id/host/folders` | `feeds:read` | `{"folders":[{"id","name","parentId"}]}` |
| GET | `/api/plugins/:id/host/filters` | `filters:read` | `{"filters":[{"id","name","kind","enabled"}]}`（`kind`: `view` 智能文件夹 / `rule` 规则） |
| GET | `/api/plugins/:id/host/entries` | `entries:read`（`content` 需 `entries:full`） | `{"entries":[{"id","feedId","feedTitle","title","url","author","publishedAt","summary","content?"}]}` |

`host/entries` 的查询参数（四个目标必须且只能给一个）：

- `view=article|picture|notification|social|video|podcast|recommended`：与宿主内容视图同口径；`recommended` 走推荐服务，推荐服务不可用时明确返回 503。
- `folderId=<id>`：范围 = 该文件夹整棵子树（含自身与后代文件夹）。
- `filterId=<id>`：只接受 `filters.kind = view` 的智能文件夹；规则 id 返回 404。
- `feedIds=1,2,3`：可重复或逗号分隔，最多 100 个；已删除 / 查不到的订阅跳过；结果跨订阅去重后按发布时间倒序（同刻按 id 倒序，无时间排最后）。
- `limit`：默认 50，上限 100；必须是正整数。

响应字段：`summary` 为纯文本（HTML 去标签后截断 300 字符，超出加 `…`）；`content` 仅在已授予 `entries:full` 时下发（优先可读正文，否则原始正文，不截断）；`publishedAt` 为 UTC RFC3339。不返回任何凭证、代理配置、正文以外的订阅私有字段。

错误：插件不存在 404；停用 / 未授权对应权限 403；目标文件夹 / 视图不存在 404；参数非法（目标缺失/冲突、未知视图、非法 id、超 100 个订阅）400；推荐/数据服务不可用 503。SDK `sdk.Host` 提供 `HostFeeds/HostFolders/HostFilters/HostEntries` 客户端 helper。

## 授权对照（前端 ↔ 宿主）

`GET /api/plugins/:id/grants` 返回一个插件的「声明 vs 已授权」对照；`PUT /api/plugins/:id/grants` 整份替换授权。形状向后兼容：旧客户端忽略新增字段，旧请求体只带 `capabilities` / `hosts` 也能跑。

GET 200 字段：既有 `declared` / `granted` / `hostsDeclared` / `hostsGranted` / `unknownCapabilities` / `sources`；新增：

- `replacesDeclared`：声明的已知可替换设施（申请，未授权不生效）。
- `replacesGranted`：已授权的可替换设施。
- `unknownReplaces`：声明里不在宿主词表内的词（面板标未知、禁授权）。
- `replacesConflicts`：可替换设施目标 → 声明它的插件 id 列表（含本插件）；同一目标被多个插件声明时前端标冲突。
- `sources` 的 key 除 `capability:<词>`、`host:<域名>` 外，新增 `replace:<目标>`。

PUT body：`{"capabilities": [], "hosts": [], "replaces": []}`。只能给 manifest 声明过的项，越出声明（含未知 / 未声明的 replace 目标）后端 400；内置插件不接受逐条授权（409）。`replaces` 即授权 `core.readability` 这类替换设施；**未授权的 replaces 不接管任何设施**，未声明 replaces 的既有插件行为不变。门禁同时覆盖正文抽取与 `original-site` 渲染两条阅读链路：未授权 `core.readability` 的插件在两条链路都不被询问。

## 动作

`POST /actions/<id>/execute`

```json
← {"Filter": {...}, "Feed": {...}, "Entry": {...}, "Config": {"note": "hi"}}
→ {}
→ {"error": "地址没填"}
```

`ActionRequest` 的四个字段没有 json tag，宿主发出的键就是 Go 字段名（首字母大写）；`encoding/json` 解字段名不区分大小写，所以手写小写的 `filter`/`feed`/`entry`/`config` 也认。插件回了 `{"error": "..."}` 就等于执行失败，宿主按插件报错处理。

`POST /actions/<id>/test`：请求体 `{}`，成功 `{}`，失败 `{"error":"..."}`。

`POST /actions/<id>/invoke`（界面直调）：

```json
← {
    "surface": "entry.contextmenu",
    "selection": {"entryIds": ["2124014887091834880"], "feedIds": []},
    "config": {"text": "..."},
    "entries": [...],
    "feeds": [...],
    "filter": {...},
    "baseUrl": "https://krss.example"
  }
→ {"message": "已导出", "level": "success", "refresh": ["entries"], "files": [
    {"filename": "krss/2026-11-21 标题.md", "content": "...", "mime": "text/markdown"}
  ]}
```

注意：条目/订阅 id 是 19 位整数，宿主一律用 **JSON 字符串**传，避免 JavaScript 精度丢失；SDK 的 `Selection.UnmarshalJSON` 也兼容数字形式。`selection` 字段可含 `entryIds`、`feedIds`、`filterId`、`folderId`、`viewId`、`textRange`（`folder.contextmenu` 填 `folderId`，`filter.contextmenu` 填 `filterId`）。

`baseUrl` 是当前请求推导出的对外 origin（宿主按 Host / 代理头注入，无尾斜杠；推导不出为空串），插件用它拼完整公开链接，不是用户输入。`InvokeResult` 的 `kind: "dialog"` 结果载荷（`payload`）支持可选 `copy` 字符串：有值时宿主在对话框渲染「复制」按钮（复制该文本），无值时与旧行为一致。

`InvokeResult` 的 `kind: "pageModal"` 是通用富页面模态框：`payload` 为 `{ "title": string, "page": string, "size"?: "sm"|"md"|"lg", "context"?: object }`。宿主在 App 顶层用插件模态框（桌面居中 / 移动底部抽屉）加载 `/api/plugins/<id>/ui/<page>` 沙箱页面，并把 `context` 原样经 `host:init.context` 注入；`page` 必须是插件 `ui/` 目录下的安全相对路径（禁止绝对路径、`..`、反斜杠与协议）。页面用 `krss.close()` 请求宿主关闭模态框。适合右键菜单等「一点就卸载」的触发器：模态框挂在全局容器，不随菜单卸载。
## 扫码登录（qr 动作）

`result: "qr"` 的动作走通用扫码协议（契约 v2 §4.4，详见 [通用化-契约-v2.md](通用化-契约-v2.md) §7）：

- 首动作返回 `{ "kind": "qr", "payload": { "image", "expiresAt", "poll": { "actionId", "params", "intervalMs" }, "statusMap" } }`；
- 宿主按 `poll.actionId` 轮询，轮询结果 `{ "status", "message", "redirect", "credentials": { "site", "values" } }`；`success` 时宿主把 `credentials.values` 落到站点凭证库（规范键 `site.<site>.credentials` 的字段表 `{field: value}`，字段名通用、跨插件共享）；
- 动作在 `settings.schema` 上用 `loginSite` 标注登录站点；宿主 `GET /api/plugins/login-actions` 据此把登录入口下发给收藏页，宿主不做站点特判。

## 阅读期处理

`POST /entry-processors/<id>`

```json
← {"feed": {...}, "entry": {...}}
→ {"entry": {...}}
→ {"error": "..."}
```

## 抓取失败归类

`POST /fetch-classifiers/<id>`

```json
← {"feed": {...}, "statusCode": 403, "bodyHead": "<base64>", "error": "..."}
→ {"message": "需要登录或验证码"}
```

`bodyHead` 是 base64 编码的响应体前若干字节。

## 正文装饰

`POST /decorate`

```json
← {"entry": {...}, "text": "纯文本正文"}
→ {"decorations": [
    {"id": "d1", "start": 5, "end": 8, "style": "highlight", "color": "#ff0", "data": {}}
  ]}
```

`start/end` 是纯文本 rune 下标。宿主校验越界并回填 `data["text"]`。

## 界面资源

`GET /ui/<path>` 返回插件目录里的静态文件。宿主会套 CSP 并放进 `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` iframe；`bridge.js` 由宿主/SDK 提供，插件页面用 `<script src="./bridge.js">` 引入即可。详见 [ui.md](ui.md)。
