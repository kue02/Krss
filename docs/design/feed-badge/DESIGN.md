# 订阅图标角标 · 设计说明（草图 v7）

- 日期：2026-12-29
- 状态：**v7 草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 沿革：v1「四角分工」被否 → v2「左下叠一摞」被否（位置应为右下）→ v3「右下迷你头像组、横向相叠、向右散开」被否（超出头像框、订阅栏展开不对）→ v4「右下角斜向硬币摞 + 向下展开」（k 认可展开方式 / 条目左侧沟 / 订阅栏白底浮层小卡片 / 开关与范围）→ v5「HeroUI AvatarGroup 式横向紧叠、步进 4px、右缘外探」被否 → v6「步进 3px、左右都不越出头像框」（k 读后更正：语音输入有误，原意是**不要往左顶，可以往右顶，但右边有边界，到边界后再加要更紧密**）→ **v7：身份角标整枚钉在头像右下角原位不动，其余角标叠在它右边依次错开——不往左顶、只往右长；最多长出头像右缘 6px 到边界；到边界后再加角标就自动收紧步进（总宽锁死 16px）；悬浮 / 点击 / 聚焦时身份留在角上，后层向左下汇到身份正下方一列；条目栏落在头像下方左侧沟，订阅栏垫白底浮层小卡片（画在头像容器上、不遮头像）**。
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开；桌面 / 移动画板里头像可真实悬浮、点击、键盘操作）
- 截图：`shots/`（01–15，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景描边），且向外探出 2px。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就叠不下。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：钉住右下角、往右紧叠一排（密度说话）+ 向下汇成一列

### 2.1 参考与取舍

| 参考 | 做法 | 本设计取什么 |
| --- | --- | --- |
| HeroUI v3 AvatarGroup（`avatar-group.css`） | 圆片相叠；`overlap="ring"` 用 `box-shadow: 0 0 0 2px var(--background)` 做背景色接缝 | 圆片 + 背景色接缝描边的语汇（缩到 1px / 10px 角标）；**叠得更紧**：步进 3px、只露 2px 边（约 20%），让一眼看出「有一摞东西叠起来」而想点进去，不追求每枚都看懂 |
| HASH Design / Koala UI AvatarGroup | 悬浮被盖住的那枚抬到最前；溢出用 `+N` | 不做 `+N`、不加新头像圆片；最多 4 枚内都能展开看清；到边界后（第 4 枚起）步进收窄、总宽锁死 16px |
| 折叠文件夹式堆叠（k 的 v2 方向） | 叠在一起、悬浮 / 点击错开 | 收起 = 钉在头像右下角、往右紧叠一排；展开 = 身份留在角上不动，后层向左下汇到身份正下方一列，每枚整枚露出 |

### 2.2 收起态（默认）：钉住右下角、只往右长、到边界收紧

- **锚点**：**身份角标整枚钉在头像右下角原位**（`left: calc(100% - 10px); bottom: 0`，即角标左缘 = 头像右缘 − 10px —— 与今天单枚角标的位置一致），不随枚数移动；其余角标叠在它右边依次排开。**不往左顶**：头像左下角 6px 宽的区域始终空着。
- **形态**：每枚 10px **圆片**（图标徽标也裁成圆形头像），1px 背景色接缝描边（`box-shadow: 0 0 0 1px var(--ring)`），内图标 6.5px / Logo padding 1.5px。
- **叠法**：flex 横排，从左到右 = 前 → 后（`z-index: calc(9 - var(--i))`，`--i:0` 是身份），相邻 `margin-left: calc(var(--step) - 10px)`；**步进 3px**（每枚露 2px 边 + 1px 接缝），**往右长**。
- **枚数总占**：1 枚 10px（右缘 = 头像右缘，内缩 6px）、2 枚 13px（右缘出头像 3px）、3 枚 16px（右缘出头像 6px = **边界**）；20px 头像上同理（左缘距头像左缘 10px，右缘出头像最多 6px）。
- **边界取值**：最多长出头像右缘 **6px** —— 16px 头像的订阅栏行名字在头像右缘 +8px（x=107 vs 99），3 枚右缘 105 离名字还留 2px；20px 条目头像离正文列 10px，3 枚右缘 604 离正文 608 还留 4px。头像左下角始终空着。
- **层序（左 → 右 = 前 → 后）**：**同步源 / 身份角标 → 图标徽标 → 视图角标**（后面还有额外示意角标时继续往右垫）。
  - 最左（`--i:0`）整枚露出、始终是订阅身份：有同步源 = 同步源（圆片 + Logo）；否则 = 图标徽标（圆形头像图）。
  - 只有视图角标时它独自站最左；单枚角标不叠，直接钉在右下角。
  - 同步源与图标徽标双存时图标徽标垫在身份后面（往右让 3px），**不再被顶掉**。
