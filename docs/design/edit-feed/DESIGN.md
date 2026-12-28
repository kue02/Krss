# 编辑订阅弹窗重构 · 设计方案（Feeder 双栏排版 × Krss / Tone UI）

- 日期：2026-12-28
- 基线：`main` `d49cd595`
- 草图：`docs/design/edit-feed/index.html`（`?view=overview|desktop|mobile`，分区导航与 URL 修改态可点）
- 截图：`docs/design/edit-feed/shots/`
  - `overview.png`
  - `desktop-1440-{general,ai,reading,network,general-url-edit}.png`
  - `mobile-390-{general,ai,reading,network,general-url-edit}.png`
- 参考：
  - 排版来源：Feeder 编辑订阅（`https://feeder.co/reader`，入口为订阅 / 条目右键菜单「编辑订阅」；左身份栏 + 分区导航 + 右侧卡片）
  - 设计系统：Tone UI `https://tonenote.chendahuang.com/zh` 与 `docs/design/tone-krss/DESIGN.md`
  - 项目 UI 规则：HeroUI v3 优先（`@heroui/react` 3.2.5），无现成的按 Nextflux / 既有设置页实现补
- 范围：**只重构 `frontend/src/components/settings/tabs/EditFeedDialog.tsx` 的视觉与排版**，不新增后端接口、不改保存语义、不新增 Feeder 的其它功能（删除订阅源 / 文件夹 / 颜色 / 更新频率 / 通知 / 规则 / 来源 / 导出）。

## 1. 布局

### 桌面（≥ sm）

- 双栏弹窗：宽 **800px**，高 **min(680px, calc(100dvh - 40px))**（视口 1440×900 居中），圆角沿用大容器上限（`rounded-3xl` 封顶 32px 的体系内，视觉 ~18px），`bg-background`/canvas 暖灰底，shadow-nf-md + 1px 外环。
- **左栏 rail 200px**：暖灰次级表面（`bg-secondary/40` 或等效 token），右侧 1px 发丝线（`border-border/60`），`padding: 14px 10px`。
  - 眉题「编辑订阅」（12.5px，muted，`px-2`）。
  - 身份块：`FeedAvatar` 38px 放进 38px 白底圆角盒（1px 发丝边）；订阅名 17px/650（最多两行省略，随「标题」输入实时联动：`title.trim() || feed.title`）；域名 11.5px muted（从 `feed.siteUrl || feed.url` 取 hostname，去 `www.`，取不到不显示）。
  - 分区导航 4 项（普通 `button`，沿用 `SettingsSidebar` 的导航样式）：高 32px，圆角 8px，`px-2.5`，图标 15px + 13.5px 文案，间距 9px；激活 `bg-item-active text-foreground font-semibold`，未激活 `text-muted-foreground hover:bg-item-hover`。顺序与文案：**常规 / AI / 阅读 / 网络**。
  - 左栏底部不新增「删除订阅源」等任何新入口（留白）。
- **右栏 main 600px**：`flex flex-col min-h-0`
  - 标题栏高 56px：左侧当前分区名 15.5px/650；右侧 32×32 关闭图标按钮（`X`，hover `bg-item-hover`），调用 `onOpenChange(false)`。下方 1px 发丝线。
  - 内容区：`flex-1 min-h-0 overflow-y-auto`，`padding: 18px 20px 22px`，卡片纵向间距 14px。
  - 卡片：`bg-card`（纸白）、1px `border-border/60`、大圆角（14px 观感）、`shadow-nf-sm`，内边距 16px；行间用 `divide-y divide-border/50` 发丝线，行高 ≥ 52px，标签 13.5px/500，控件右对齐。
  - 底部操作条：高 60px，上边 1px 发丝线，右对齐「取消 / 保存」；取消 ghost 描边，保存实心主色（墨黑 `bg-primary`）——沿用既有按钮语义与禁用条件。
- 分区内容：
  - **常规**：一张卡「基本信息」——
    - 标题字段：label「标题」+ 40px 输入框（沿用原生输入或 HeroUI `Input`，label 用 `htmlFor` 关联，保持 `getByLabelText("feeds.feed_title")` 可用）。
    - 订阅源地址字段：label「订阅源地址」+ **拼接组**（1px 边框圆角 10px 容器）：只读 input（单行，flex-1，无独立边框）+ 右侧带左发丝线的「复制」按钮（icon+文字；小屏可仅图标）+ 铅笔/取消修改图标按钮。编辑态切回可编辑并显示既有 `feeds.url_change_hint`。复制成功/失败沿用 `copyToClipboard`。
    - MCP 订阅（`sourceType === "mcp"`）在地址下方追加一张小卡：`feeds.mcp_config_title` + 当前摘要（`feeds.mcp_config_summary`）+ 「编辑取数配置…」按钮（打开既有 `MCPSubscriptionWizard`）；RSS 订阅不渲染。
  - **AI**：两张卡——
    - 卡 1：小标题 `feeds.overrides_group`（「订阅级覆盖」） + 三行：自动翻译 / 自动摘要 / 自动质量打分，右侧沿用 `TriStateControl`（跟随全局 / 开 / 关）。
    - 卡 2：标题行「摘要自定义提示词」+ 右对齐计数 `n / 2000`；下方 textarea（min-h ~126px）；超限红字 `feeds.summary_prompt_reminder_too_long` 并禁用保存（既有行为）。
  - **阅读**：一张卡两行——正文打开方式（`TriStateControl`：跟随全局 / 阅读模式 / 原文）；R18 内容（标签 + 既有说明小字 + `HeroSwitch` 开关；基于现有 `Switch` 或统一到 `HeroSwitch`，行为不变）。
  - **网络**：一张卡——「代理」行（`TriStateControl`：跟随上级 / 走代理 / 直连）+ 底部分隔线 + 右对齐 `ProxyEffectiveLine`（沿用组件与数据）。
