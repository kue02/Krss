# 订阅图标角标 · 设计说明（草图 v4）

- 日期：2026-12-29
- 状态：**v4 草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 沿革：v1「四角分工」被 k 否决 → v2「左下叠成一摞」k 仍不满意（位置说错了，应在右下）→ v3「右下迷你头像组、横向相叠、向右散开」k 指出徽标明显超出头像框、订阅栏展开方式不对 → **v4：不管几枚都收在头像右下角一摞硬币里（不越界），悬浮 / 点击向下挂成一列；条目栏挂在头像下方左侧沟里，订阅栏垫一张白底浮层小卡片盖在下方行之上**。
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开；桌面 / 移动画板里头像可真实悬浮、点击、键盘操作）
- 截图：`shots/`（01–13，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景描边）。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就叠不下。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：右下角硬币摞（不越界）+ 向下展开

### 2.1 参考与取舍

| 参考 | 做法 | 本设计取什么 |
| --- | --- | --- |
| HeroUI v3 AvatarGroup（`avatar-group.css`） | 圆片相叠；`overlap="ring"` 用 `box-shadow: 0 0 0 2px var(--background)` 做背景色接缝 | 圆片 + 背景色接缝描边的语汇（缩到 1px / 10px 角标）；**不横向铺开**，改为收在右下角一摞、展开向下 |
| HASH Design / Koala UI AvatarGroup | 悬浮被盖住的那枚抬到最前；溢出用 `+N` | 不做 `+N`（当前最多 3 枚，三枚都能展开看清）；超过 3 枚时用步进收窄兜底不越界 |
| 折叠文件夹式堆叠（k 的 v2 方向） | 叠在一起、悬浮 / 点击错开 | 收起 = 一摞硬币（正面 + 向左上露 3px 边）；展开 = 向下挂成一列，每枚整枚露出 |

### 2.2 收起态（默认）：右下角一摞硬币，不管几枚都收在框内

- **位置**：右下角锚点 `right:-2px; bottom:-2px`（与今天单枚角标的位置完全一致）。
- **形态**：每枚 10px **圆片**（图标徽标也裁成圆形头像），1px 背景色接缝描边（`box-shadow: 0 0 0 1px var(--ring)`），内图标 6.5px / Logo padding 1.5px。
- **叠法**：全部以右下角为基准叠放，正面 `--i:0` 不动，后层 `translate(-4px·i, -4px·i)` 向**左上**各让 4px（压在正面下面：`z-index: calc(9 - var(--i))`），每层只露 3px 月牙边。
- **枚数总占**：1 枚 10px、2 枚 14px、3 枚 18px —— 在 16px 头像上三枚恰好占满头像框（左/上边缘对齐头像框，只向右下外探 2px，同今天单枚角标），**不向左溢出**；20px 头像上 3 枚占 18px（距左/上各 4px）。
- **层序（正面 → 后层）**：**身份角标 → 视图角标 → 图标徽标**。
  - 正面整枚露出、始终是订阅身份：有同步源 = 同步源（圆片 + Logo）；否则 = 图标徽标（圆形头像图）。
  - 只有视图角标时它独自站正面；单枚角标不叠，直接停在右下（同今天）。
  - 同步源与图标徽标双存时图标徽标垫最底，**不再被顶掉**。
- **超过三枚的兜底**：后层步进取 `min(4px, 8px / (n - 1))`，总占恒 ≤ 18px，永远收在右下角框内（`--step` 由 `stackHTML` 按枚数注入）。

### 2.3 展开态：向下挂成一列（悬浮 / 点击 / 键盘聚焦）

- **触发**：鼠标悬浮头像、点一下头像 / 角标（触屏点按，钉住不散）、键盘聚焦（`:focus-visible`）；移开、点空白或 `Esc` 收回。
- **形态**：正面不动留在右下角，后层依次向下平移 `i × 12px`（步进 12px、2px 缝），挂成一列：身份 → 视图角标 → 图标徽标，每枚整枚露出。
- **条目栏（推荐流 / 条目列表）**：头像 20px，列 x 落在头像正下方的左侧沟里（`x = 头像右缘 + 2px - 10px`，离正文列 8px），不压标题正文；不需要卡片底。
- **订阅栏（行高 32px、行距 4px，竖向没空间）**：列下面垫一张**白底小卡片**（宽 18px = 角标 10px + 左右各 4px 内边距，圆角 8px、`1px rgba(9,9,11,.08)` 描边 + 轻投影，随头像 `z-index: 30` 浮在行上），盖在下方一两行头像之上，读作浮层而不是压字；收起重排、**不挤行高**。单枚不展开，因此也不垫卡片（仅 `is-multi` 才显示）。
- **悬浮桥**：展开区整块（`::after`，与展开列同尺寸）在展开后接管指针事件，指针从摞移到下方任一枚（跨过 2px 缝）hover 不断。
- **动效**：只动 `transform`（无重排），`0.2s cubic-bezier(.2,.75,.3,1)`，后层延迟 `i × 30ms`；`prefers-reduced-motion: reduce` 关闭过渡。
- 每枚角标保留原悬浮提示：`视图：社交媒体` / `同步源：Miniflux` / `图标徽标`。

