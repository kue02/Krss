# 订阅图标角标 · 设计说明（草图 v6）

- 日期：2026-12-29
- 状态：**v6 草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 沿革：v1「四角分工」被否 → v2「左下叠一摞」被否（位置应为右下）→ v3「右下迷你头像组、横向相叠、向右散开」被否（超出头像框、订阅栏展开不对）→ v4「右下角斜向硬币摞 + 向下展开」（k 认可展开方式 / 条目左侧沟 / 订阅栏白底浮层小卡片 / 开关与范围）→ v5「HeroUI AvatarGroup 式横向紧叠一排、步进 4px」（k 看到后要求「再密一些、再紧凑一些，不要新的头像，不要让它往左边顶，也不要往右边顶」）→ **v6：10px 圆片贴头像右下角横向紧叠、步进 3px，1/2/3 枚占 10/13/16px，贴右下角、收在框内、左右都不越出；悬浮 / 点击 / 聚焦向下汇成一列；条目栏落在头像下方左侧沟，订阅栏垫白底浮层小卡片盖下方行**。
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开；桌面 / 移动画板里头像可真实悬浮、点击、键盘操作）
- 截图：`shots/`（01–15，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景描边），且向外探出 2px。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就叠不下。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：右下角框内紧叠一排（密度说话）+ 向下汇成一列

### 2.1 参考与取舍

| 参考 | 做法 | 本设计取什么 |
| --- | --- | --- |
| HeroUI v3 AvatarGroup（`avatar-group.css`） | 圆片相叠；`overlap="ring"` 用 `box-shadow: 0 0 0 2px var(--background)` 做背景色接缝 | 圆片 + 背景色接缝描边的语汇（缩到 1px / 10px 角标）；**叠得更紧**：步进 3px、只露 2px 边（约 20%），让一眼看出「有一摞东西叠起来」而想点进去，不追求每枚都看懂 |
| HASH Design / Koala UI AvatarGroup | 悬浮被盖住的那枚抬到最前；溢出用 `+N` | 不做 `+N`、不加新头像圆片；最多 3 枚都能展开看清；超过 3 枚用步进收窄兜底，总宽锁死 16px |
| 折叠文件夹式堆叠（k 的 v2 方向） | 叠在一起、悬浮 / 点击错开 | 收起 = 贴右下角横向紧叠一排；展开 = 正面不动、后层向右下汇到正面正下方一列，每枚整枚露出 |

### 2.2 收起态（默认）：贴右下角、收在框内、左右都不顶

- **位置**：右下角锚点 `right:0; bottom:0` —— 完全收在头像框内，**不向左溢出、也不向右外探**（今天单枚角标是 `-2px` 外探 2px，改为贴内缘）。
- **形态**：每枚 10px **圆片**（图标徽标也裁成圆形头像），1px 背景色接缝描边（`box-shadow: 0 0 0 1px var(--ring)`），内图标 6.5px / Logo padding 1.5px。
- **叠法**：flex 横排，从左到右 = 后 → 前（`z-index: calc(1 + var(--i))`），相邻 `margin-left: calc(var(--step) - 10px)`；**步进 3px**（每枚露 2px 边 + 1px 接缝），向右贴齐头像右缘、往左长。
- **枚数总占**：1 枚 10px、2 枚 13px、3 枚 16px —— 三枚正好占满 16px 头像宽（左缘对齐头像左缘、右缘对齐头像右缘，上下只占底部 10px），**四边都不越出头像框**；20px 头像上 3 枚占 16px（距左 4px、右 0、底 0）。
- **层序（左 → 右 = 后 → 前）**：**视图角标 → 图标徽标 → 同步源 / 身份角标**。
  - 最右（`--i:maxi`）整枚露出、始终是订阅身份：有同步源 = 同步源（圆片 + Logo）；否则 = 图标徽标（圆形头像图）。
  - 只有视图角标时它独自站最右；单枚角标不叠，直接贴右下角。
  - 同步源与图标徽标双存时图标徽标垫在中间，**不再被顶掉**。
- **超过三枚的兜底**：步进取 `min(3px, 6px / (n - 1))`（4 枚 → 2px、5 枚 → 1.5px），总占恒为 16px，永远收在框内（`--step` 由 `stackHTML` 按枚数注入）。

### 2.3 展开态：向下汇成一列（悬浮 / 点击 / 键盘聚焦）

