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

# 追加：滚雪球（评分前参考本地纠错）+ 低频离线校准（2027-01-02）

本轮只扩展「质量打分」本身的学习/参考链路与离线数据能力；不动 main，不改推荐系统/插件系统算法或交互，不做模型重训，不提供任何一键静默改全局 rubric/提示词的入口。

## 六、核心能力 1：评分前参考本地纠错

### 数据与检索

- 新增 `entryAIQualityRepository.ListActiveCorrections(ctx, limit)`：只读 `entry_ai_quality.corrected = 1` 的生效纠错（已撤销 / 已恢复 AI 原判的记录 `corrected=0` 天然排除），联表带出 `feed_id / feed.title / entry.title / readable_content或content前2000字符`，并取该条目最新一条 `entry_ai_quality_feedback.id` 作为纠错 id；按 `corrected_at DESC` 最多取最近 200 条参与检索。
- 每条候选带出：AI 原判快照（`ai_snapshot` 的 quality/category/isAd/isClickbait/版本/时间）、当前人工纠正有效值、原因 code、备注、来源、原分类/纠正后分类、`rubricVersion` / `scoreVersion`（优先快照字段，缺失时从 `ai_snapshot.details` 的 `rubric`/`scoreVersion` 解析）、`corrected_at`。
- 本地检索（`backend/internal/service/quality_correction_guidance.go`），**无额外大模型/向量模型**：
  - 来源匹配：同一 `feed_id`（或订阅标题一致）；
  - 分类匹配：当前条目已有质量分类（重打分/已有质量记录时，由 `ScoreEntryToRepo` 通过 `GetBatch` 取当前有效分类；CLI 样本来自 `existingQuality.category`）与候选 AI 原/纠正后分类一致；
  - 关键词重叠：英文/数字词（长度≥3，过滤 http/www/com/src 等 URL/HTML 标记词）+ 中文连续文本二元组（去常见停用二元组）；提取前剥离 URL 与 HTML 标签/脚本残片。
  - 跨来源且非同类时要求总关键词重叠 ≥4 或标题二元组重叠 ≥1 才命中；零重叠不进入候选，避免把无关纠错全局注入。
- 排序与防跑偏：`同来源 +4 / 同分类 +2.5 / 关键词重叠 +最多2 / 标题重叠 +最多1.5`，同分按纠错时间新→旧、条目 id 降序；最多选 **4 条**（3–5 条范围内）。同一上下文（来源+原分类+原因）下出现方向/目标互相矛盾的纠错整组丢弃；同上下文+同改变模式只保留最新 1 条；每条样例标题截 36 字符、备注截 48 字符，整个引导块上限 1200 字符；空引导不注入任何文本。

### 压缩与注入

- 引导块（`QualityCorrectionGuidanceVersion = "krss-quality-correction-guide-v1"`）包含：版本号、用途与「不覆盖 rubric/正文证据/保守护栏，不要照抄样例结论或编造证据」声明、每条短样例（来源、标题、AI 原判分/分类/广告/标题党、人工纠正变化、原因中文标签+code、备注、日期）。
- 内置 **TypeSafe** 路径：把引导块写入 System One `state.local_corrections_guidance`（只放一次，不在每个问题重复长文），并在每个 question 的 instructions 末尾追加一句简短提示「若 state.local_corrections_guidance 存在，仅作同类内容的本地尺度/分类/标记参考，仍以当前正文证据与 rubric 为准」；无引导时 state/questions 零变化。
- 普通模型路径：把引导块追加到 `qualityModelSystemPrompt()` 之后一次（不重复拼接），再沿用原有输入/解析/证据落地/保守护栏逻辑。
- 插件质量 Provider 路径：协议仍是 `plugin.QualityRequest{Title, Content}`，**不改协议、不强行注入提示词**；即使传入了引导也照原方式调用插件，仅在 `details.correctionGuidance` 记录 `{applied:false, mode:"plugin", count:0, ids:[], version, reason:"plugin-provider-has-no-guidance-input"}`。单条纠错的有效结果仍由既有 `entry_ai_quality` 有效列 + `ReconcileQualityRules` + `InvalidateOrderCache` 生效，不受本改动影响。
- 失败放行：纠错检索 DB 报错只记 warn 日志并返回 nil，不阻塞打分主链路。

