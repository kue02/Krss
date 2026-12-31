# {{.ID}} —— {{.Name}}

由 `krss-plugin init --kind sandbox-view` 生成的沙箱自绘视图插件：视图页面在 `ui/` 目录，
经 SDK 内嵌 `bridge.js` 与宿主 postMessage 通信。

## 文件

| 文件 | 作用 |
| --- | --- |
| `main.go` | 插件本体：`Meta()` 身份、`Views()` 注册 custom 视图、`UIAssets()` 暴露界面资源 |
| `plugin.json` | 磁盘清单：身份、入口、`ui:custom` 权限、视图声明（宿主只信这份文件） |
| `ui/index.html` | 沙箱页面：引入 `bridge.js`，`krss.onInit` 接收宿主上下文 |
| `main_test.go` | SDK 契约自检（`conformance`） |
| `go.mod` | 只 require SDK |

## 本地开发

1. **跑契约自检**：

   ```bash
   go test ./...
   ```

2. **编译打包**：

   ```bash
   go build -o {{.Entrypoint}} .
   zip -r {{.ID}}.zip plugin.json {{.Entrypoint}} ui/
   ```

3. **安装**：Krss → 设置 → 插件 →「添加插件」，选中 zip。

> 沙箱页面的完整 bridge API（data / entries / navigate / toast / confirm 等）见
> Krss 仓 `docs/plugins/ui.md` 的「bridge v2 API」一节。
