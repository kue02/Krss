# 订阅图标角标 · 设计说明（草图 v3）

- 日期：2026-12-29
- 状态：**v3 草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 沿革：v1「四角分工」被 k 否决 → v2「左下叠成一摞」k 仍不满意（位置说错了，应在右下）→ **v3 按 k 指定的 HeroUI AvatarGroup 叠圈效果重做：右下角迷你头像组，比 AvatarGroup 更紧凑，悬浮 / 点击依次向右散开**。
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开；桌面 / 移动画板里头像可真实悬浮、点击、键盘操作）
- 截图：`shots/`（01–12，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景描边）。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就叠不下。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：右下迷你头像组（AvatarGroup 紧凑版），悬浮 / 点击向右散开

### 2.1 参考与取舍

| 参考 | 做法 | 本设计取什么 |
| --- | --- | --- |
| HeroUI v3 AvatarGroup（`avatar-group.css`） | 横向相叠：`--avatar-group-overlap: 0.5rem`（40px 头像压 8px，露出约 80%）；`--avatar-group-seam: 2px`；`overlap="ring"` 用 `box-shadow: 0 0 0 2px var(--background)` 描边，`clip` 用 mask 切月牙；`max` 溢出收成 `+N` Count | 圆片横向相叠 + 背景色接缝描边、后一枚压在前一枚上（DOM 后者在上）；**缩到 10px 角标后按比例收紧**：步进 7px（压 3px）、接缝 1.5px，露出约 55%（比 AvatarGroup 更紧凑） |
| HASH Design / Koala UI AvatarGroup | 悬浮被盖住的那枚抬到最前；溢出用 `+N` | 不做 `+N`（最多 3 枚，三枚都该能认出）；散开看全部，比单枚抬前更直白 |
| xtyle AvatarGroup | `spacing="snug"` 收紧重叠 | 对应本设计的紧凑度档位（步进 6 / 7 / 8px 三档可挑） |

### 2.2 收起态（默认）：右下角一排相叠的圆片

- **位置**：右下角，`right:-2px; bottom:-2px`（与今天单枚角标的位置完全一致）。
- **形态**：每枚 10px **圆片**（图标徽标也裁成圆形头像），1.5px 背景色接缝描边（`box-shadow: 0 0 0 1.5px var(--ring)`），内图标 6.5px / Logo padding 1.5px。
- **叠法**：flex 横排，相邻两枚 `margin-left: calc(var(--step) - 10px)`，默认 `--step: 7px` → 压 3px，每枚向左上一枚叠、前一枚只露约 55%（5.5px）月牙；后一枚 z-index 更高，压在上一枚上面。
- **层序（从左到右 = 后 → 前）**：**视图角标 → 图标徽标 → 同步源**。
  - 最右端整枚露出、始终是订阅身份：有同步源 = 同步源（圆片 + Logo）；否则 = 图标徽标（圆形头像图）。
  - 只有视图角标时它独自站最右；单枚角标不叠，直接停在右下（同今天）。
  - 同步源与图标徽标双存时图标徽标留在中间一枚，**不再被顶掉**。
- 三枚总宽 24px（两枚 17px、一枚 10px），在 16px 头像上左端只比头像左缘多出 6px，仍在侧栏行内。

### 2.3 散开态：悬浮 / 点击 / 键盘聚焦

- **鼠标悬浮头像**（整块头像与角标组都是热区）：每枚依次向右平移 5px（`translateX(calc(var(--i) * 5px))`）→ 步进从 7px 变 12px（2px 缝），右端伸到头像右侧约 12px（侧栏行里只压到名称开头几像素；条目里刚过名称起始）；最左那枚不动，整组看起来像纸牌向右展开。
- **点击**头像或角标（触屏即点按）：钉住散开状态，不随鼠标移开收回；再点一次、点空白处或按 `Esc` 收回。
- **键盘**：头像 `tabindex=0`，聚焦（`:focus-visible`）即散开，`Enter` / `Space` 切换钉住，`Esc` 收回（焦点仍在时保持散开）。
- **动效**：只动 `transform`（无重排），`0.18s cubic-bezier(.2,.75,.3,1)`；最右那枚（移动最多）先动，向左依次延迟 30ms（`calc((var(--maxi) - var(--i)) * 30ms)`）；收回即时复位；`prefers-reduced-motion: reduce` 关闭过渡。
- 散开时头像容器 `z-index: 30` 浮在行文字之上。
- 每枚角标保留原悬浮提示：`视图：社交媒体` / `同步源：Miniflux` / `图标徽标`。

### 2.4 规则与边界