### 打分明细回溯字段

`entry_ai_quality.details.correctionGuidance`（同时加入 handler `qualityDetailKeys` 白名单，随 `/api/ai/quality/labels`、`/batch`、`/recent`、`/history` 下发）：

```json
{
  "version": "krss-quality-correction-guide-v1",
  "applied": true,
  "mode": "typesafe",            // typesafe | model | plugin
  "count": 2,                    // 实际用到的样例数
  "ids": [7, 12],                // 纠错流水 id（entry_ai_quality_feedback.id）
  "entryIds": [2139283823848853504, 2138955781695868928],
  "promptChars": 462,
  "reason": "no-similar-active-corrections", // 未应用时；plugin 为 plugin-provider-has-no-guidance-input
  "skippedDuplicates": 0,        // 有跳过的重复样例时出现
  "skippedConflicts": 0          // 有跳过的冲突样例时出现
}
```

- 修复了一个真实回溯问题：handler `parseQualityDetails` 原用 `json.Unmarshal` 到 `map[string]any`，19 位雪花 id 会被 float64 丢精度（`...504` 变 `...500`）；改为 `json.Decoder.UseNumber()`，原始数字文本原样下发，并补 handler 回归测试。

## 七、核心能力 2：低频离线校准

新增 `service.AnalyzeQualityCorrections`（纯函数）与 `qualityeval` 仅读模式：

```bash
cd backend
# 1) 离线校准汇总（可单独运行，不评分、不写 DB/设置/rubric）
PATH="$HOME/go/bin:$PATH" go run ./cmd/qualityeval \
  --db /path/to/krss.db \
  --calibration-out docs/dev/evidence/quality-feedback-20270102/calibration-preview.json \
  --calibration-min-count 2 \
  --calibration-regression-samples docs/dev/evidence/quality-eval-20270102/samples-240.jsonl

# 2) 纠错集评测（可单独运行；对生效纠错条目重新打分，对比 AI 原判/当前打分与人工纠正目标）
PATH="$HOME/go/bin:$PATH" go run ./cmd/qualityeval \
  --db /path/to/krss.db --correction-eval-out correction-eval.json --guidance off

# 3) 固定回归样本评测 + 基线对比（验证候选/本地引导是否造成漂移）
PATH="$HOME/go/bin:$PATH" go run ./cmd/qualityeval \
  --db /path/to/krss.db --samples docs/dev/evidence/quality-eval-20270102/samples-240.jsonl \
  --guidance on --out results-guided.jsonl --summary summary-guided.json \
  --compare-baseline docs/dev/evidence/quality-eval-20270102/results-v2-live-20270102.jsonl
```

- 校准报告内容：生效纠错总数、方向统计、原因统计、动作统计、分类迁移统计、按来源/原判分类/原因的观测模式（达到阈值 `--calibration-min-count` 标 `repeated=true` 并附 `candidateHint`），以及 `candidates[]`。
- 候选修正 `candidates[]`：带确定性版本 `krss-quality-calibration-candidate-<hash8>`、`baseRubricVersion="krss-quality-rubric-v2"`、`status="candidate_only_not_applied"`、`applied=false`、`changeType="rubric_prompt_candidate"`、证据 entry/feedback id、`requiresValidation=["correction_set_evaluation","fixed_regression_samples_evaluation","manual_approval"]`。
- 验证门禁 `validationGate`：固定声明 `globalRubricOrPromptChanged=false`、`candidatesApplied=false`、`passed=false`，记录 `fixedRegressionSamples` / `baselineResults` 的路径/条数/sha256，列出必须完成的检查（递增全局 rubric/提示词版本与引导版本；纠错集 `--correction-eval-out`；固定回归样本 `--compare-baseline`；TypeSafe+普通模型与保守护栏回归后人工确认）。
- 设计约束：整个校准流程无写库、无设置写入、无 HTTP 入口、无 UI 按钮；不存在「一次点击静默改全局规则」路径；不做模型重训。全局 rubric/提示词真要升级时，必须由代码显式递增 `qualityRubricVersion`/`qualityScoreVersion`/引导版本，并保留上述评测证据，经人工确认后合入。
- 纠错集评测输出：基线指标（AI 原判 vs 人工纠正目标）与当前重打分指标（score 绝对误差、分类/广告/标题党一致率）及 delta（正数=当前更好）；`--guidance on|off` 可对比本地引导是否带来改善。
- 评测对比 `--compare-baseline`：输出 matched/onlyCurrent/onlyBaseline、双方成功数、均分、MeanSignedDelta、MeanAbsDelta、MaxAbsDelta、分类/广告/标题党变更计数与前 50 个分类变更 entryId。