- **触发**：鼠标悬浮头像、点一下头像 / 角标（触屏点按，钉住不散）、键盘聚焦（`:focus-visible`）；移开、点空白或 `Esc` 收回。
- **形态**：正面（最右那枚）留在角上不动，后层依次向右下汇到正面正下方：`translate(d × step, d × 12px)`（`d = maxi - i`）→ 对齐成 x 相同的一列、步进 12px（2px 缝），从上到下：身份 → 视图角标 → 图标徽标，每枚整枚露出；后层延迟 `d × 30ms`。
- **条目栏（推荐流 / 条目列表）**：头像 20px，列 x 落在头像正下方的左侧沟里（列宽 10px，右缘贴头像右缘，离正文列 10px），不压标题正文；不需要卡片底。
- **订阅栏（行高 32px、行距 4px，竖向没空间）**：列下面垫一张**白底小卡片**（宽 = 角标排宽 + 左右各 4px，上缘包住头像、圆角 8px、`1px rgba(9,9,11,.08)` 描边 + 轻投影，随头像 `z-index: 30` 浮在行上），盖在下方一两行头像之上，读作浮层而不是压字；收起重排、**不挤行高**。单枚不展开，因此也不垫卡片（仅 `is-multi` 才显示）。
- **悬浮桥**：展开区整块（`::after`，与展开列同尺寸）在展开后接管指针事件，指针从一排移到下方任一枚（跨过 2px 缝）hover 不断。
- **动效**：只动 `transform`（无重排），`0.2s cubic-bezier(.2,.75,.3,1)`；`prefers-reduced-motion: reduce` 关闭过渡。
- 每枚角标保留原悬浮提示：`视图：社交媒体` / `同步源：Miniflux` / `图标徽标`。

### 2.4 规则与边界

1. **左上未读不动**：未读（8px 墨点 / 数字）默认仍在左上。
2. **未读被自定义到右下时**：未读优先，角标排让到左下（同款叠法，展开方向同样向下）。
3. **视图只留图标**：推荐视图在桌面与移动统一用右下角标；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留一个 16px 图标 chip。
4. **关掉开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
5. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；视图角标、紧叠与向下展开都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
6. **热区**：头像 + 角标排外扩 4px（草图 `.av.has-stack::after`）；展开后展开列整块都能 hover。实现里头像原有跳转 / 点击行为由角标区优先接管展开 / 钉住，其余区域保留原行为。

## 3. 位置表

| 位置（贴右下角紧叠一排） | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 最右 · 整枚 | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo（优先）；否则 10px 圆形头像图（图标徽标） | 订阅带同步源或图标徽标 + 角标开启 |
| 叠在身份后面（让 3px） | **视图角标**（新） | 宿主 | 10px 圆片 + 6.5px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 再往左垫底（双存时，让 6px） | 图标徽标 | 插件（既有字段） | 10px 圆形头像图 | 同步源与图标徽标同时存在（今天会被同步源顶掉） |
| 左上（不动） | 未读（既有） | 宿主 | 8px 墨点 / 数字 | 条目内未读时；本次不改 |

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。

## 4. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标全开；推荐视图文字药丸收成右下角标；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套角标；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观基本不变（仅同步源 + 图标徽标双存时多一枚垫底、三枚时收成一摞并改为完全贴框内）。
- 关闭开关时「显示范围」行隐藏（渐进披露），设置卡片底部预览回到「现状文字药丸」并提示「已关闭角标」。

## 5. 设置项

**落位**：设置 → 外观 → 阅读 → 「卡片与列表」组，`未读标记` 正下方、`引文样式` 上方（`AppearanceSettings.tsx` 第 1067–1097 行之间）。

**文案（中文 / 英文）**：