- **到边界后再加的兜底**：**步进取 `min(3px, 6px / (n - 1))`**（3 枚 3px → 到边界；4 枚 2px、5 枚 1.5px），总占恒为 16px（右缘 = 头像右缘 +6px），**越过边界不是继续往外长，而是自动收紧步进**（`--step` 由 `stackHTML` 按枚数注入）；边越来越细，靠密度说话。

### 2.3 展开态：向下汇成一列（悬浮 / 点击 / 键盘聚焦）

- **触发**：鼠标悬浮头像、点一下头像 / 角标（触屏点按，钉住不散）、键盘聚焦（`:focus-visible`）；移开、点空白或 `Esc` 收回。
- **形态**：**身份（最左那枚）留在角上不动**，后层依次向左下汇到身份正下方：`translate(-i × step, i × 12px)` → 对齐成 x 相同的一列（列左缘 = 身份左缘 = 头像右缘 − 10px）、步进 12px（2px 缝），从上到下：身份 → 图标徽标 → 视图角标，每枚整枚露出；后层延迟 `i × 30ms`。
- **条目栏（推荐流 / 条目列表）**：头像 20px，身份钉在右下角、其余往右最多出 6px（离正文 4px）；展开列落在头像正下方的左侧沟里（列宽 10px，列右缘 = 头像右缘，离正文列 10px），不压标题正文；不需要卡片底。
- **订阅栏（行高 32px、行距 4px，竖向没空间）**：列下面垫一张**白底小卡片**（宽 = 头像宽 + 8px、以头像为中心左右各 4px；上缘在头像上方 6px 包住头像，下缘到展开列最后一枚下方 4px；圆角 8px、`1px rgba(9,9,11,.08)` 描边 + 轻投影），画在头像容器 `::before` 上（`z-index:-1`，随头像在悬浮时 `z-index: 30` 浮在行上），**头像与角标都画在卡片之上、不被白块盖住**；盖在下方一两行头像之上，读作浮层而不是压字；收起重排、**不挤行高**。单枚不展开，因此也不垫卡片（仅 `is-multi` 才显示）。关掉开关时卡片一并隐藏。
- **悬浮桥**：展开区整块（`.fb-stack::after`，与展开列同尺寸）在展开后接管指针事件，指针从一排移到下方任一枚（跨过 2px 缝）hover 不断。
- **动效**：只动 `transform`（无重排），`0.2s cubic-bezier(.2,.75,.3,1)`；`prefers-reduced-motion: reduce` 关闭过渡。
- 每枚角标保留原悬浮提示：`视图：社交媒体` / `同步源：Miniflux` / `图标徽标`。

### 2.4 规则与边界

1. **左上未读不动**：未读（8px 墨点 / 数字）默认仍在左上。
2. **未读被自定义到右下时**：未读优先，角标排让到左下（镜像，改为钉在左下、往右长 / 展开方向同样向下）。
3. **视图只留图标**：推荐视图在桌面与移动统一用右下角标；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留一个 16px 图标 chip。
4. **关掉开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
5. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；视图角标、紧叠与向下展开都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
6. **热区**：头像 + 角标排外扩 4px（草图 `.av.has-stack::after`）；展开后展开列整块都能 hover。实现里头像原有跳转 / 点击行为由角标区优先接管展开 / 钉住，其余区域保留原行为。