1. **左上未读不动**：未读（8px 墨点 / 数字）默认仍在左上。
2. **未读被自定义到右下时**：未读优先，角标组让到左下（同款叠法，散开方向镜像向左）。
3. **视图只留图标**：推荐视图在桌面与移动统一用右下角标组；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留一个 16px 图标 chip。
4. **关掉开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
5. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；视图角标、叠圈与散开都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
6. **热区**：整块头像 + 角标外扩（草图 `.av.has-stack::after`，右侧多留 7px 给散开后伸出的部分）；实现里如果头像原本有跳转行为，由角标区优先接管展开/钉住，其余区域保留原行为。

## 3. 叠圈表

| 叠圈位置（左 → 右） | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 最右 · 整枚 | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo（优先）；否则 10px 圆形头像图（图标徽标） | 订阅带同步源或图标徽标 + 角标开启 |
| 左一枚 | **视图角标**（新） | 宿主 | 10px 圆片 + 6.5px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 中间（有同步源时） | 图标徽标 | 插件（既有字段） | 10px 圆形头像图 | 同步源与图标徽标同时存在（今天会被同步源顶掉） |
| 左上（不动） | 未读（既有） | 宿主 | 8px 墨点 / 数字 | 条目内未读时；本次不改 |

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。

## 4. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标全开；推荐视图文字药丸收成右下角标组；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套角标组；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观基本不变（仅同步源 + 图标徽标双存时多中间一枚）。
- 关闭开关时「显示范围」行隐藏（渐进披露），设置卡片底部预览回到「现状文字药丸」并提示「已关闭角标」。

## 5. 设置项

**落位**：设置 → 外观 → 阅读 → 「卡片与列表」组，`未读标记` 正下方、`引文样式` 上方（`AppearanceSettings.tsx` 第 1067–1097 行之间）。

**文案（中文 / 英文）**：

