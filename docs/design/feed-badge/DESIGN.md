# 订阅图标角标 · 设计说明（草图 v2）

- 日期：2026-12-29
- 状态：**v2 草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 变更：v1「四角分工」方案已废弃（k：三枚分占四角不接受，改用图片视图叠纸片的做法）；v2 按 k 的方向重做——**徽标统一在左下角叠成一摞，悬浮或点击时错开成一排**。
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开，桌面/移动画板里头像可真实悬浮与点击）
- 截图：`shots/`（01–12，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景色描边）。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就无法共存。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：左下叠成一摞，悬浮 / 点击错开

所有徽标（视图角标 / 同步源 / 图标徽标）**统一叠在头像左下角**，沿用图片视图「多图叠加」那套叠纸片语汇：

### 2.1 收起态（默认）：一摞

- 锚点与今天右下角完全对称：`left:-2px; bottom:-2px`，与头像 16px / 20px 尺寸无关。
- 每一层都是 10px 角标：圆片（视图 / 同步源）或 2px 圆角方图（图标徽标），`1px` 背景色描边（`--ring` = 所在行底色），圆片内图标 7px。**尺寸不变**。
- 后层逐层向右上偏移 `2px`：`translate(calc(var(--i)*2px), calc(var(--i)*-2px))` → 第 2 层 `(2,-2)`、第 3 层 `(4,-4)`，每层只露 2px 边（像叠起来的纸片）。
- **层序（正面 = 第 1 枚，`--i:0`）**：
  1. 身份角标：同步源优先（圆片 + Logo）；否则图标徽标（圆角方图）。
  2. 视图角标（仅推荐视图；圆片 + 内容类型线图标）。
  3. 让位的图标徽标（同步源与图标徽标同时存在时垫在最后，不再被顶掉）。
  - 没有身份角标时（如只有视图角标），视图角标独自在正面。
- 单枚没有叠层，直接停在左下（与今天的视图角标位置一致）；两枚两层；三枚三层；三枚叠起来也只占一枚 10px 角标的地方。
- 层叠用白色描边（`--ring`）隔开，保证 16px 头像上也能分辨出后面还有几层。

### 2.2 错开态：悬浮 / 点击 / 键盘聚焦

- **鼠标悬浮头像**（整块头像与角标都是热区）：后层依次向右错开成一排 —— `translate(calc(var(--i)*11px), 0)`，即 0 / 11 / 22px，沿底对齐；正面不动。
- **点击**头像或角标（触屏即点按）：钉住错开状态，不随鼠标移开收回；再点一次、点空白处或按 `Esc` 收回。
- **键盘**：头像 `tabindex=0`，聚焦（`:focus-visible`）错开，`Enter` / `Space` 切换钉住，`Esc` 收回。
- **动效**：只动 `transform`（无重排），`0.18s cubic-bezier(.2,.75,.3,1)`；错开时后层先走（每层 35ms 阶梯延迟：最外层 0ms、中层 35ms、前层 70ms 但前层不动）；收起无延迟即时回落；`prefers-reduced-motion: reduce` 时关闭过渡。
- 错开时头像容器 `z-index: 30` 浮在行文字之上；错开一排总宽 32px（3 枚：0–10 / 11–21 / 22–32），在侧栏会短暂盖住名称首字、在条目里会盖住订阅名开头，移开即回。
- 每枚角标保留原有悬浮提示：`视图：社交媒体` / `同步源：Miniflux` / `图标徽标`。

### 2.3 规则与边界

1. **左上未读不动**：未读（8px 墨点 / 数字）默认仍在左上，不再和其它角标抢角。
2. **未读被自定义到左下时**：未读优先，角标叠堆让到右下（同款叠放、同款错开，`right:-2px`）。
3. **视图只留图标**：推荐视图在桌面与移动统一用左下叠堆；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留一个 16px 图标 chip。
4. **关掉开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
5. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；视图角标、叠堆与错开都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
6. **热区**：整块头像 + 角标外扩 4px（草图 `.av.has-stack::after`）；实现里如果条目头像原本有跳转行为，点按优先由角标热区接管（展开/钉住），其余区域保留原行为。

## 3. 叠堆表