## 八、边界与未做

- **新文章首次打分没有先验分类**：同分类加权只在当前条目已有有效质量分类（重打分/重评）或评测样本带 `existingQuality` 时生效；首次打分靠同来源 + 关键词/标题重叠检索。不额外训练/调用分类模型或向量模型去预测分类。
- **引导扫描上限**：每次打分只读最近 200 条生效纠错检索、最多注入 4 条；无缓存/增量索引；未新增 DB 迁移/索引（保持 schema 102，避免改变库兼容版本）。
- **插件 Provider 不注入提示词**：普通独立插件若以质量 Provider 接入且协议不接收提示词，则无法消费本地纠错引导；只记录边界字段，保证既有单条纠错生效与推荐清缓存/规则重算不变。不在本轮扩插件协议。
- **不做自动重训/在线更新模型权重**；不做跨用户/云端汇总；不做全局规则/提示词自动升级或一键应用；不提供 UI 校准页/定时任务，低频校准通过 CLI 离线或外部 cron 运行。
- **纠错原因/备注**仍由既有 `annotate` 动作写入有效纠错摘要；若用户只点了偏高/偏低等未补原因，则样例中该字段为空，校准按 `unspecified` 归类。
- 推荐系统、插件系统本轮代码零改动（`quality_service.go` 与 `ai_service.go` 的插件分支只增加质量打分内部的 `correctionGuidance` 边界记录）。

## 九、真实评分/预览验证记录（2027-01-02 晚）

预览环境：后端 `/tmp/krss-quality-server` 监听 `0.0.0.0:18120`（pid 写入 `/tmp/krss-quality-backend.pid`，日志 `/tmp/krss-quality-backend.log`）；前端 Vite `http://127.0.0.1:15220/` 与 `http://192.168.5.2:15220/` 均 200；账号 `dev / dev`。预览 DB 已有两条生效纠错（同来源「Twitter @黄赟」feed `2102570001511747587`）：

- 条目 `2139283823848853504`：AI 原判 61/评测 → 用户纠正 51/评测，feedback 7，`reason=low_info`；
- 条目 `2138955781695868928`：AI 原判 56/观点评论 → 用户纠正 46/观点评论，feedback 12，`reason=low_info`，备注「预览验证：同来源连续两篇被判高」。

实测结果：