## 3. 位置表

| 位置（钉住右下角、往右紧叠一排） | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 最左 · 整枚（钉住不动） | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo（优先）；否则 10px 圆形头像图（图标徽标） | 订阅带同步源或图标徽标 + 角标开启 |
| 往右第一枚（让 3px） | 图标徽标 | 插件（既有字段） | 10px 圆形头像图 | 同步源与图标徽标同时存在（今天会被同步源顶掉） |
| 往右第二枚（让 6px） | **视图角标**（新） | 宿主 | 10px 圆片 + 6.5px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 左上（不动） | 未读（既有） | 宿主 | 8px 墨点 / 数字 | 条目内未读时；本次不改 |

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。

## 4. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标全开；推荐视图文字药丸收成右下角标；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套角标；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观基本不变（单枚钉回右下角原位；双存时多一枚垫在右侧、三枚时往右出头像 6px）。
- 关闭开关时「显示范围」行隐藏（渐进披露），设置卡片底部预览回到「现状文字药丸」并提示「已关闭角标」。

## 5. 设置项

**落位**：设置 → 外观 → 阅读 → 「卡片与列表」组，`未读标记` 正下方、`引文样式` 上方（`AppearanceSettings.tsx` 第 1067–1097 行之间）。

**文案（中文 / 英文）**：