### 2.4 规则与边界

1. **左上未读不动**：未读（8px 墨点 / 数字）默认仍在左上。
2. **未读被自定义到右下时**：未读优先，角标摞让到左下（同款叠法，展开方向同样向下）。
3. **视图只留图标**：推荐视图在桌面与移动统一用右下角标；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留一个 16px 图标 chip。
4. **关掉开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
5. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；视图角标、硬币摞与向下展开都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
6. **热区**：头像 + 摞外扩 4px（草图 `.av.has-stack::after`）；展开后展开列整块都能 hover。实现里头像原有跳转 / 点击行为由角标区优先接管展开 / 钉住，其余区域保留原行为。

## 3. 位置表

| 位置（右下角一摞） | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 正面 · 整枚 | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo（优先）；否则 10px 圆形头像图（图标徽标） | 订阅带同步源或图标徽标 + 角标开启 |
| 后层 1（向左上让 4px） | **视图角标**（新） | 宿主 | 10px 圆片 + 6.5px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 后层 2（双存时垫底，让 8px） | 图标徽标 | 插件（既有字段） | 10px 圆形头像图 | 同步源与图标徽标同时存在（今天会被同步源顶掉） |
| 左上（不动） | 未读（既有） | 宿主 | 8px 墨点 / 数字 | 条目内未读时；本次不改 |

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。