1. **真实新文章评分用到纠错**：`POST /api/ai/quality/batch` 对同来源另一条新文章 `2138849947586400256` 打分（TypeSafe，最终构建）：`details.correctionGuidance = {"applied":true,"count":2,"ids":[7,12],"entryIds":[2139283823848853504,2138955781695868928],"mode":"typesafe","promptChars":462,"version":"krss-quality-correction-guide-v1"}`；`GET /api/ai/quality/labels` resp raw 中 `entryIds` 保持完整 19 位（证据 `guidance-batch-live-20270102.json`、`guidance-labels-live-20270102.json`）。在只有 1 条生效纠错时同来源条目 `2138955781695868928` 曾实测 `count:1, ids:[7], promptChars:318`。
2. **无关文章不注入**：不同来源且无强关键词重叠的条目 `2139317799829377024` 实测 `{"applied":false,"count":0,"entryIds":[],"ids":[],"mode":"typesafe","promptChars":0,"reason":"no-similar-active-corrections","version":"krss-quality-correction-guide-v1"}`。验证中曾发现剥离前的 URL/HTML 残片（`https/com/src`）与 2 个通用中文 bigram 会让无关条目误命中；已收紧跨来源/跨分类阈值并剥离 URL/拉丁标记词，复测通过。
3. **离线校准真实运行**：`--calibration-out` 实跑预览 DB：`activeCorrectionCount=2`，重复模式 `feed:2102570001511747587`（Twitter @黄赟，2 条，低信息量、判高下调均分差 -10）与 `reason:low_info`（2 条）各生成 1 条候选，共 2 条；`status=candidate_only_not_applied`、`applied=false`、`validationGate.passed=false`、`globalRubricOrPromptChanged=false`，固定回归样本 `samples-240.jsonl` 240 条 + sha256 已记录（`calibration-preview-20270102.json`）。
4. **纠错集评测真实运行**：`--correction-eval-out --guidance off` 实跑：`active=2 scored=2 failed=0`；基线 MeanAbsScoreError=10、当前 MeanAbsScoreError=10、分类一致率 100%→0%（说明当前固定 rubric 在预览条目上仍与人工纠正有差异，正好证明需要纠错参考与后续版本化校准，不伪造改善）（`correction-eval-preview-20270102.json`）。
5. **引导开关 + 基线对比真实运行**：对同来源样本 `2138849947586400256` 执行 `--guidance on --compare-baseline`：结果 details 记录 `applied:true,count:2,ids:[7,12]`；summary.comparison 输出 matched=1、baseline=19/current=19、meanAbsDelta=0、clickbaitChanged=1（`qualityeval-guidance-guided-results-20270102.jsonl`、`qualityeval-guidance-compare-20270102.json`）。
6. **回归**：`TestQualityFeedback_ReconcilesQualityRulesAndInvalidatesRecommend`、`TestRecommendService_InvalidateOrderCache` 仍绿（纠错后规则重算与推荐清缓存即时生效未被本轮改动）。
7. **门禁与独立审查（收尾）**：后端全量 `go test ./... -count=1` 全绿（`EXIT:0`）；本轮新增/修改测试及上述回归定向 `-race` 通过（service 5.16s、repository 3.19s、handler 2.68s、qualityeval 1.87s）；`golangci-lint run ./internal/service/... ./internal/repository/... ./internal/handler/... ./cmd/qualityeval/...` 0 issues；前端本轮未改（沿用上一阶段 4576 绿、`tsc -b` 绿）。独立审查结论：**可合入**（P0 0 · P1 0 · P2 0，无阻塞项）。最新一轮复审共提 6 条 P3：已修 2 条并补测（纠错集评测基线与当前统一失败条目分母；`--guidance on` 输出 note 明确披露样例来自同一纠错集的自指污染），剩余 4 条为后续优化项（引导热路径每次打分查询无缓存、details 中 19 位 ID 仍为 JSON number 仅后端回溯用、中文标题停用二元组表可继续扩充、纠错集逐条串行评测且 promptChars 重复计算）；并发乐观锁沿用上一轮决定（本地单用户 + SQLite 串行写 + 前端 busy 防重，留待多端场景再补版本校验）。上一轮审查的重复 undo、原因 code 白名单、规则回摆幂等、空 annotate 请求均已修复并有回归断言。

## 十、本轮新增/修改文件

- 新增：`backend/internal/service/quality_correction_guidance.go`、`quality_calibration.go` 及对应 `_test.go`、`quality_guidance_ai_test.go`、`backend/cmd/qualityeval/main_test.go`；
- 修改：`backend/internal/repository/entry_ai_quality_repository.go`（`ActiveQualityCorrection` + `ListActiveCorrections`）、`backend/internal/service/quality_service.go`（`ScoreEntryToRepo` 组装引导）、`backend/internal/service/ai_service.go`（`JudgeQualityWithGuidance`；TypeSafe state + 问题后缀；普通模型 systemPrompt；插件边界 details）、`backend/internal/handler/ai_quality_handler.go`（details 白名单 + UseNumber）、`backend/cmd/qualityeval/main.go`（离线校准/纠错集评测/引导开关/基线对比）。
