# 插件页信息补齐 · 设计方案（Tone UI × 来自插件分组）

- 日期：2026-12-28
- 基线：`main` `7bce2dfb`
- 范围：只改「设置 → 插件」页（已安装 / 发现 / 详情弹窗）与其依赖的目录、市场元数据；不动安装协议、签名校验、授权语义和其它设置页。
- 设计依据：
  - 设计系统：Tone UI `https://tonenote.chendahuang.com/zh` 与 `docs/design/tone-krss/DESIGN.md`（克制、纸白卡片、1px 发丝线、墨黑主按钮）
  - 分组来源：编辑订阅 →「来自插件」（`docs/design/edit-feed/impl-shots/desktop-1440-plugins-v3.png`）：每个插件一张可折叠分组卡，卡头 = 图标盒 + 名称 + 计数胶囊 + 折叠箭头，组内用发丝线分隔
  - 组件：HeroUI v3 优先（Popover / Disclosure / Button / Chip / Modal），不手搓新组件体系

## 1. 信息层级

### 已安装页

每个插件是一张**可折叠分组卡**（默认展开），对齐「来自插件」：

```
┌──────────────────────────────────────────────────────────────┐
│ [图标] 插件名  [官方]  v0.1.0                 [已启用 ○] [⋯] │
│        3.4 MB · SDK 0.1.6 · Krss ≥ 1.4.8            [⌄]      │
├──────────────────────────────────────────────────────────────┤
│ 说明（展开后可见）                                            │
│ 授权 / 设置 / 任务 / 同步源（沿用现有组件，发丝线分隔）        │
└──────────────────────────────────────────────────────────────┘
```

- 卡头左侧是可折叠按钮（`aria-expanded`，展开时才带指向面板的 `aria-controls`），占满剩余宽度；开关与「⋯」卸载菜单独立在右侧，点它们不会折叠。窄屏（< md）时操作区另起一行右对齐，避免标题和规格行被挤成竖排。
- 图标盒沿用分组样式：`28px` 方形、1px 发丝边、`bg-secondary/50`、图标 16px。
- 标题行：插件名 13px/600、来源 Chip、版本号胶囊（替代「来自插件」计数胶囊的视觉位置；插件没有自然计数，不显示无含义数字）。
- 规格行（11px muted、`tabular-nums`）：`大小 · SDK x · Krss ≥ y`；未声明写「不限」，内置插件大小写「随宿主」。
- 不兼容当前宿主的已装插件：对应规格文字改为 `text-destructive`（只提示，不阻断启停/卸载）。
- 组内继续复用现有授权、设置、任务、同步源组件；说明与 `lastError` 放在展开区顶部，折叠后隐藏。

### 发现页

列表行保持可点开详情；每行在名称下方增加规格行：

- 名称行：名称 + 来源 Chip + 版本号 +（已装/可更新提示）
- 规格行：`3.4 MB · SDK 0.1.6 · Krss ≥ 1.4.8`；未声明的字段写「不限」，当前平台无包时不显示大小。
- 与当前宿主不兼容时，未满足的那一项（SDK 或 Krss）文字标红，安装按钮置灰。

详情弹窗头部补齐同一组规格（大小、SDK、Krss），不再只显示最低宿主版本。

## 2. 不兼容安装按钮

- 视觉：与普通「安装」同尺寸的按钮，但灰底、灰字、1px 发丝边、无主色、`cursor-not-allowed`，`aria-disabled="true"`。
- 悬停：打开只读 HeroUI `Tooltip` 浮层显示原因（delay 100ms、closeDelay 80ms，offset 8px）；移出按钮/移入浮层后收起。
- 点击 / 键盘 Enter / 空格：同一个 Tooltip 打开并保持，直到移出/失焦/点外部；按键聚焦时即展示原因。
- 触屏点按（`hover: none`）：点按钉住同一个 Tooltip（避免点按后合成的 hover end 立刻关闭），点别处、再点一次或 Esc 收起；浮层宽度限制为 `min(20rem, 100vw - 2rem)`，390px 下不溢出。
- 触发件的点击与键盘事件 `stopPropagation`，不冒泡到外层列表行去打开详情弹窗。
- 原因文案（中英同步）：
  - SDK major 不匹配：`需要 SDK v0.2.0，当前内置 SDK v0.1.6（主版本不匹配）`
  - SDK 0.x minor 不匹配：`需要 SDK v0.2.0，当前内置 SDK v0.1.6（0.x 次版本不匹配）`
  - 宿主 SDK 过旧：`需要 SDK v0.1.8，当前内置 SDK v0.1.6`
  - 宿主应用过旧：`需要 Krss v1.5.0，当前 v1.4.8`
  - 同时不满足两项时逐行列出；无结构化原因时给通用兜底文案。
- 点击置灰按钮不会触发安装确认弹窗，也不发安装请求。

## 3. 数据契约

- 兼容规则单一来源仍在后端 `plugin_compat.go`；接口只下发结构化结果：
  - `compatibility: { compatible: boolean, issues?: [{ code, requiredVersion, currentVersion }] }`
  - `code`: `sdk_major | sdk_minor | sdk_too_old | host_too_old`
- 已安装清单 `GET /api/plugins` 每项新增：`size`（字节，外部插件目录静态占用，不含 `.home/`、`tmp/`、`plugin.log`、`plugin.sock`）、`sdkVersion`、`minHostVersion`、`compatibility`。
- 市场清单 `GET /api/plugins/market` 每项新增：`size`（当前平台安装包字节数，取 `platforms[当前平台].size`）、`compatibility`；原有的 `sdkVersion`、`minHostVersion` 继续下发。
- 后端安装/更新入口仍以 `checkPluginCompat` 硬拦截，前端置灰只是提前反馈，不是安全边界。

## 4. 边界与验收

- 已安装分组：默认展开；折叠状态按插件 id 记忆于本次挂载；移动端 390px 无横向溢出。
- 大小格式化：`< 1 KB` 按 B，`< 1 MB` 按 KB 一位小数，其余按 MB 一位小数；0/缺省不显示虚假数字。
- 不改变授权勾选、设置保存、卸载确认、更新确认等既有行为。
- i18n 中英同步；测试覆盖：规格展示、分组折叠、不兼容按钮悬停/点击原因、不弹安装确认、后端大小与兼容判定。
- 验收：ego-browser 桌面 1440×900 + 移动 390×844（截图存 `docs/design/plugin-page-info/shots/`：`installed-{1440,390}`、`collapsed-1440`、`discover-{1440,390}`、`hover-blocked-1440`、`click-blocked-1440`、`tap-blocked-390`、`detail-{1440,390}`）；`impeccable detect --json --changed` 返回 `[]`；后端 `make test && make lint`；前端 `bun run test` + `bunx tsc -b`。