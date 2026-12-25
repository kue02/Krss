# Krss 设置页精简 · 草图（2026-12-25，暂未改代码）

参考：[https://tonenote.chendahuang.com/zh](https://tonenote.chendahuang.com/zh)（Tone UI / ToneNote 设计系统）与 `docs/design/tone-krss/DESIGN.md`。

## 两张草图

1. **草图 A · 筛选清单**：`audit.html`
   - 逐项列出要**删除 / 合并 / 收拢**的内容、理由与前后对比（11 → 9 个标签、外观 5188px → 3 个子标签、删除 13 行 + 1 个顶栏切换、合并 6 组、8 处收拢）。
   - 末尾列出 4 个待 k 拍板的问题。
2. **草图 B · 最终样式**：`index.html`（纯静态交互草图）
   - `?tab=appearance&sub=theme|reading|views&view=notification|article|...`
   - `?tab=general|ai|feeds|network|advanced|data`
   - `?frame=mobile` 查看 390×844 移动端
   - `?bare=1` 隐藏顶部草图切换条
   - 侧栏、子标签、按视图分段条、折叠卡、详情展开、开关均可点。

## 关键决策

### 通知视图只保留新样式
- 删除顶栏 / 移动端菜单的「目前样式 ↔ 新样式」切换按钮与 `notificationCardStyle` 键、classic 渲染分支与文案。
- 删除旧样式专属设置：**正文显示位置**（`notificationBodyOnHover`）、**长贴自动展开**（通知视图）、**折叠行数**（通知视图）。
- 保留：布局（时间轴 / 卡片流）、单列卡片、已读判定；时间粒度 / 时间基准下沉「通知细节」。

### 删除（13 行 + 1 入口）
- 通知旧样式 3 行 + 顶栏切换 1 入口。
- 外观：预载并发数、减少动态效果（跟随系统）、代码块行号、引文样式、第一栏订阅外观。
- 高级：实验性设置整组 5 个开关（实验布局直接常驻布局选项）。
- 顺带清理死键：`entryPrefetch`、`inoreaderSplitterAutoOff/PromptShown`、`splitterAutoHide/splitterVisibleByView`、`scrollReadDeferRemoval`、`ttsVoiceSource`、`videoMarkReadOnFinish/podcastMarkReadOnFinish`、`scrollReadByView/scrollReadTimingByView`；过期文案 `hover_multi_scope`、未使用 `unread_style_dot`。

### 合并（6 组）
- 形状三圆角 → 一个「圆角」预设（表单 = 组件 × 1.5、图标跟随组件）。
- 视图切换样式 + 滑动方式 → 同一卡，滑动方式仅经典样式显示。
- 订阅 + 文件夹 → 「订阅与文件夹」；数据控制 + 关于 → 「数据」。
- 清理缓存 5 按钮 → 1 个「选择并清理…」弹层。
- 按来源覆盖 + 域名规则 → 「代理规则」组。

### 收拢与排版
- 外观 → 子标签「主题 / 阅读 / 视图」（每个子页约 1 屏，实测 686px）。
- 按视图 → 6 个视图分段条 + 单面板 + 「更多细节」折叠（通知常驻 3 行，细节 2 行）。
- 分类视图 / 文章工具栏 → 入口按钮 + 弹层；移动端样式 → 折叠卡。
- AI → 子标签「模型 / 行为」，高级 4 项 / 朗读 / 画像 / 质量打分预览折叠。
- 网络 → 智能代理记忆 77 行收成 1 行摘要；高级 → 自动刷新历史 / 拉取参数折叠；数据 → MCP 折叠。
- 侧栏 9 个标签分 3 组：偏好（外观 / 通用 / AI）· 内容（订阅与文件夹 / 自动化 / 插件）· 系统（网络 / 高级 / 数据）。

## 截图（`shots/`）

- `audit-full.png` — 草图 A 全页
- `final-theme-1440.png`、`final-reading-1440.png`、`final-views-notification-1440.png`、`final-views-article-1440.png`
- `final-general-1440.png`、`final-ai-models-1440.png`、`final-ai-behavior-1440.png`
- `final-network-1440.png`、`final-advanced-1440.png`、`final-data-1440.png`、`final-feeds-1440.png`、`final-folders-1440.png`
- `final-mobile-390.png`

## 实测

- ego-browser（1440×900）：桌面各状态无横向溢出、无行内控件溢出；外观 3 个子页与 AI 两个子页均为 686px（= 容器可视高度，一屏不滚）；数据页 842px（约 1.1 屏，MCP 折叠后）；整体 document 宽度 = 1440。
- ego-browser（460×920 视口、390×844 机身）：移动端 `.p-body` scrollWidth 388 = clientWidth 388，无横向溢出。
- impeccable detect：仅保留 2 条 `cream-palette` 提示（Tone UI 暖纸底色是有意为之），其余检查清零。