| 项 | 中文 | 英文 |
| --- | --- | --- |
| 行名 | 订阅图标角标 | Feed icon badges |
| 说明 | 在订阅图标右下角叠放同步源、图标徽标与推荐视图的视图标记；不管几枚都收在角上，悬浮或点击向下展开查看。关闭后回到名称旁的文字标签。 | Stack sync source, icon badge and recommended-view type markers in the bottom-right corner of feed icons; however many there are, they stay tucked in the corner and expand downward on hover or click. When off, labels return beside the feed name. |
| 范围行名 | 显示范围 | Where to show |
| 范围说明 | 选「订阅栏和条目」时，条目列表与推荐流里的订阅头像也挂同一套角标，推荐流顶行文字标签一并向右下角角标收起。 | "Sidebar and entries" also badges feed avatars in entry lists and the recommended stream, folding its top-row text pill into the bottom-right corner badge. |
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
   - props 建议 `{ src, alt, size, syncSource?, badgeIconPath?, contentType?, placement: "sidebar" | "entry", unreadPosition? }`，内部按开关 / 范围 / 未读位置决定角标；`FeedIconWithSyncSourceBadge` 改成薄包装或直接替换全部调用点。
   - DOM / CSS：`.feed-badge-stack` 为头像内绝对定位于右下角的 10px 高锚点（`right: 0; bottom: 0; display: flex; align-items: center; width: max-content; height: 10px`），每枚 `position: relative; margin-left: calc(var(--step) - 10px)`（首枚 0）、`z-index: calc(1 + var(--i))`、`box-shadow: 0 0 0 1px var(--ring)`；层序 `stackLayers()` 输出 [视图, 图标, 同步/身份]（后 → 前，最右为身份）；`--step` 由枚数注入 `n > 1 ? Math.min(3, 6 / (n - 1)) : 3`；交互用 CSS `:hover` / `:focus-visible` + React `open`（点击钉住）切 `transform: translate(calc((var(--maxi) - var(--i)) * var(--step)), calc((var(--maxi) - var(--i)) * 12px))`，不要 JS 逐帧。注意 `.fb-stack` 显示态必须用 `display: flex`（不能在别处被 `display:block` 覆盖，否则会竖排）。
   - 订阅栏浮层底：`::before`（仅 `placement="sidebar"` 且枚数 > 1）白底圆角 8px + 描边 + 投影，`top: -12px; bottom: calc(-1 * (var(--maxi) * 12px) - 4px); left/right: -4px`（上缘包住头像）；展开区 `::after` 悬浮桥（展开时 `pointer-events: auto`）保证指针从一排移到下方每一枚不断 hover。
   - 关闭 / 范围用 `useUISettingKey("feedIconBadges")`、`useUISettingKey("feedIconBadgeScope")`。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`components/sidebar/FeedItem.tsx`、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置；注意滚动容器 `overflow-y-auto px-1` 里浮层向下盖住下方行时的 `z-index` / 不裁切）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`entry-list/ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处（左侧沟需允许向下挂出 30px 不裁切）
   - 其它：`settings/tabs/FeedsSettings.tsx`、`FolderOverridesDialog.tsx` 等复用了角标的位置
3. **未读定位冲突**：`UnreadBadgeCustomizer` 可把未读改到四角；若 `unreadBadge.position` 指向右下，角标排切到左下（`right: auto; left: 0`，仍向下展开）。
4. **可访问性**：头像容器做成 `<button type="button">` 或 `role="button"` + `tabIndex=0`；`aria-label` 汇总（如「角标：视图 社交媒体、同步源 Miniflux、图标徽标」）；`aria-expanded` 跟随钉住态；`Enter/Space` 切换、`Esc` 收回、点击外部收回。
5. **测试**：补 `FeedIconBadges.test.tsx`（单枚 / 两枚 / 三枚层序与几何；超过三枚步进收窄；关闭态；范围两档；悬浮 / 点击钉住 / Esc；悬浮桥 hover 连续；未读占右下让位；`title` 文案）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
6. **走查**：`useUISettings` 导入导出与 localStorage 迁移；侧栏滚动容器 / 条目卡片 `overflow` 不裁切展开列；设置页预览块底部留出展开空间。

## 7. 待 k 拍板

1. **密度**：已按 k 意见收到步进 3px（只露 2px 边），三枚 10+3+3 = 16px 正好占满头像宽、贴右下角、左右都不越出框。还想更密只能缩圆片本身（8px 圆片、三枚 14px）或减少同现角标数量，这条线待 k 定。
2. **订阅栏展开方式**：现在向下汇成一列 + 白底浮层小卡片（悬浮即可见，盖在下方一两行头像上，移开即收，不挤行高）；备选 ① 订阅栏不展开，悬浮只做「抬前」、点击才弹带文字的小气泡 ② 浮层改向右的小气泡（同一行内，盖住自己行名开头几像素）。
3. **展开排布**：现在正面身份留在角上、其余向下（视图 → 图标）；也可让身份排最下（从上到下：视图 → 图标 → 身份）。
4. **统一圆形 / 视图只留图标 / 双存都保留 / 设置预览块 / 默认值**：同前——三枚统一圆片、文字药丸收掉、图标徽标不顶掉、设置卡片底部小「效果预览」留；默认开关「开」+ 范围「仅订阅栏」。面板默认切到「订阅栏和条目」以便看条目效果。

## 8. 草图验收记录（ego 浏览器实测，v6）

- 视口 1558：overview（1558×1621，docW 1558）/ desktop（1558×1060）/ settings（1558×1000）/ mobile（1558×1000）四页均无横向溢出（`scrollWidth == clientWidth`）。
- 收起态几何（block 与头像框相对位置，px，rel = 角标外接矩形 − 头像矩形）：
  - 总览「枚数示例」av16：1 枚 `10×10`（l6 t6 r0 b0）、2 枚 `13×10`（l3 t6 r0 b0）、3 枚 `16×10`（l0 t6 r0 b0）；av20：1 枚 l10 t10、2 枚 l7 t10、3 枚 l4 t10，r/b 均 0。**没有任何一枚越出头像框（左右上下都不外探）**。
  - 总览「枚数更多」：4 枚 / 5 枚总宽均 `16px`（l0 @av16，l4 @av20），步进 2px / 1.5px。
  - 侧栏 16px 头像 7 行层数 `1/1/2/2/3/2/1`：1 枚占 10px（l6 t6 r0 b0）、2 枚 13px（l3 t6）、三枚 `三枚同时 · 演示` 16px（l0 t6 r0 b0）；7 行名称起点均为 x=107（与头像左缘间距不变，角标不占文字位）。
  - 条目 20px 头像：1 枚 l10 t10、2 枚 l7 t10、3 枚 l4 t10，r/b 均 0；正文列 left = 608 不变。
- 展开态与交互（CDP 真实鼠标 / 键盘事件）：
  - 总览三枚（av16 @x230 y737）：悬浮 → 三枚 x 均 236、y = `743 / 755 / 767`（正面 743 留在角上，后层步进 12px 向下）；5 枚示意 → x 均 281、y = `855 / 867 / 879 / 891 / 903`。
  - 侧栏三枚（av16 @x83 y567）：悬浮 → 三枚 x 均 89、y = `573 / 585 / 597`；`::before` 浮层底 `opacity 1`、`background #fff`，上缘包住头像（卡片顶 y≈561），下缘盖到 601；指针移到最下一枚（y602）hover 仍 `true`（悬浮桥生效）；键盘聚焦 `:focus-visible=true` 时同样展开为 x89 / y 573·585·597；`click()` → `.is-open` 数 1，`Esc` → 0。
  - 条目三枚（av20，推荐流「三枚同时」）：悬浮 → x 均 588、y = `698 / 710 / 722`，正文列 left = 608（列宽 10px 落在 588–598，**离正文 10px 不压字**）。
  - 解剖图（64px 头像、30px 角标放大 3x）：收起 x = 203 / 212 / 221（步进 9px，最右右缘 251 = 头像右缘 251）；展开（`is-fan`）x 均 522、y = 317 / 353 / 389（步进 36px），白卡片 `opacity 1` 且 `left -26 / right -10 / top -40 / bottom -84` 完整包住头像与三枚（无露边）。