| 项 | 中文 | 英文 |
| --- | --- | --- |
| 行名 | 订阅图标角标 | Feed icon badges |
| 说明 | 在订阅图标右下角叠放同步源、图标徽标与推荐视图的视图标记；身份钉在角上，其余往右紧叠，到了边界就更紧密，悬浮或点击向下展开查看。关闭后回到名称旁的文字标签。 | Stack sync source, icon badge and recommended-view type markers in the bottom-right corner of feed icons; the identity stays pinned in the corner, the rest stack to the right and tighten at the edge, expanding downward on hover or click. When off, labels return beside the feed name. |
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
   - DOM / CSS：`.feed-badge-stack` 为头像内绝对定位于右下角的 10px 高锚点（`left: calc(100% - 10px); right: auto; bottom: 0; display: flex; align-items: center; width: max-content; height: 10px`），每枚 `position: relative; margin-left: calc(var(--step) - 10px)`（首枚 0）、`z-index: calc(9 - var(--i))`、`box-shadow: 0 0 0 1px var(--ring)`；层序 `stackLayers()` 输出 [同步源, 图标徽标, 视图角标, ...]（`--i:0` 为身份、钉在角上，其余往右垫）；`--step` 由枚数注入 `n > 1 ? Math.min(3, 6 / (n - 1)) : 3`；交互用 CSS `:hover` / `:focus-visible` + React `open`（点击钉住）切 `transform: translate(calc(var(--i) * var(--step) * -1), calc(var(--i) * 12px))`，不要 JS 逐帧。注意 `.fb-stack` 显示态必须用 `display: flex`（不能在别处被 `display:block` 覆盖，否则会竖排）。
   - 订阅栏浮层底：画在**头像容器**（不是角标栈）的 `::before` 上（仅 `placement="sidebar"` 且枚数 > 1），`z-index:-1`、`left:-4px; width: calc(头像宽 + 8px); top:-6px; bottom: calc(-1 * (var(--maxi) * 12px) - 4px)`，白底圆角 8px + 描边 + 投影；头像容器在展开 / 悬浮 / 钉住时 `z-index: 30` 形成层叠上下文，卡片浮在行上但**垫在头像与角标之下**（不要画在角标栈上，否则白块会盖住头像）。展开区 `::after` 悬浮桥（展开时 `pointer-events: auto`）保证指针从一排移到下方每一枚不断 hover；头像容器需带 `--maxi`（= 枚数 − 1）。
   - 关闭 / 范围用 `useUISettingKey("feedIconBadges")`、`useUISettingKey("feedIconBadgeScope")`。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`components/sidebar/FeedItem.tsx`、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置；注意滚动容器 `overflow-y-auto px-1` 里浮层向下盖住下方行时的 `z-index` / 不裁切）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`entry-list/ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处（左侧沟需允许向下挂出 30px 不裁切）
   - 其它：`settings/tabs/FeedsSettings.tsx`、`FolderOverridesDialog.tsx` 等复用了角标的位置
3. **未读定位冲突**：`UnreadBadgeCustomizer` 可把未读改到四角；若 `unreadBadge.position` 指向右下，角标排镜像到左下（`right: auto; left: 0`，仍向下展开）。
4. **可访问性**：头像容器做成 `<button type="button">` 或 `role="button"` + `tabIndex=0`；`aria-label` 汇总（如「角标：视图 社交媒体、同步源 Miniflux、图标徽标」）；`aria-expanded` 跟随钉住态；`Enter/Space` 切换、`Esc` 收回、点击外部收回。
5. **测试**：补 `FeedIconBadges.test.tsx`（单枚 / 两枚 / 三枚层序与几何；超过三枚步进收窄；关闭态；范围两档；悬浮 / 点击钉住 / Esc；悬浮桥 hover 连续；未读占右下让位；`title` 文案）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
6. **走查**：`useUISettings` 导入导出与 localStorage 迁移；侧栏滚动容器 / 条目卡片 `overflow` 不裁切展开列；设置页预览块底部留出展开空间。

## 7. 待 k 拍板

1. **密度**：按 k 意见改为「只往右长、到边界再收紧」—— 身份钉在右下角，其余往右错开，步进 3px（露 2px 边）；2 枚右缘出 3px、3 枚出 6px 到边界（总宽 16px），4 枚起步进自动收到 2px / 1.5px（总宽仍 16px）。边界 6px（离名字 2px）与起收步进是否合适、还要不要更密，待 k 定。
2. **订阅栏展开方式**：现在同样向下挂成一列 + 白底浮层小卡片（悬浮即可见，盖在下方一两行头像上，移开即收，不挤行高）；备选 ① 订阅栏不展开，悬浮只做「抬前」、点击才弹带文字的小气泡 ② 浮层改向右的小气泡（同一行内，盖住自己行名开头几像素）。
3. **展开排布**：现在身份留在最上、其余依次向下汇到它正下方（从上到下：身份 → 图标 → 视图）；也可让身份排最下（从上到下：视图 → 图标 → 身份）。
4. **统一圆形 / 视图只留图标 / 双存都保留 / 设置预览块 / 默认值**：同前——三枚统一圆片、文字药丸收掉、图标徽标不顶掉、设置卡片底部小「效果预览」留；默认开关「开」+ 范围「仅订阅栏」。画板默认切到「订阅栏和条目」以便看条目效果。

## 8. 草图验收记录（ego 浏览器实测，v7）

- 视口 1558：overview（1558×1702，docW 1558）/ desktop（1558×1030）/ settings（1558×1000）/ mobile（1558×1000）四页均无横向溢出（`scrollWidth == clientWidth`）。
- 收起态几何（角标外接矩形 − 头像矩形，px；r 为右缘相对头像右缘，正 = 越出头像右缘）：
  - 总览「枚数示例」av16：1 枚 `10×10`（l6 t6 r−6）、2 枚 `13×10`（l6 t6 r+3）、3 枚 `16×10`（l6 t6 r+6）；av20：1 枚 l10 t10 r−6、2 枚 l10 t10 r+3、3 枚 l10 t10 r+6；b 均 0。**左缘始终 l6（av16）/ l10（av20）不动，只往右长**。
  - 总览「枚数更多」：4 枚 / 5 枚总宽均 `16px`（l6 @av16、l10 @av20，r+6），步进 2px / 1.5px，贴住边界不再外扩。
  - 侧栏 16px 头像 7 行层数 `1/1/2/2/3/2/1`：1 枚 `10×10`（l6 r−6）、2 枚 `13×10`（l6 r+3）、三枚 `三枚同时 · 演示` `16×10`（l6 r+6，右缘 x105，离名字 x107 还留 2px）；7 行名称起点均为 x=107（头像 x83..99，名字不被压）。
  - 条目 20px 头像（x578..598）：1 枚 l10 r−6、2 枚 l10 r+3、3 枚 l10 r+6（右缘 x604，离正文列 left=608 还留 4px）；正文列 left=608 不变。
- 展开态与交互（CDP 真实鼠标 / 键盘事件）：
  - 总览三枚（av16）：悬浮 → 三枚 x 均 309、y = `862 / 874 / 886`（身份 862 留在角上，后层步进 12px 向下）；5 枚示意 → x 均 268、y = `974 / 986 / 998 / 1010 / 1022`。
  - 侧栏三枚（`三枚同时 · 演示`，av16 @x83 y552，高 16）：悬浮 → 三枚 x 均 89，y = `558 / 570 / 582`；白卡片 `24×50`（`left -4 / top -6 / bottom -28`，区域 x79..103、y546..596），`background #fff`、`border-radius 8px`，**卡片垫在头像（83..99）与角标之下**（头像红色图标可见）；指针移到最下一枚（y587）hover 仍 `true`（悬浮桥生效）；键盘 `focus()` → `:focus-visible true` 且卡片 `opacity 1`；`click()` → `.is-open` 为 true 且卡片仍显示，`Esc` → `.is-open` false；桌面板切「关」后卡片不显示（`cards 0`）。
  - 条目三枚（av20，推荐流「三枚同时」）：悬浮 → 三枚 x 均 588（= 头像右缘 598 − 10）、y 步进 12px（如 `683 / 695 / 707`，含未读墨点另计），列宽 10px 落在 588–598，**离正文 608 有 10px 不压字**；条目栏不画白卡片。
  - 解剖图（64px 头像、30px 角标放大 3x，av @x187..251 / @x488..552，y329..393）：收起 x = `221 / 230 / 239`、y363（步进 9px；身份 221 钉在 right−30 原位，最右右缘 269 = 头像右缘 251 + 18，即 6px × 3x）；展开（`is-fan`）x 均 522、y = `363 / 399 / 435`（步进 36px）；白卡片 `left -6 / right -6 / top -6 / bottom -84`、`opacity 1`（区域 x482..558、y323..477 完整包住 64px 头像 + 下方三枚），头像可见不被遮挡。
