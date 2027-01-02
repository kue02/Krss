# 质量判定低侵入纠错机制（2027-01-02）

本轮在既有「AI 质量打分 v2」之上加入**单条、可逆、低侵入**的人工纠错闭环。原则是：

- 纠错只作用于**当前这一条**条目的有效质量结果，不新增设置项、不改全局 rubric、不自动重训；
- **AI 原判始终保留**（`entry_ai_quality.ai_snapshot` + 每次动作流水），可随时恢复 AI 原判；
- 有效结果立即作用于徽章、质量筛选规则、推荐排序与自动化读取（同一张 `entry_ai_quality` 表 / 现有 API）；
- 每次动作都记录「AI 原判 + 用户纠正 + 原因/动作 + 版本 + 时间」，可用 `qualityeval --feedback-out` 导出做离线评测与后续校准。

## 一、成熟项目调研（可直接借鉴 / 不适合）

| 产品 / 机制 | 关键做法 | 借鉴到 Krss | 不照搬 |
| --- | --- | --- | --- |
| [Feedly Leo「Less Like This」](http://akase.xsrv.jp/trend/category/leo/)（[Leo and Topics](https://karaokemaniac.com/leo-and-topics-feedly-blog/)） | 条目内下拉箭头 → 紧凑浮层选原因（主题不符/重复/不感兴趣/静音域名/其他）；反馈进入排序 | 一级一键主操作 + 二级紧凑原因浮层；正负反馈分离 | 反馈直接在线调模型/排序；条目内没有撤销入口 |
| [NewsBlur「Train this story」](https://www.newsblur.com/faq) | 条目底部一键训练，按作者/标题关键词/标签/站点/全文/URL 分别点赞/点踩/隐藏，个人分类器可见可清 | 按特征维度可纠正、可恢复；操作后即时生效 | 正则/全局训练等重规则体系，与 Krss 固定 5 类、零配置定位冲突 |
| [Gmail「Report spam / Not spam」](https://support.google.com/mail/answer/136681)（[Not spam](https://support.google.com/mail/answer/6581)） | 工具栏二值纠错、误标可反向恢复、不删原文 | 徽章工具栏附近一键纠错；判错可逆、不破坏条目 | 自动扩散到同发送者/后续条目 |
| [YouTube「Not interested」](https://support.google.com/youtube/answer/1137355)（[Shorts 更新](https://blog.youtube/news-and-events/youtube-shorts-experience-updates-features/)） | 三点菜单 → Not interested（原因可选填）/ 不推荐频道 | 原因可选填；单条 vs 来源级作用域区分（本轮只做单条） | 撤销要去 My Activity 深路径、批量不可逆 |
| [Karakeep 标签组织](https://docs.karakeep.com/configuration/environment-variables/)（[GitHub Releases](https://github.com/karakeep-app/karakeep/releases)） | AI 标签与人工标签分层保存，API 区分来源；人工覆盖不破坏机器生成记录，可重新生成 | AI 原判与人工纠正分层留存（`ai_snapshot` + 有效列）；恢复 AI 原判 | 自由标签命名空间；Krss 保持固定 5 类内容形态 |
| [Readwise Reader / Ghostreader](https://docs.readwise.io/reader/guides/ghostreader/overview)（[FAQ](https://docs.readwise.io/reader/docs/faqs/miscellaneous)） | 聊天式 AI 助手；官方文档未记载逐回答点赞/点踩；反馈走独立通道 | AI 输出与用户批注分离；反馈不阻塞阅读主链路 | 它不做条目级判定，不能直接作为纠错按钮参照（说明需自建） |
| [Instapaper Organize](https://www.instapaper.com/docs/organize/overview) / [Pocket 标签](https://help.getpocket.com/article/940-tagging-in-pocket-for-iphone) | 列表/阅读页一键收藏、归档、标签、侧滑快捷操作 | 一键低侵入范式；就近操作 | 没有「判定对错」语义，不能充当纠错信号 |
| [Spotify 推荐控制](https://www.spotify.com/us/safetyandprivacy/understanding-recommendations) | Hide song / 不推荐艺人 / Not interested，单条-艺人-画像分层，可逆 | 作用域分层、可逆；默认只影响单条 | 持续在线改画像权重；Krss 纠错不静默改全局偏好 |
| [GitHub Issue Labels](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/managing-labels)（[REST API](https://docs.github.com/en/rest/issues/labels?apiVersion=2022-11-28)） | 侧栏枚举标签点选/再点取消，即时持久化 | 固定 5 类点选即改；AI 徽章与用户纠正态并列展示 | 无 AI 解释与离线反馈闭环 |

提炼出的落地原则：

1. 入口贴近条目：质量徽章旁一个小图标按钮，不进设置页；
2. 一级一键判错（偏高/偏低/不是推广/不是标题党），二级紧凑浮层做原因/备注/改分类；
3. AI 原判与人工纠正分层保存，可撤销、可恢复 AI；
4. 默认只影响当前单条，不扩散到同来源/同分类后续条目；
5. 动作后短时限 toast 提供「撤销」，避免深路径反悔；
6. 流水只供离线评测/回溯，不自动回流在线重训或改写 rubric；
7. 当前纠错态透明可见（徽章标注已纠正、悬浮/展开显示 AI 原判），可回到中性默认；
8. 保持固定 5 类与独立布尔标记，不引入自由标签/重规则体系。

## 二、用户怎么操作

在带质量徽章的条目上，徽章末尾有一个小铅笔按钮（`data-testid="quality-feedback-trigger"`，仅已打分条目显示）：

1. 点开紧凑浮层，顶部显示当前有效分/分类；已纠错时显示 AI 原判摘要；
2. 一键操作：`分偏高`（-10）、`分偏低`（+10，封顶 0..100）；若当前 `isAd` 为真显示 `不是推广`；若当前 `isClickbait` 为真显示 `不是标题党`；
3. `分类不对`：直接点选固定 5 类之一（新闻资讯 / 观点评论 / 干货 / 评测 / 教程），当前分类禁用；
4. 动作后浮层内展开紧凑补充区：原因 chip（信息量低/标题党/软广/分类不符/其他）+ 单行备注（可留空），点按或回车提交为 `annotate`（只补充说明，不改有效分/分类）；
5. 动作后左上/底部 toast 显示变化（如「已标为分偏高：81 → 71 分」），5 秒左右可点「撤销」；已纠正时浮层底部有 `恢复 AI 原判`；
6. 连续点击可连续调整分数（每次 ±10），徽章实时更新；过期动作/重复撤销返回 409，不覆盖更新的操作。

## 三、后端数据与接口

### 数据表 / 字段

- `entry_ai_quality` 新增列（Migration 102，`SchemaVersion` 101 → 102）：
  - `ai_snapshot TEXT NOT NULL DEFAULT ''`：AI 原判完整 JSON 快照（分数/分类/概率/模型/详情/版本/打分时间）；
  - `corrected INTEGER NOT NULL DEFAULT 0`：当前是否存在人工纠错；
  - `correction TEXT NOT NULL DEFAULT ''`：当前纠错摘要 JSON（`corrected, actions[], reason, note, updatedAt`）；
  - `corrected_at TEXT NOT NULL DEFAULT ''`。
- 新表 `entry_ai_quality_feedback`（每次动作一条，条目删除级联）：
  `id, entry_id, action, reason, note, ai_snapshot, before_state, after_state, rubric_version, score_version, state_change, created_at`，索引 `(entry_id, id DESC)` 与 `(created_at)`。
- 有效列（quality/category/is_ad/ad_prob/is_clickbait/clickbait_prob/confidence/model/provider/details）被纠错覆盖后就是「当前有效结果」；AI 原判保留在 `ai_snapshot` 与流水里。新鲜 AI 打分 `Save` 会写新快照并清空旧纠错状态，旧流水保留供回溯。

### API

`POST /api/ai/quality/feedback`

```json
{"entryId":"2138185549079384064","action":"too_high","category":"教程","reason":"category_mismatch","note":"可选","feedbackId":12}
```

- `action` 枚举：`too_high` / `too_low` / `not_ad` / `not_clickbait` / `set_category` / `annotate` / `undo` / `restore_ai`；
- 响应：`{item, feedbackId, appliedAction}`，`item` 与 `/api/ai/quality/labels` 的条目同构，新增 `correction?: {corrected, actions?, reason?, note?, updatedAt?, original?}`；`original` 是 AI 原判摘要；
- 错误：非法动作/分类/参数 400；条目未打分 404；已过期/重复撤销等冲突 409；未注入纠错服务 503；
- `GET /api/ai/quality/labels`、`/history` 也带 `correction`（未纠错不返回）。

### 生效闭环

- **徽章 / 列表**：前端写回 `useQualityStore` 并失效条目、计数相关查询，徽章立即显示有效分/分类/标记与「已纠正」态；
- **筛选 / 自动化**：`QualityFeedbackService` 成功改变有效状态后调用 `FilterService.ReconcileQualityRules(entryID)`，按现有 `ai_quality_*` 规则顺序重算；若之前命中旧质量规则会先撤销旧规则动作（静音/折叠/自动已读等可恢复），再应用新命中规则并写匹配记录、触发既有 webhook/插件/通知分发；
- **推荐**：质量轴本来就从 `entry_ai_quality` 有效字段实时读取；状态变化成功后调用 `RecommendService.InvalidateOrderCache()` 清空会话排序快照，下次取推荐列表立即按有效结果重排；
- **自动化读取**：`/api/ai/quality/labels`、`/history`、筛选求值、推荐打分读到的都是有效字段，无需新配置；`annotate` 不改变有效状态，不触发重算/推荐失效；
- **撤销 / 恢复 AI**：`undo` 按最新一次状态变化记录的 `before_state` 一次性回退并记一条流水（重复撤销 noop 409，不来回切换）；`restore_ai` 按 `ai_snapshot` 完整恢复所有有效字段并清空纠错态；两者都走同一套下游重算。

### 版本与离线评测

- 每条流水记录 `rubric_version` / `score_version`（从 AI 原判 `details` 提取，纠错不修改 rubric 版本）；`ai_snapshot`、`before_state`、`after_state` 都是完整 JSON，含当时详情与纠错摘要；
- 导出命令（只读 DB，单独使用不需要 `--samples`）：

```bash
cd backend
PATH="$HOME/go/bin:$PATH" go run ./cmd/qualityeval \
  --db /path/to/krss.db \
  --feedback-out docs/dev/evidence/quality-feedback-20270102/feedback-live.jsonl
```

输出每行一个 JSON 对象：`id, entryId, action, reason, note, aiOriginal, beforeState, afterState, rubricVersion, scoreVersion, stateChange, createdAt`（旧 → 新）。可与 `samples-*.jsonl` / 人工标签模板合并做离线回归、分数偏差统计与后续校准；本轮**不做自动重训，也不因一次点击静默修改全局 rubric**。

## 四、验证记录（2027-01-02）

- 后端：`go test ./...` 全绿（service 83.9s）；新增纠错相关测试 `go test -race ./internal/service -run 'TestQualityFeedback|TestRecommendService_InvalidateOrderCache'` 全绿（8.6s）；`golangci-lint run` 0 issues；SDK `go test ./...` 全绿；说明：本机执行全包 `go test ./... -race` 时 service 包 1642 个测试在默认 10m 超时边界上被宿主机上另一会话同时运行的 make test 抢占 CPU，超时点在既有插件互操作用例（非本轮改动），本轮新增测试单独 `-race` 8.6s 通过；
- 前端：`bunx tsc -b` 通过；`bun run test` 432 文件 / 4576 用例全绿（其中质量徽章 33 条、toast-store 11 条）；
- 真实浏览器（内置浏览器打开本机预览，dev/dev）：在条目质量徽章旁点铅笔 →「分偏高」61→51、原因 chip「信息量低」+备注「只是演示片段」、改分类为「教程」→ toast 撤销回「评测」、重新打开浮层看到 AI 原判/原因备注并「恢复 AI 原判」61 → 撤销恢复回 51；另一条推广条目验证「不是推广」按钮与 toast 撤销后标记恢复；「不是标题党」按钮/徽章移除/提示同样在浏览器点验（该项用 preview DB 临时未提交标记验证，验证后已恢复原值并清理测试流水，不计入证据）。预览中保留一条已纠正示例用于验收；`feedback-live-20270102.jsonl` 为真实的 7 条动作流水（AI 原判 61 → 51 等）。
- 独立审查：`4df36b67..e1c9f852` 判定可合入（P0/P1/P2 = 0）；审查提出 4 条 P3 已修并补测：撤销「恢复 AI」后重复 undo 不再重复写流水、原因 code 后端白名单（仅 5 个合法 code，其他写 note）、质量规则回摆不重复写匹配历史/不重复触发 webhook/插件/通知、取消原因/空备注不再发空 annotate 请求。遗留 1 条 P3：本地单用户无并发乐观锁（SQLite 串行化 + 前端 busy 防重，留待多端场景再补版本校验）。

## 五、本轮明确没做

- 不自动根据纠错在线改写 rubric / 全局提示词，不自动重训模型；
- 不新增设置项、不做动态标签（分类固定 5 类）；
- 不扩散到同来源/同作者后续条目（无来源级/画像级反馈）；
- 不做在线画像或跨用户汇总学习；
- 不做多步撤销栈（撤销只回退最新一次状态变化；要回到更早请用「恢复 AI 原判」或再次纠错）；
- 不做并发写入乐观锁/多端协同冲突版本校验（本地单用户 + SQLite 串行写 + 前端防重）；
- 不改 main、不发版、不改版本号，等待预览验收与合并授权。
