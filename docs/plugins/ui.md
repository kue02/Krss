# 界面贡献、视图与沙箱 bridge v1

插件可以往 10 个固定挂点插入界面项，也可以注册整个视图页面。外部插件在 `plugin.json` 的 `contributions` / `views` 里声明；编译进二进制的插件实现 `ContributionsProvider` / `ViewProvider` 后由宿主聚合，两者走同一套结构。

## 10 个挂点（surface）

| Surface | 位置 |
| --- | --- |
| `entry.contextmenu` | 条目右键菜单 |
| `entry.list.toolbar` | 条目列表工具栏 |
| `entry.reader.toolbar` | 阅读器工具栏 |
| `entry.reader.body` | 阅读器正文浮动条 |
| `feed.contextmenu` | 订阅源右键菜单 |
| `filter.editor.footer` | 过滤规则编辑器底部 |
| `settings.section` | 设置弹窗插件页 |
| `app.command` | 设置 → 插件（已安装）页顶部「插件命令」区 |
| `view.toolbar` | 条目列表工具栏 |
| `entry.detail.footer` | 条目详情页底部富面板（沙箱 iframe，不是按钮） |

前 9 个是「按钮 / 菜单项」，点下去走 `action` → `Invoke`；其中 `settings.section` 也可声明为**富面板**（见下）。`entry.detail.footer` 固定是**富面板**：贡献带 `page` 指向插件自带的 HTML，宿主渲染成 `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` 的 iframe，不带 `action`。`page` 只允许出现在 `entry.detail.footer` 与 `settings.section` 两个挂点，塞进别的挂点会被宿主丢弃。富面板还要求插件声明 `ui:custom` 权限。

十个挂点前端都已接上渲染：

- `entry.contextmenu` / `feed.contextmenu` / `entry.reader.toolbar` / `entry.reader.body` / `entry.list.toolbar` / `filter.editor.footer` → 右键菜单项 / 工具栏按钮（`PluginSlot`）。
- `settings.section` → 「设置 → 插件」里该插件的设置区：带 `page` 的渲染成沙箱面板（按 `order` 排序），不带 `page` 的交给动作机制。
- `app.command` → 「设置 → 插件 · 已安装」页顶部的「插件命令」区（应用级命令，无需选中对象）。
- `view.toolbar` → 条目列表工具栏，接在宿主按钮之后（应用级动作，`selection` 传空）。
- `entry.detail.footer` → 条目详情页底部富面板。

## Contribution

```json
{
  "id": "export-md",
  "surface": "entry.contextmenu",
  "action": "export",
  "label": "导出为 Markdown",
  "icon": "download",
  "group": "export",
  "confirm": "确定导出所选条目？",
  "selection": "multi",
  "refresh": ["entries"],
  "fields": [
    {"key": "dir", "label": "目录", "type": "text", "required": false}
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `id` | 同一 surface 内唯一 |
| `surface` | 上表之一；不支持的值会被宿主丢弃 |
| `op` | 可选操作标记；UI 用来区分同 surface 的不同行为 |
| `target` | 可选目标 |
| `action` | 交给插件 `Invoke` 的动作 id；富面板（带 `page`）不用填 |
| `label` | 显示文字 |
| `icon` | 图标名（HeroUI 图标集） |
| `group` | 分组 |
| `confirm` | 点击前二次确认文案 |
| `fields` | 需要用户填的参数 |
| `selection` | `none` / `single` / `multi`，缺省 `none` |
| `refresh` | 调用成功后前端失效哪些缓存 |
| `page` | 富面板的 HTML 入口（相对 `/api/plugins/<id>/ui/`），只能配 `entry.detail.footer` 与 `settings.section` |
| `order` | 可选排序；同一挂点内按升序排列（`settings.section` 的富面板用它定先后） |
| `match` | 主机后缀匹配（如 `bilibili.com`，可用逗号写多个 `youtube.com,youtu.be`）；前端取当前条目 URL 的 hostname，等于后缀或以 `.`+后缀结尾才命中（`evil-bilibili.com` 不算）；空 = 不限制。只对富面板有意义 |

`plugin` 与 `permissions` 两个字段由宿主注入，插件不要填。宿主丢弃贡献项时会打一条 warn 日志（`reason` 说明是未知 surface、空 id、富面板塞进按钮挂点、没声明 `ui:custom`、普通挂点缺 `action`，还是同 surface 内 id 重复）。

## View

```json
{
  "id": "stats",
  "label": "阅读统计",
  "icon": "chart",
  "kind": "declarative",
  "query": {"types": ["article"], "unread": true, "sort": "published_at_desc"},
  "layout": "list",
  "open": "reader"
}
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `declarative`（用 query 由宿主查询）或 `custom`（沙箱 iframe 页面） |
| `query` | declarative 视图的筛选条件：`feedIds/types/unread/starred/search/sort` |
| `layout` | `list` / `grid` / `timeline` |
| `entry` | custom 视图的 iframe 入口（如 `index.html`） |
| `open` | `""` / `reader` / `external` |
| `permissions` | 宿主注入，插件填了也会被覆盖 |

`kind: "custom"` 必须声明 `ui:custom` 权限，否则宿主丢弃该视图。自定义视图的静态资源通过 `GET /api/plugins/<id>/ui/<path>` 提供。

## 沙箱页面

插件页面运行在：

```html
<iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="/api/plugins/<id>/ui/index.html"></iframe>
```