| 叠堆位置 | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 正面（第 1 枚） | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo（优先）；否则 10px · 2px 圆角方图（图标徽标） | 订阅带同步源或图标徽标 + 角标开启 |
| 后层 | **视图角标**（新） | 宿主 | 10px 圆片 + 7px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 后层 | 图标徽标（让位） | 插件（既有字段） | 同图标徽标 | 同步源与图标徽标同时存在（今天会被同步源顶掉） |
| 左上（不动） | 未读（既有） | 宿主 | 8px 墨点 / 数字 | 条目内未读时 |

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。

## 4. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标叠堆全开；推荐视图文字药丸收成左下叠堆；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套叠堆；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观零变化（仅同步源 + 图标徽标双存时多垫一层图标徽标）。
- 关闭开关时「显示范围」行隐藏（渐进披露），设置卡片底部预览回到「现状文字药丸」并提示「已关闭角标」。

## 5. 设置项

**落位**：设置 → 外观 → 阅读 → 「卡片与列表」组，`未读标记` 正下方、`引文样式` 上方（`AppearanceSettings.tsx` 第 1067–1097 行之间）。

**文案（中文 / 英文）**：

| 项 | 中文 | 英文 |
| --- | --- | --- |
| 行名 | 订阅图标角标 | Feed icon badges |
| 说明 | 在订阅图标左下角叠放同步源、图标徽标与推荐视图的视图标记；悬浮或点击可错开查看。关闭后回到名称旁的文字标签。 | Stack sync source, icon badge and recommended-view type markers on the bottom-left of feed icons; hover or click to fan them out. When off, labels return beside the feed name. |
| 范围行名 | 显示范围 | Where to show |
| 范围说明 | 选「订阅栏和条目」时，条目列表与推荐流里的订阅头像也挂同一套角标，推荐流顶行文字标签一并向左下角角标收起。 | "Sidebar and entries" also badges feed avatars in entry lists and the recommended stream, folding its top-row text pill into the bottom-left badge. |
| 段选项 | 仅订阅栏 / 订阅栏和条目 | Sidebar only / Sidebar and entries |
| 关闭提示（预览块内） | 已关闭角标：不显示任何图标角标，推荐视图恢复名称旁的文字标签。 | Badges off: no corner badges; recommended view shows text labels beside names again. |

**建议的 UI setting key**（落在 `frontend/src/hooks/useUISettings.ts`，需要同时登记 `UISettings` 接口、`defaultUISettings`、归一化白名单、导入导出结构）：

- `feedIconBadges: boolean`，默认 `true`
- `feedIconBadgeScope: "sidebar" | "all"`，默认 `"sidebar"`

**i18n key**（`public/locales/{zh,en}/common.json` → `appearance_reading`，中英同步）：

- `feed_icon_badges`、`feed_icon_badges_hint`
- `feed_icon_badge_scope`、`feed_icon_badge_scope_hint`
- `feed_icon_badge_scope_sidebar`、`feed_icon_badge_scope_all`
- `feed_icon_badges_off_note`

## 6. 实现提示（确认后进子树时照此拆）

1. **新组件** `frontend/src/components/feed/FeedIconBadges.tsx`：
   - props 建议 `{ src, alt, size, syncSource?, badgeIconPath?, contentType?, placement: "sidebar" | "entry", unreadPosition? }`，内部按开关/范围/未读位置决定 `mobileClass` 与角标；`FeedIconWithSyncSourceBadge` 改成薄包装或直接替换全部调用点。
   - DOM 结构：`.feed-badge-stack`（`--n`、`--maxi`）下每层一枚 `.feed-badge-layer`（`--i`、`z-index`、`title`），用纯 CSS 变量驱动收起 / 错开两种 `transform`；交互状态用 CSS `:hover` / `:focus-visible` + React `open`（点击钉住）切换，避免 JS 逐帧动画。
   - 关闭/范围用 `useUISettingKey("feedIconBadges")`、`useUISettingKey("feedIconBadgeScope")`；层序函数 `stackLayers(feed, {view})` 与草图一致。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`FeedItem.tsx`、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处
   - 其它：`SmartViewFolder` 等复用了订阅角标的位置
