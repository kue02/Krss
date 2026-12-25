# Krss 设置页精简 · 草图（2026-12-25；第一批已拍板项已在隔离子树实施）

参考：[https://tonenote.chendahuang.com/zh](https://tonenote.chendahuang.com/zh)（Tone UI / ToneNote 设计系统）与 `docs/design/tone-krss/DESIGN.md`。

> 状态说明：本文件最初记录「草图 A / B」的完整草拟方案。2026-12-25 k 逐项拍板了**第一批 6 件事**并在基线 `c74d9faf` 的隔离子树实施；下方「k 已拍板 · 本轮实施」为准，其余未拍板项保持原样等待后续决定。`audit.html` 已按同一拍板结果画删除线并更新标注。

## 两张草图

1. **草图 A · 筛选清单**：`audit.html`
   - 逐项列出要**删除 / 合并 / 收拢**的内容、理由与前后对比（原草拟：11 → 9 个标签、外观 5188px → 3 个子标签、删除 13 行 + 1 个顶栏切换、合并 6 组、8 处收拢；其中**本轮已落地 11 → 10 个标签、删除 4 项、合并 2 组**）。
   - 末尾 4 个待拍板问题已标注已解决 / 待拍板状态。
2. **草图 B · 最终样式**：`index.html`（纯静态交互草图）
   - `?tab=appearance&sub=theme|reading|views&view=notification|article|...`
   - `?tab=general|ai|feeds|network|advanced|data`
   - `?frame=mobile` 查看 390×844 移动端
   - `?bare=1` 隐藏顶部草图切换条
   - 侧栏、子标签、按视图分段条、折叠卡、详情展开、开关均可点。

## k 已拍板 · 本轮实施（基线 c74d9faf）

1. **通知视图只留新样式**：
   - 删除顶栏 / 移动端菜单的「目前样式 ↔ 新样式」切换按钮、`notificationCardStyle` 键、classic 渲染分支、classic 专用 props/state 与文案；
   - 删除通知专属「长贴自动展开」（`expandLongByView.notification`）与「折叠行数」（`timelineCollapseByView.notification`，该键仅通知使用，整套清理）；
   - **「正文显示位置」`notificationBodyOnHover` 保留并并入新样式**：时间轴与卡片流都支持「卡片内 / 悬停浮块」两档；触屏 / coarse pointer 沿用 inline 展开兜底；设置行留在「外观 → 通知」原位；默认观感保持「标题 + 一句话摘要 + 展开箭头」；
   - 布局（时间轴 / 卡片流）、单列卡片、已读判定、时间粒度、时间基准保持原样不挪位置。
2. **预载并发数**：固定为 **5** 后删除设置项（`defaultUISettings`、fallback、`DEFAULT_PREFETCH_CONCURRENCY`、列表翻译并发统一为 5）。
3. **减少动态效果**：保留开关，上方增加提示「将在下一版本中删除，如果你需要就提 Issue 来保留」+ 链接 https://github.com/kue02/Krss/issues 。
4. **保留不动**：代码块行号、引文样式、第一栏订阅外观、实验性设置 ×5。
5. **合并「订阅」+「文件夹」**：侧栏合成一个「订阅与文件夹」标签，顶部分段切换「订阅源 / 文件夹」；`FeedsSettings` / `FoldersSettings` 功能全保留；旧 `feeds` / `folders` 深链落到合并页并切到对应分段。
6. **合并「按来源覆盖」+「域名代理规则」**：同一张「代理规则」卡内收进按来源覆盖入口（管理覆盖…）+ 域名规则列表 + 添加规则；原有弹窗、接口与交互保留。

**本轮明确未做（待后续拍板）**：外观三子标签、按视图分段条改造、圆角三合一、视图切换样式 + 滑动方式合并、数据控制 + 关于合并、清理缓存 5 按钮合并、各类折叠 / 收拢、侧栏分组标题、死键大扫除等。

## 原草图：通知视图只保留新样式（已按上文拍板修订）

- 删除顶栏 / 移动端菜单切换按钮与 `notificationCardStyle` 键、classic 渲染分支与文案。
- 删除通知专属：长贴自动展开（通知视图）、折叠行数（通知视图）。
- **保留并并入新样式**：正文显示位置（`notificationBodyOnHover`）——卡片内 / 悬停浮块两档都可用，触屏降级卡片内。
- 保留：布局（时间轴 / 卡片流）、单列卡片、已读判定；时间粒度 / 时间基准本轮原地保留（下沉「通知细节」属后续待拍板）。

## 原草图：删除（草拟 13 行 + 1 入口；本轮实际实施 4 项）

- **已拍板并删除**：通知旧样式专属 3 项（顶栏切换入口 / 长贴自动展开 / 折叠行数）+ 预载并发数（改为 5 后删）。
- **已拍板保留**：正文显示位置（并入新样式）、减少动态效果（保留 + 下线提示）、代码块行号、引文样式、第一栏订阅外观、实验性设置 ×5。外观「性能与动效」组仍存在，只少 1 行。
- **未拍板、尚未实施**：草拟死键清理 `entryPrefetch`、`inoreaderSplitterAutoOff/PromptShown`、`splitterAutoHide/splitterVisibleByView`、`scrollReadDeferRemoval`、`ttsVoiceSource`、`videoMarkReadOnFinish/podcastMarkReadOnFinish`、`scrollReadByView/scrollReadTimingByView`，以及过期文案 `hover_multi_scope`、未使用 `unread_style_dot`。

## 原草图：合并（草拟 6 组；本轮已确认并实施 2 组）

- 形状三圆角 → 一个「圆角」预设（表单 = 组件 × 1.5、图标跟随组件）——**待拍板**。
- 视图切换样式 + 滑动方式 → 同一卡，滑动方式仅经典样式显示——**待拍板**。
- **订阅 + 文件夹 → 「订阅与文件夹」（已实施）**；数据控制 + 关于 → 「数据」——**待拍板**。
- 清理缓存 5 按钮 → 1 个「选择并清理…」弹层——**待拍板**。
- **按来源覆盖 + 域名规则 → 「代理规则」组（已实施）**。

## 原草图：收拢与排版（后续批次，全部待拍板）

- 外观 → 子标签「主题 / 阅读 / 视图」（每个子页约 1 屏，实测 686px）。
- 按视图 → 6 个视图分段条 + 单面板 + 「更多细节」折叠。
- 分类视图 / 文章工具栏 → 入口按钮 + 弹层；移动端样式 → 折叠卡。
- AI → 子标签「模型 / 行为」，高级 4 项 / 朗读 / 画像 / 质量打分预览折叠。
- 网络 → 智能代理记忆 77 行收成 1 行摘要（代理规则合并本轮已实施）；高级 → 自动刷新历史 / 拉取参数折叠；数据 → MCP 折叠。
- 侧栏 9 个标签分 3 组：偏好（外观 / 通用 / AI）· 内容（订阅与文件夹 / 自动化 / 插件）· 系统（网络 / 高级 / 数据）。

## 截图（`shots/`）

- `audit-full.png` — 草图 A 初版全页（历史草图；最新标注以 audit.html 为准）
- `final-theme-1440.png`、`final-reading-1440.png`、`final-views-notification-1440.png`、`final-views-article-1440.png`
- `final-general-1440.png`、`final-ai-models-1440.png`、`final-ai-behavior-1440.png`
- `final-network-1440.png`、`final-advanced-1440.png`、`final-data-1440.png`、`final-feeds-1440.png`、`final-folders-1440.png`
- `final-mobile-390.png`

## 实测

- 草图阶段 ego-browser（1440×900）：桌面各状态无横向溢出、无行内控件溢出；外观 3 个子页与 AI 两个子页均为 686px（= 容器可视高度，一屏不滚）；数据页 842px（约 1.1 屏，MCP 折叠后）；整体 document 宽度 = 1440。
- 草图阶段 ego-browser（460×920 视口、390×844 机身）：移动端 `.p-body` scrollWidth 388 = clientWidth 388，无横向溢出。
- 草图阶段 impeccable detect：仅保留 2 条 `cream-palette` 提示（Tone UI 暖纸底色是有意为之），其余检查清零。
- 本轮第一批 ego-browser 实测与截图见 `artifacts/shots/` 与 `docs/dev/变更记录.md`（集成树实测）。