- 表单与提交流程不变：名称留空 = 恢复默认提示（`feeds.title_reset_hint`）、URL 校验（`isValidFeedUrl`）、改地址前预检合并（`getFeedMergePreview` / 409 兜底）、`updateFeedUrl` → `updateFeed` → `updateFeedAI` → `updateFeedProxy` → 改地址后 `refreshFeeds(force)` + 失效 queries。跨分区 state 留在弹窗顶层，切分区不丢。

### 移动（< sm，390×844 验证）

- 全屏（`!inset-0 !translate-x-0 !translate-y-0 h-dvh w-full max-w-none max-h-none rounded-none`），`flex flex-col`，safe-area 处理沿用 SettingsModal 移动端做法。
- 顶部：眉题「编辑订阅」+ 右侧关闭 X（行高 ~44px）；下方身份块（38px 图标 + 标题 + 域名）。
- 横向分段导航：4 项等宽（图标 14px + 13px 文案），高 32px，轨道 `bg-secondary/50` 或 `bg-muted/60` 圆角 11px，激活白底胶囊 + 发丝边/微影。
- 内容区独立滚动，卡片同桌面（内边距 14px）。
- 底部操作条：白底 + 上发丝线 + safe-area 底距；「取消」固定宽 ~92px、高 42px；「保存」flex-1 高 42px。

## 2. 状态

- **URL 修改态**：点铅笔 → 可编辑 + 下方提示；再点 X → 复位 `feed.url` 并退出编辑；按钮 `aria-label`/`title` 保持 `feeds.url_edit` / `feeds.url_edit_cancel`。
- **地址冲突合并**：保留弹内确认（不嵌弹窗）。冲突时右栏内容区显示单张确认卡（`feeds.url_conflict_title` 15px/650 + `feeds.url_conflict_body` 说明）+ 操作条替换为「取消 / `feeds.url_merge_confirm`」；取消复位 URL 回表单，确认走 `handleConfirmMerge`（含 `mergingRef` 防双击）。左栏仍显示身份，分区导航可保持显示但避免切走丢失确认（建议冲突态禁用分区切换或保持当前分区即可）。
- **错误条**：`error`（URL 非法 / 更新失败 / 冲突提示）显示在当前分区内容顶部，danger 浅底圆角条；渲染位置不再挤占底部操作条。
- **保存中**：保存按钮显示 `settings.saving` 并禁用；超长时禁用逻辑不变。
- **MCP**：仅 MCP 订阅显示取数配置小卡。

## 3. 实现约定

- 组件优先：`Button` / `Input` / `TextArea` / `Switch`（走 `HeroSwitch` 包装）等 HeroUI v3；注意 HeroUI 未分层样式优先级（必要时用结构/原生类名而不是硬覆盖），必要时保留既有 `TriStateControl`、`ProxyEffectiveLine`、`FeedAvatar`、`copyToClipboard` 与 `@/components/ui/dialog`（Radix Dialog 骨架，避免嵌套 HeroUI Modal 吃掉滚轮——见移植笔记）。
- 分区切换用本地 `state` + 普通 `<button>`（沿用 SettingsSidebar 的竖向/横向分段导航套路）即可；如用 HeroUI `Tabs`，**不要渲染 `Tabs.Indicator`**（缺 `SharedElementTransition` 会抛错）。导航容器加 `role="tablist"`/`aria-selected` 或 `aria-current` 保证可访问性。
- 新增 i18n key（zh/en 同步，扁平 key 集一致）：分区名与必要结构标签，如 `feeds.edit_section_general`（常规 / General）、`feeds.edit_section_ai`（AI）、`feeds.edit_section_reading`（阅读 / Reading）、`feeds.edit_section_network`（网络 / Network）、必要的小标题（如需要）。不要留下无人引用的旧 key；`feeds.edit_feed` 仍用作弹窗标题/眉题（现译为「编辑订阅源」/「Edit Feed」，可保留）。
- 不新增任何网络请求、不改后端、不改 `Feed` 类型语义。
- 测试：更新 `EditFeedDialog.test.tsx`（切分区后再操作对应字段；保留既有 12 个行为断言），新增：分区导航切换、跨分区编辑汇总一次提交、关闭按钮调用 `onOpenChange(false)`、移动端/桌面同构渲染下导航可点、冲突态显示确认卡与按钮、URL 修改态切换、MCP 小卡。
- 验收：桌面 1440×900 与移动 390×844 无横向溢出；卡片与导航无遮挡；滚动正常；`impeccable detect --json --changed` 返回 `[]`；前端 `bun run test` exit 0 + `bunx tsc -b` 0 error + eslint 改动文件 0 error；后端未改也跑 `make test && make lint` 确认全绿。