3. **未读定位冲突**：`UnreadBadgeCustomizer` 可把未读改到四角；若 `unreadBadge.position` 指向左下，叠堆切到右下（`left:auto; right:-2px`，错开方向镜像向左）。
4. **可访问性**：头像容器做成 `<button type="button">` 或 `role="button"` + `tabIndex=0`；`aria-label` 汇总（如「角标：视图 社交媒体、同步源 Miniflux、图标徽标」）；`aria-expanded` 跟随钉住态；`Enter/Space` 切换、`Esc` 收回、点击外部收回。
5. **测试**：补 `FeedIconBadges.test.tsx`（一号、二号、三号层序；关闭态；范围两档；悬浮 / 点击钉住 / Esc；未读占左下让位；`title` 文案）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
6. **走查两处**：`useUISettings` 导入导出与 localStorage 迁移；侧栏行宽固定（名称 truncate）与条目行文字在错开时不被裁切（`overflow` 祖先检查）。

## 7. 待 k 拍板

1. **视图标记一律只留图标**（侧栏行、推荐流顶行、文件夹行都收掉文字）—— 草图按「收」画；想保留文字药丸就只加角标、不删药丸。
2. **同步源 + 图标徽标双存时都保留**（图标徽标垫在后面，不再被顶掉）—— 草图按「都保留」画；若沿用今天「同步源顶掉图标徽标」就删后层那枚。
3. **错开方向**按「向右排成一排」（0 / 11 / 22px，沿底对齐）；想向上排或做扇形弧线可以改。
4. **设置卡片底部的小「效果预览」块**要不要（草图里有，可悬浮预览头像试错开）；**默认值**按开关「开」+ 范围「仅订阅栏」（升级用户零变化；画板默认切到「订阅栏和条目」以便看条目效果）。

## 8. 草图验收记录（ego 浏览器实测，v2）

- 视口 1558：overview（1558×1178）/ desktop（1558×1030）/ settings（1558×1000）/ mobile（1558×1000）四页均无横向溢出。
- 层数生成：侧栏 7 行 `1/1/2/2/3/2/1`；推荐流条目 5 条 `1/2/2/3/2`；设置与移动预览各 2 个叠堆（`3,2` 与 `2,3`）。
- 悬浮 / 点击 / 收起（`getComputedStyle` 实测）：
  - 收起居中态（3 层）：`translate(0,0)` / `(2,-2)` / `(4,-4)`
  - 悬浮（`mouseMoved` 到条目与侧栏头像）：`:hover` 成立，层变为 `(0,0)` / `(11,0)` / `(22,0)`
  - 点击钉住后移开鼠标：`is-open` 成立、`hover=false`，仍为 `(0,0)` / `(11,0)` / `(22,0)`
  - 点空白处：`is-open` 移除，回到 `(0,0)` / `(2,-2)` / `(4,-4)`
  - 键盘：`focus()` + `Enter` 打开、`Esc` 关闭（`tabindex=0`）
- desktop 演示三态计数（`getClientRects`）：开·订阅栏和条目 → 侧栏叠堆 7、条目叠堆 5、条目药丸 0、文件夹 chip 2；开·仅订阅栏 → 条目叠堆 0、条目药丸 5；关 → 叠堆 0、侧栏药丸 9（7 订阅 + 2 文件夹）、条目药丸 5、chip 0。
- settings：开 + 仅订阅栏 → 预览显示 1 个叠堆 1 个药丸；切「订阅栏和条目」→ 2 个叠堆 0 药丸，悬浮预览条目头像层变为 `(0,0)` / `(11,0)`；关 → 叠堆 0、药丸 2、范围行隐藏、关闭提示出现。
- mobile：开关 × 范围联动手机 A 列表（all → 4 叠堆 0 药丸；sidebar → 0 叠堆 4 药丸；off → 范围行高度 0、4 药丸）。
- 截图见 `shots/`：`01-overview`、`02-desktop-all`、`03-desktop-sidebar-collapsed-zoom`、`04-desktop-sidebar-hover-zoom`、`05-desktop-entries-zoom`、`06-desktop-entry-hover-zoom`、`07-desktop-sidebar-only`、`08-desktop-off`、`09-settings`、`10-settings-all`、`11-settings-off`、`12-mobile`。