- opaque origin：拿不到宿主 DOM、cookie、localStorage。
- CSP `connect-src 'none'`：不能 fetch/XHR/WebSocket；`form-action`/`base-uri 'none'`。
- 与宿主只通过 `postMessage` 通信。

页面里引入 bridge：

```html
<script src="./bridge.js"></script>
<script>
  krss.ready();
  krss.onInit(function (init) {
    // init = {version, pluginId, permissions, locale, theme, entry?, view?}
    document.body.dataset.theme = init.theme.mode || "light";
  });

  const value = await krss.data.get("cache", "last");
  await krss.data.set("cache", "last", { at: Date.now() });
  const entry = await krss.entries.get("2124014887091834880");
  krss.toast("已保存");
  const ok = await krss.confirm("删除？", "删除后不可恢复");
  krss.navigate({ entryId: "2124014887091834880" });
</script>
```

## bridge v1 API

| 调用 | 说明 |
| --- | --- |
| `krss.version` | 协议版本，当前 `1` |
| `krss.ready()` | 通知宿主页面已加载 |
| `krss.onInit(fn)` | 接收 `host:init`；已到过会立刻回调 |
| `krss.onEvent(fn)` | 接收宿主主动事件（v1 预留） |
| `krss.data.get(collection, key)` | 读插件数据，返回字符串；需 `data` 权限 |
| `krss.data.set(collection, key, value)` | 写插件数据；对象自动 JSON 序列化；需 `data` 权限 |
| `krss.data.list(collection, prefix)` | 列键值；需 `data` 权限 |
| `krss.data.remove(collection, key)` | 删键；需 `data` 权限 |
| `krss.settings.get()` | 读本插件的全部设置，返回 `{key: value}`；需 `settings` 权限 |
| `krss.settings.set(key, value)` | 写一个设置键，与「设置 → 插件」那张卡片共用同一份值；需 `settings` 权限 |
| `krss.credentials.get(site)` | 读某站点的凭证字段表 `{field: 真值}`（如 `bilibili` 的 `{cookie}`）；需 `settings` 权限 |
| `krss.credentials.set(site, values)` | 写某站点凭证（`{field: 值}`，空串=删该字段）；只允许 manifest `credentialSites` 声明的站点；需 `settings` 权限 |

> `krss.credentials.*` 依赖插件侧 SDK（`sdk/ui/bridge.js`）的 credentials 命名空间，宿主侧协议（`plugin:credentials.get/set` → `host:credentials.result`）已就绪，SDK 封装随 SDK owner 补齐。
| `krss.entries.get(id)` | 读条目；正文取决于 `entries:read` / `entries:full` |
| `krss.net.get(url, {method, headers, body})` | 请宿主代抓，返回 `{status, headers, body}`；需 `network` 权限，超时 15 秒 |
| `krss.biliLogin.start()` / `.poll(key)` | 宿主代调 B 站扫码登录，返回 `{url, qrcodeKey, image}` 或 `{status, cookie?, message?}`；需 `network` 权限 |
| `krss.zhihuLogin.start()` / `.poll(key)` | 同上，知乎；需 `network` 权限 |
| `krss.toast(message)` | 宿主提示条（不等回执） |
| `krss.confirm(title, body)` | HeroUI 确认框，返回 boolean |
| `krss.navigate({viewId\|entryId})` | 只允许切视图/打开条目 |
| `krss.theme()` | 宿主主题 CSS 变量 |

数据值一律是不透明字符串，宿主不改一个字节；`set` 传对象时 bridge 自己 JSON 序列化。所有需要回执的请求带自增 id、10 秒超时（`net.get` 15 秒）。权限不够时宿主回 `permission denied: <权限名>`，不会去打接口。

## 消息协议

插件 → 宿主：

```text
plugin:ready
plugin:data.get|set|list|remove   {id, collection, key?, value?, prefix?}
plugin:settings.get|set           {id, key?, value?}
plugin:credentials.get            {id, site}
plugin:credentials.set            {id, site, values}
plugin:entries.get                {id, entryId}
plugin:net.get                    {id, url, method?, headers?, body?}
plugin:bili.login.start|poll      {id, key?}
plugin:zhihu.login.start|poll     {id, key?}
plugin:ui.toast                   {message}
plugin:ui.confirm                 {id, title, body}
plugin:navigate                   {viewId|entryId}
plugin:export                     {id}
```

宿主 → 插件：

```text
host:init             {version, pluginId, permissions, locale, theme, entry?, view?}
host:data.result      {id, value?, error?}
host:entries.result   {id, entry?, error?}
host:confirm.result   {id, confirmed, error?}
host:settings.result  {id, values?, error?}
host:credentials.result {id, values?, error?}（values 为该 site 的 {field: 真值}）
host:net.result       {id, status?, headers?, body?, error?}
host:bili.login.result  {id, result?, error?}
host:zhihu.login.result {id, result?, error?}
host:export.result    {id, error?}
host:event            {…}（v1 预留）
```

`host:export.result` 在 bridge v1 里一律回 error——下载由宿主接管，插件暂时拿不到导出回执。

安全规则：只向 `window.parent` 发；只收来自 `window.parent` 的 `host:*`；每条请求带 id 与超时。

## 插件数据配额

- 单值 ≤ 256KB
- 单插件 ≤ 100,000 个键
- key ≤ 200 字节
- collection 名由插件自定；卸载插件时整插件数据清除