- desktop 三态（demo 顶栏按钮）：默认「开 · 订阅栏和条目」→ 侧栏 7 摞 / 条目 5 摞 / 药丸 0 / 文件夹 chip 2；「开 · 仅订阅栏」→ 侧栏 7 摞 / 条目 0 摞 / 条目药丸 5；「关」→ `data-on=0`、摞 0、侧栏药丸 9、条目药丸 5、chip 0。
- settings：默认开 + 仅订阅栏 → 预览侧栏摞 `16×10`（fbs x=531/534/537，步进 3）、条目摞 `display:none`、可见药丸 1、关闭提示 none；悬浮预览侧栏头像 → x 均 531、y = `780 / 792 / 804`，白卡片 `24×50`、`opacity 1`；切「订阅栏和条目」→ 侧栏摞 + 条目摞各 1、药丸 0；关 → `data-on=0`、两摞 none、药丸 2、范围行隐藏（行高 0）、关闭提示 flex。
- mobile：默认开 + 订阅栏和条目 → 列表 6 摞层数 `1/2/3/2/2/3`，宽度 `10/13/16/13/13/16`，av16 左缘 l6、av20 左缘 l10，r = −6/+3/+6，b 均 0。
- 截图 `shots/`：`01-overview`（1558×1702）、`02-desktop-all`、`03-desktop-sidebar-collapsed-zoom`（4x）、`04-desktop-sidebar-hover-zoom`（4x）、`05-desktop-entries-zoom`（4x）、`06-desktop-entry-hover-zoom`（4x）、`07-desktop-sidebar-only`、`08-desktop-off`、`09-settings`、`10-settings-all`、`11-settings-off`、`12-mobile`、`13-settings-hover`（3x，预览悬浮展开 + 白卡片）、`14-overview-many-zoom`（3x，4/5 枚贴边界）、`15-overview-expanded-zoom`（2x，解剖图 ② 展开 + 白卡片包住头像）。