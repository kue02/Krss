# 订阅图标角标 · 设计说明（草图定稿）

- 日期：2026-12-29
- 状态：**草图待 k 确认**（未写业务代码；worktree `feat/feed-badge-20261229`，主树未动）
- 草图：同目录 [`index.html`](./index.html)（`?view=overview|desktop|settings|mobile`，可直接浏览器打开）
- 截图：`shots/`（01–09，ego 浏览器 1558 宽实测截取）

## 1. 要解决的问题

现状（`frontend/src/components/feed/FeedIconWithSyncSourceBadge.tsx`）：

- 同步源徽标（Miniflux）与插件图标徽标（GitHub）**都叠在订阅图标右下角**（10px，`size-2.5`，1px 背景色描边）。
- 两者同时存在时 `showAvatarBadge = Boolean(badgeIconPath) && !badgeError && !syncSource` —— **同步源直接顶掉图标徽标**。
- 推荐视图里「视图类型」目前是名称旁的文字药丸（`ContentTypeBadge`，订阅栏行 + 文件夹行 + 推荐流顶行），再往头像右下角塞就无法共存。

k 的两项设置要求：① 开关整个功能；② 选择「仅订阅栏」还是「订阅栏和条目」。

## 2. 设计结论：按角色分角，一角一枚

头像四个角按角色分给四类标记，**任一角度只放一枚**，不缩小角标、不排队叠罗汉。

| 角 | 角标 | 谁提供 | 形态 | 出现条件 |
| --- | --- | --- | --- | --- |
| 左上 | 未读（既有，本次不动） | 宿主 | 8px 墨点 / 数字 | 条目内未读时 |
| 左下 | **视图角标**（新） | 宿主 | 10px 圆片 + 7px 内容类型线图标 | 推荐视图 + 角标开启；订阅栏总是显示，条目看「显示范围」 |
| 右下 | **身份角标** | 插件（既有字段） | 同步源：10px 圆片 + Logo 优先；否则图标徽标：10px · 2px 圆角方图 | 订阅带 `syncSource` 或 `iconBadgePath` + 角标开启 |
| 右上 | **图标徽标让位** | 插件（既有字段） | 同图标徽标 | 同步源与图标徽标同时存在（现状会被同步源顶掉） |

图形语汇沿用今天，不新增视觉语言：

- **圆片 = 标记**（视图 / 同步源）：10px，`1px` 背景色描边（`--ring` 取所在底色），内部图标 7px。
- **2px 圆角方 = 图片**（图标徽标）：10px，`2px` 圆角，图片按 `object-fit: cover`。
- **单枚不变**：只有同步源或图标徽标时仍留在右下（与今天完全一致）；只有视图角标时在左下，不抢右下。
- **尺寸不变**：16px 侧栏头像、20px 推荐流头像共用同一套 10px 角标。头像圆角照旧走 `--ui-icon-radius`。

内容类型图标（取自 `frontend/src/components/ui/icons.tsx` / `content-type-badge.tsx` 既有映射）：
文章 `FileTextIcon`、图片 `ImageIcon`、通知 `BellIcon`、社交媒体 `SocialIcon`、视频 `VideoIcon`、播客 `HeadphonesIcon`。
`title` / `aria-label` 给悬浮提示：`视图：<label>`、`同步源：<插件名>`、`图标徽标`。

### 规则与边界

1. **一角一枚**：三枚同时出现（视图 + 同步源 + 图标徽标）也各占左下 / 右下 / 右上。
2. **视图只留图标**：推荐视图在桌面与移动统一用左下角标；名称旁文字药丸（侧栏订阅行、推荐流顶行、文件夹行）收掉。文件夹行没有头像，行尾只留 16px 圆形 icon-only chip。
3. **关闭开关 = 完整回到现状**：所有角标隐藏，推荐视图恢复名称旁文字药丸。
4. **不改插件 / SDK**：插件继续只提供 `syncSource` 与 `iconBadgePath` 两个既有字段；分角与视图角标都在宿主完成。新宿主组件 `FeedIconBadges` 取代 `FeedIconWithSyncSourceBadge`。
5. **未读标记优先级**：未读默认左上，不和角标冲突。`unreadBadge.position` 支持自定义四角（`UnreadBadgeCustomizer`）——若用户把未读改到左下 / 右下 / 右上，**未读优先**，该角角标让位：身份角标可从右下让到右上，视图 / 图标徽标若无可占角则不显示（实现时落实，草图未展开）。
6. **与阅读模式 / 订阅外观无关**：侧栏选「名称 + @源站」与否都不影响角标；条目内角标只挂头像，不改其它排版。

## 3. 开关 × 显示范围 状态矩阵

| 开关 · 范围 | 订阅栏 | 条目（条目列表 / 推荐流） |
| --- | --- | --- |
| **开 · 仅订阅栏**（默认） | 角标全开；推荐视图文字药丸收成左下角标；文件夹行文字药丸改为图标 chip | 维持现状：无角标、推荐流文字药丸保留 |
| 开 · 订阅栏和条目 | 同上 | 头像挂同一套角标；推荐流顶行文字药丸收掉 |
| 关 | 无角标；推荐视图恢复文字药丸（现状） | 维持现状：无角标、文字药丸保留 |

