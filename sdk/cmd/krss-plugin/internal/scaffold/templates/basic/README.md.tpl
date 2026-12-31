# {{.ID}} —— {{.Name}}

由 `krss-plugin init` 生成的最小外部插件：条目右键菜单里多一项「{{.Name}}」。

## 文件

| 文件 | 作用 |
| --- | --- |
| `main.go` | 插件本体：`Meta()` 身份、`Actions()` 动作、`Contributions()` 界面挂点、`Invoke` 回调 |
| `plugin.json` | 磁盘清单：身份、入口、权限、兼容声明（宿主只信这份文件） |
| `main_test.go` | SDK 契约自检（`conformance`）与动作断言 helper，`go test ./...` 跑通才算合规 |
| `go.mod` | 只 require SDK |

## 本地开发

1. **拿 SDK**：SDK 随 Krss 仓 `sdk/` 以子目录 module 发布，tag 形如 `sdk/vX.Y.Z`。

   本机联调（改 SDK 想即时生效）：在插件目录旁放一份 `go.work`，把 SDK 指到本机 Krss 仓的
   `sdk/` 目录；`go.work` 不进版本库。

2. **跑契约自检**：

   ```bash
   go test ./...
   ```

3. **编译打包**：

   ```bash
   go build -o {{.Entrypoint}} .
   zip -r {{.ID}}.zip plugin.json {{.Entrypoint}}
   ```

4. **安装**：Krss → 设置 → 插件 →「添加插件」，选中 zip。