## 4. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标全开；推荐视图文字药丸收成右下角标；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套角标；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观基本不变（仅同步源 + 图标徽标双存时多一枚垫底、三枚时收成一摞）。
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
   - DOM / CSS：`.feed-badge-stack` 为头像内绝对定位于右下角（`right:-2px; bottom:-2px`）的 10×10 锚点；层序 `stackLayers()` 输出 [身份, 视图, 图标]（正面 → 后层）；每层 `--i`，`transform: translate(calc(var(--i) * -1 * var(--step)), calc(var(--i) * -1 * var(--step)))`、`z-index: calc(9 - var(--i))`、`box-shadow: 0 0 0 1px var(--ring)`；`--step` 由枚数注入 `n > 1 ? Math.min(4, 8 / (n - 1)) : 4`；交互用 CSS `:hover` / `:focus-visible` + React `open`（点击钉住）切 `transform: translate(0, calc(var(--i) * 12px))`，不要 JS 逐帧。
   - 订阅栏浮层底：`::before`（仅 `placement="sidebar"` 且枚数 > 1）白底圆角 8px + 描边 + 投影；展开区 `::after` 悬浮桥（展开时 `pointer-events: auto`）保证指针从摞移到下方每一枚不断 hover。
   - 关闭 / 范围用 `useUISettingKey("feedIconBadges")`、`useUISettingKey("feedIconBadgeScope")`。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`components/sidebar/FeedItem.tsx`（行内 padding-left 16px，三枚 18px 收在头像框内）、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置；注意滚动容器 `overflow-y-auto px-1` 里浮层向下盖住下方行时的 `z-index` / 不裁切）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`entry-list/ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处（左侧沟需允许向下挂出 30px 不裁切）
   - 其它：`settings/tabs/FeedsSettings.tsx`、`FolderOverridesDialog.tsx` 等复用了角标的位置
3. **未读定位冲突**：`UnreadBadgeCustomizer` 可把未读改到四角；若 `unreadBadge.position` 指向右下，角标摞切到左下（`right:auto; left:-2px`，仍向下展开）。
4. **可访问性**：头像容器做成 `<button type="button">` 或 `role="button"` + `tabIndex=0`；`aria-label` 汇总（如「角标：视图 社交媒体、同步源 Miniflux、图标徽标」）；`aria-expanded` 跟随钉住态；`Enter/Space` 切换、`Esc` 收回、点击外部收回。
5. **测试**：补 `FeedIconBadges.test.tsx`（单枚 / 两枚 / 三枚层序与几何；超过三枚步进收窄；关闭态；范围两档；悬浮 / 点击钉住 / Esc；悬浮桥 hover 连续；未读占右下让位；`title` 文案）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
6. **走查**：`useUISettings` 导入导出与 localStorage 迁移；侧栏滚动容器 / 条目卡片 `overflow` 不裁切展开列；设置页预览块底部留出展开空间。

## 7. 待 k 拍板

1. **订阅栏展开方式**：现在同样向下挂成一列 + 垫一张白底浮层小卡片（悬浮即可见，盖在下方一两行头像之上，移开即收，不挤行高）；备选 ① 订阅栏不展开，悬浮只做 AvatarGroup 式「抬前」、点击才弹带文字的小气泡 ② 浮层改成向右的小气泡（同一行内，盖住自己行名开头几像素）。
2. **展开排布**：现在正面身份留在角上、其余向下（视图 → 图标）；也可让身份排最下（从上到下：视图 → 图标 → 身份）。
3. **尺寸**：角标 10px、后层步进 4px（三枚收在 18px 内，贴合 16px 头像框）；嫌大可以整体缩到 9px / 步进 3.5px（三枚 16px 整），内图标会小一圈。
4. **统一圆形 / 视图只留图标 / 双存都保留 / 设置预览块 / 默认值**：同前——三枚统一圆片（图标徽标也裁圆）、文字药丸收掉、图标徽标不顶掉、设置卡片底部小「效果预览」留；默认开关「开」+ 范围「仅订阅栏」（画板默认切到「订阅栏和条目」便于看条目效果）。

## 8. 草图验收记录（ego 浏览器实测，v4）

- 视口 1558：overview（1558×1416，docW 1558）/ desktop（1558×1060，docW 1558）/ settings（1558×1000，docW 1558）/ mobile（1558×1000，docW 1558）四页均无横向溢出。
- 收起态几何（block 与头像框相对位置，px）：
  - 侧栏 16px 头像，7 行层数 `1/1/2/2/3/2/1`：1 枚占 10px（左 8 / 上 8 / 右 2 / 下 2）；2 枚占 14px（左 4 / 上 4 / 右 2 / 下 2）；三枚 `三枚同时 · 演示` 占 18px（**左 0 / 上 0 / 右 2 / 下 2**，与头像框左/上边缘对齐，仅右下外探 2px）。
  - 总览「枚数示例」：1 枚 `10×10`、2 枚 `14×14`、3 枚 `18×18`（av16 上 relLeft 8/4/0；av20 上 relLeft 12/8/4，右/下均 +2）。
  - 条目 20px 头像：3 枚占 18px（左 4 / 上 4 / 右 2 / 下 2）。
- 展开态与交互（CDP 真实鼠标 / 键盘事件）：
  - 侧栏三枚（av 16px @ x83 y567）：悬浮 → 三枚 y = `575 / 587 / 599`（x 均 91，步进 12px），`:hover=true`；`::before` 浮层底 `opacity 1`、`background #fff`、`box-shadow 0 0 0 1px rgba(9,9,11,.08), 0 6px 16px -6px rgba(20,18,14,.28)`；下方下一行 top 594 → 展开列压入 15px（草图群组间留白处；真实 app 32px 行 + 4px 行距时按几何估算 3 枚压到下一行头像顶约 4–6px，由浮层卡片盖住）。
  - 指针从摞移到最下一枚（y599 中心）hover 仍为 `true`（悬浮桥生效）。
  - 点击钉住：`is-open=true`，鼠标移开保持 `y = 575 / 587 / 599`；点空白 → open 数 0。
  - 条目三枚（av 20px @ x578 y688，推荐流「三枚同时」）：悬浮 → `x=590`，`y = 700 / 712 / 724`；正文列 left = 608（列宽 10px 落在 590–600，**不压正文**）；移到最下一枚 hover 仍 `true`。
  - 键盘：Tab 聚焦侧栏 GitHub 头像 → `:focus-visible=true`；`Enter` → `is-open=true`，两枚 y 由 `499` 展开为 `499 / 511`；`Esc` → is-open 数 0。
  - 单枚（Twitter 视图角标）：不展开，无浮层底（stack 无 `is-multi`，`::before content: none`）。
- desktop 三态：开·订阅栏和条目 → 侧栏 7 摞 / 条目 5 摞 / 药丸 0；关（demo 切「关」）→ `data-on=0`、摞 0、侧栏药丸 9（7 订阅 + 2 文件夹）、条目药丸 5、chip 0。
- settings：默认开 + 仅订阅栏 → 预览摞 `[n3·side·is-multi, n2·entry·is-multi]`、条目药丸 1；悬浮预览侧栏头像 → 三枚 y = `782 / 794 / 806`、浮层底 `content=""`/`opacity 1`；切「订阅栏和条目」→ scope all、摞 2、药丸 0；关 → `data-on=0`、范围行高 0、摞 0、药丸 2、关闭提示 1。
- mobile：默认开 + 订阅栏和条目 → 列表摞 4（层 `1/2/3/2`，全显示）、药丸 0、预览摞 2（side n2 / entry n3）；悬浮列表三枚 → `x=393`，y = `512 / 524 / 536`。
- 截图 `shots/`：`01-overview`（1558×1416）、`02-desktop-all`、`03-desktop-sidebar-collapsed-zoom`（4x）、`04-desktop-sidebar-hover-zoom`（4x）、`05-desktop-entries-zoom`（3x）、`06-desktop-entry-hover-zoom`（3x）、`07-desktop-sidebar-only`、`08-desktop-off`、`09-settings`、`10-settings-all`、`11-settings-off`、`12-mobile`、`13-settings-hover`（2x，预览悬浮展开）。