- desktop 三态（demo 顶栏按钮）：默认「开 · 订阅栏和条目」→ 侧栏 7 摞 / 条目 5 摞 / 药丸 0 / 文件夹 chip 2；「开 · 仅订阅栏」→ 侧栏 7 摞 / 条目 0 摞 / 条目药丸 5；「关」→ `data-on=0`、摞 0、侧栏药丸 9、条目药丸 5、chip 0。
- settings：默认开 + 仅订阅栏 → 预览侧栏摞 `16×10 flex l0 r0 b0`、条目摞 `display:none`、可见药丸 1、范围行高 80、关闭提示 none；悬浮预览侧栏头像 → x 均 531、y = `780 / 792 / 804`、浮层底 `opacity 1 / #fff`；切「订阅栏和条目」→ 侧栏摞 16×10（l0 r0 b0）+ 条目摞 13×10（l7 r0 b0）、药丸 0；关 → `data-on=0`、两摞均 none、药丸 2、范围行高 0、关闭提示 flex。
- mobile：默认开 + 订阅栏和条目 → 列表 6 摞层数 `1/2/3/2/2/3`，宽度 `10/13/16/13/13/16`，r/b 均 0。
- 截图 `shots/`：`01-overview`（1558×1621）、`02-desktop-all`、`03-desktop-sidebar-collapsed-zoom`（4x）、`04-desktop-sidebar-hover-zoom`（4x）、`05-desktop-entries-zoom`（3x）、`06-desktop-entry-hover-zoom`（3x）、`07-desktop-sidebar-only`、`08-desktop-off`、`09-settings`、`10-settings-all`、`11-settings-off`、`12-mobile`、`13-settings-hover`（3x，预览悬浮展开）、`14-overview-many-zoom`（3x，4/5 枚密度）、`15-overview-expanded-zoom`（2x，解剖图 ② 展开 + 白卡片）。