- 升级用户默认「开 + 仅订阅栏」→ 订阅栏外观零变化（仅同步源 + 图标徽标双存时多一枚右上角标）。
- 关闭开关时「显示范围」行隐藏（渐进披露），设置卡片底部预览回到「现状文字药丸」并提示「已关闭角标」。

## 4. 设置项

**落位**：设置 → 外观 → 阅读 → 「卡片与列表」组，`未读标记` 正下方、`引文样式` 上方（`AppearanceSettings.tsx` 第 1067–1097 行之间）。

**文案（中文 / 英文）**：

| 项 | 中文 | 英文 |
| --- | --- | --- |
| 行名 | 订阅图标角标 | Feed icon badges |
| 说明 | 在订阅图标的边角显示同步源、图标徽标与推荐视图的视图标记；关闭后回到名称旁的文字标签。 | Show sync source, icon badge and recommended-view type markers on the corners of feed icons. When off, labels return beside the feed name. |
| 范围行名 | 显示范围 | Where to show |
| 范围说明 | 选「订阅栏和条目」时，条目列表与推荐流里的订阅头像也挂角标，推荐流顶行文字标签一并收进左下角标。 | "Sidebar and entries" also badges feed avatars in entry lists and the recommended stream, moving its top-row text pill into the bottom-left badge. |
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

## 5. 实现提示（确认后进子树时照此拆）

1. **新组件** `frontend/src/components/feed/FeedIconBadges.tsx`：props 建议 `{ src, alt, size, syncSource?, badgeIconPath?, contentType?, scope: "sidebar" | "entry" }`（或由调用处决定 `showViewBadge`）；返回头像 + 分角后的角标层。`FeedIconWithSyncSourceBadge` 改成薄包装或直接替换全部调用点。
2. **调用点核对**（改前逐个确认）：
   - 侧栏：`FeedItem.tsx`、`FeedCategory.tsx`（文件夹行无头像 → icon-only chip）、`Sidebar.tsx`（下发 `showTypeBadge` / 新设置）
   - 条目：`RecommendSourceRow.tsx`（推荐流顶行 avatar + 文字药丸）、`RecommendAvatarCard.tsx`、`ArticleRowsList.tsx`、`ArticlePlainList.tsx` 等 `FeedAvatar` 使用处
   - 其它：`SmartViewFolder` 等复用了订阅角标的位置
3. **视图角标数据**：复用 `animatedContentType === "recommended"` 判断与 `content_type.*` i18n 标签；条目列表内取该条目的所属 feed 的类型（与推荐流顶行一致）。
4. **测试**：补 `FeedIconBadges.test.tsx`（三枚同存分角、双存让位、关闭态、范围两档、未读占角让位）；`AppearanceSettings.test.tsx` 补开关与范围行显隐；中英 locale 同步。
5. **走查两处**：`useUISettings` 导入导出与 localStorage 迁移；侧栏行宽固定（名称 truncate）在 16px 头像 + 角标下不挤压计数。

## 6. 待 k 拍板

1. **视图标记一律只留图标**（侧栏行、推荐流顶行、文件夹行都收掉文字）——草图按「收」画；想保留文字药丸就只加角标、不删药丸。
2. **同步源 + 图标徽标双存时给图标徽标留右上让位**（草图按「都显示」画）；若沿用今天「同步源顶掉图标徽标」，去掉右上角即可。
3. **设置卡片底部的小「效果预览」块**（草图里有；不要可以删）。
4. **默认值**：开关「开」、范围「仅订阅栏」，升级用户零变化。画板默认切到「订阅栏和条目」以便看条目效果。

## 7. 草图验收记录（ego 浏览器实测）

- 视口 1558 宽：overview / desktop(1440) / settings / mobile(390 双手机) 四页均无横向溢出（`scrollWidth === innerWidth`）。
- desktop 演示状态三态切换程序核对（`getClientRects` 计数）：
  - 开·订阅栏和条目：侧栏角标 12、条目角标 10、条目文字药丸 0、文件夹 chip 2
  - 开·仅订阅栏：侧栏角标 12、条目角标 0、条目药丸 5
  - 关：角标 0、侧栏药丸 9（7 订阅 + 2 文件夹）、条目药丸 5、文件夹 chip 0
- settings 开关 / 范围交互：关 → 范围行隐藏、预览 0 角标 2 药丸、关闭提示出现；开+订阅栏和条目 → 预览条目挂角标、药丸隐藏；再开 → 范围行恢复。
- mobile 开关 / 范围联动单屏列表：all → 8 角标 0 药丸；sidebar → 0 角标 4 药丸；off → 范围行高度 0、4 药丸。
- 截图见 `shots/`（`01-overview` 至 `09-mobile`）。