| 项 | 中文 | 英文 |
| --- | --- | --- |
| 行名 | 订阅图标角标 | Feed icon badges |
| 说明 | 在订阅图标右下角叠放同步源、图标徽标与推荐视图的视图标记；悬浮或点击可散开查看。关闭后回到名称旁的文字标签。 | Stack sync source, icon badge and recommended-view type markers on the bottom-right of feed icons; hover or click to fan them out. When off, labels return beside the feed name. |
| 范围行名 | 显示范围 | Where to show |
| 范围说明 | 选「订阅栏和条目」时，条目列表与推荐流里的订阅头像也挂同一套角标，推荐流顶行文字标签一并向右下角角标收起。 | "Sidebar and entries" also badges feed avatars in entry lists and the recommended stream, folding its top-row text pill into the bottom-right badge stack. |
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
   - props 建议 `{ src, alt, size, syncSource?, badgeIconPath?, contentType?, placement: "sidebar" | "entry", unreadPosition? }`，内部按开关/范围/未读位置决定角标；`FeedIconWithSyncSourceBadge` 改成薄包装或直接替换全部调用点。
   - DOM / CSS：`.feed-badge-stack` 为头像内绝对定位于右下角（`right:-2px; bottom:-2px`）的 flex 行；层序 `stackLayers()` 输出 [视图, 图标, 同步]；每层 `--i`，`margin-left: calc(var(--step, 7px) - 10px)`、`z-index: calc(1 + var(--i))`、`box-shadow: 0 0 0 1.5px var(--ring)`；交互用 CSS `:hover` / `:focus-visible` + React `open`（点击钉住）切 `transform: translateX(calc(var(--i) * 5px))`，不要 JS 逐帧；容器 `width: max-content`。
   - 关闭/范围用 `useUISettingKey("feedIconBadges")`、`useUISettingKey("feedIconBadgeScope")`；`--step` 做成常量（默认 7px，待 k 从 6 / 7 / 8 里定）。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`components/sidebar/FeedItem.tsx`（行内 padding-left 16px，叠圈 24px 可容）、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`entry-list/ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处
   - 其它：`settings/tabs/FeedsSettings.tsx`、`FolderOverridesDialog.tsx` 等复用了角标的位置
3. **未读定位冲突**：`UnreadBadgeCustomizer` 可把未读改到四角；若 `unreadBadge.position` 指向右下，角标组切到左下（`right:auto; left:-2px`，散开方向镜像向左）。
4. **可访问性**：头像容器做成 `<button type="button">` 或 `role="button"` + `tabIndex=0`；`aria-label` 汇总（如「角标：视图 社交媒体、同步源 Miniflux、图标徽标」）；`aria-expanded` 跟随钉住态；`Enter/Space` 切换、`Esc` 收回、点击外部收回。
5. **测试**：补 `FeedIconBadges.test.tsx`（单枚 / 两枚 / 三枚层序；关闭态；范围两档；悬浮 / 点击钉住 / Esc；未读占右下让位；`title` 文案）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
6. **走查两处**：`useUISettings` 导入导出与 localStorage 迁移；侧栏行 `overflow` / 滚动容器在散开时不被裁切或出横向滚动条。

## 7. 待 k 拍板

1. **紧凑度**：当前步进 7px（压 3px + 1.5px 接缝，露出约 55%）；总览「紧凑度对比」画了 6px（露 45%）/ 7px（当前）/ 8px（露 65%）三档真实尺寸，可挑一档；散开步进 12px（2px 缝）。
2. **散开方向 / 方式**：以右下角为锚点向右散开（左端不动，右端伸过头像右侧约 12px）；也可改成向左、或只做 AvatarGroup 式「悬浮哪枚抬哪枚到最前」不散开。
3. **统一圆形**：三枚统一成 10px 圆片（图标徽标也裁成圆形）—— 想保留图标徽标 2px 圆角方就说。
4. **视图只留图标 / 双存都保留 / 设置预览块**：同 v2——文字药丸收掉、图标徽标不顶掉、设置卡片底部小「效果预览」留；默认值：开关「开」+ 范围「仅订阅栏」（画板默认切到「订阅栏和条目」便于看条目效果）。

## 8. 草图验收记录（ego 浏览器实测，v3）

- 视口 1558：overview（1558×1400，docW 1558）/ desktop（1558×1060，docW 1558）/ settings（1558×1000，docW 1558）/ mobile（1558×1000，docW 1558）四页均无横向溢出。
- 层数与几何：
  - 侧栏 7 行叠圈层数 `1/1/2/2/3/2/1`；推荐流 5 条 `1/2/2/3/2`；移动列表 4 条 `1/2/3/2`。
  - 叠圈宽度：一枚 10 / 两枚 17 / 三枚 24（步进 7px）；紧凑度对比三档 22 / 24 / 26（步进 6 / 7 / 8px）。
  - 位置：三枚侧栏叠圈 `x = 77/84/91`、`y = 575`，头像右下角 `x+2 / y+2` 为锚点（`right:-2; bottom:-2`）；三枚右端在 16px 头像右侧外 2px。
- 悬浮 / 点击 / 收起（CDP `Input.dispatchMouseEvent` 实测，侧栏三枚）：
  - 收起态：transforms 全 `none`，`x = [77, 84, 91]`，`z-index: auto`，容器宽 24
  - 悬浮：`:hover=true`，transforms `translateX(0/5/10)`，`x = [77, 89, 101]`，`z-index: 30`
  - 点击钉住后移开鼠标：`is-open=true`、`:hover=false`，仍 `x = [77, 89, 101]`
  - 点空白处：`is-open` 移除，回 `[77, 84, 91]`
  - 键盘：`focus()` + `Enter` → `is-open=true`（`x=[77,89,101]`）；`Esc` → `is-open=false`
- desktop 三态（demo bar）：开·订阅栏和条目 → 侧栏叠圈 7、条目叠圈 5、药丸 0、文件夹 chip 2；开·仅订阅栏 → 条目叠圈 0、条目药丸 5；关 → 叠圈 0、侧栏药丸 9（7 订阅 + 2 文件夹）、条目药丸 5、chip 0。
- settings：默认开 + 仅订阅栏 → 预览侧栏叠圈 1 / 条目药丸 1；切「订阅栏和条目」→ 预览叠圈 2 / 药丸 0，悬浮条目预览头像 `x` 从 `[899, 906]` 散开到 `[899, 911]`；关 → 叠圈 0 / 药丸 2、范围行高度 0、关闭提示出现。
- mobile：默认开 + 订阅栏和条目 → 列表叠圈 4（层 `1/2/3/2`）、药丸 0、预览叠圈 2；切仅订阅栏 → 列表叠圈 0、药丸 4、预览 1 叠圈 1 药丸；关 → 范围行高度 0。
- 截图 `shots/`：`01-overview`（1558×1400）、`02-desktop-all`、`03-desktop-sidebar-collapsed-zoom`（3x）、`04-desktop-sidebar-hover-zoom`（4x）、`05-desktop-entries-zoom`（2x）、`06-desktop-entry-hover-zoom`（4x）、`07-desktop-sidebar-only`、`08-desktop-off`、`09-settings`、`10-settings-all`、`11-settings-off`、`12-mobile`。