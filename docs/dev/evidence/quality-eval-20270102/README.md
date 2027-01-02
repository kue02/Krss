# 质量打分真实样本离线评测基线（2027-01-02）

> 本批只准备**真实样本集**与**基线报告**，不含线上模型调用实现；rubric v2、清洗/结构截断、证据校验、插件 scoreScale 等由后端同批分支实现。本目录所有文件均为新增，未改动后端/前端代码，未触碰主树或其它 worktree，未 push。

## 1. 数据来源与只读约束

- 源库：`/Users/huyan/Documents/Projests/krss/.data/krss.db`（本机真实数据副本），脚本以 SQLite URI `mode=ro` 打开并置 `PRAGMA query_only=ON`，**全程只读，不做任何写入/备份改写**。
- 源库规模（实际查询）：entries **5990** 条、feeds **77**（其中 **69** 个订阅有条目）、旧版 `entry_ai_quality` 打分记录 **47** 条；自带 `readable_content` 的条目 **13** 条；正文为空（content 与 readable_content 均空）的条目 **100** 条。
- 样本正文优先取 `readable_content`，否则取 `content`；正文超 **30000** 字符时截断到 30000，并在记录里标 `contentTruncated: true`、`originalChars` 保留截断前长度。

## 2. 可复现方式

仅依赖 Python 3 标准库（`sqlite3 / json / argparse / csv / hashlib` 等）。

```bash
cd docs/dev/evidence/quality-eval-20270102
python3 extract_samples.py \
  --db /Users/huyan/Documents/Projests/krss/.data/krss.db \
  --out samples-240.jsonl \
  --count 240 \
  --labels-out labels-template.csv
```

- 确定性：候选先按 `(feed_id, id)` 排序；分层层内按 feed 轮流（round-robin）取样；最终按 `(feedId, entryId)` 稳定排序。同一 DB 重复运行得到完全相同的 entryId 列表（已两次跑 diff 校验一致）；DB 数据变化后结果才会变化。
- 产出：
  - `samples-240.jsonl`：240 条样本，UTF-8 无 BOM，每行一条有效 JSON。
  - `labels-template.csv`：人工标注模板，`entryId/feed/title` 已填，标注列留空。

### 样本记录字段

| 字段 | 含义 |
| --- | --- |
| `entryId` / `feedId` / `feed` | 条目 ID、订阅 ID、订阅标题（均字符串） |
| `title` | 条目标题 |
| `content` | 用于离线跑分的正文（优先 readable_content，已做 30000 字符截断） |
| `source` | `"readable"` 或 `"content"` |
| `originalChars` | 截断前正文字符数 |
| `language` | `zh` / `en` / `mixed` / `unknown`（汉字与拉丁字母按数量比例判定） |
| `lengthBucket` | `short`(<200) / `medium`(200–799) / `long`(800–2000) / `xlong`(>2000) |
| `contentKind` | `html` / `markdown` / `plain`（简单启发式） |
| `contentTruncated` | 是否触发 30000 字符截断 |
| `existingQuality` | 可选，旧 v1 打分结果（见 §4） |

## 3. 抽样分层方法

1. **必选集（强制纳入）**：全部 47 条有旧 `entry_ai_quality` 记录的条目；全部 13 条自带 `readable_content` 的条目（两集合取并集）。这部分用于 v1→v2 对比基线。
2. **分层配额**：其余条目按 `(长度档, 语言)` 分层；先按长度档权重（short 0.20 / medium 0.30 / long 0.30 / xlong 0.20）分配，档内再均摊到各语言层；某层候选不足时余量再分配给仍有容量的层。
3. **来源分散**：层内按 feed 轮流取样；非必选样本单个订阅上限 `FEED_CAP=12`。
4. **代表性兜底**：源库条目量靠前、但 0 入样的订阅，各补 1 条（最多 `REPRESENTATIVE_MAX=12`）；若因此超量，从非必选且样本最多的订阅逐条回退。保证 Obsidian Changelog、Quick RSS、限免/促销频道、Twitter 等大源不被轮流取样漏掉。
5. **兜底补齐**：分层后仍不足时，先按 cap 轮流补，仍不够再放开 cap 按稳定排序补齐。

> 已知抽样特征：xlong 档（>2000 字符）占比略高于长度权重目标，因为 short/medium 下个别语言层候选池本身很小、余量自然流入大池的 xlong 层；样本仍覆盖全部四个长度档与三种语言。

### 样本分布（240 条，实际统计）

**长度档**

| 档 | 样本数 | 源库条数 |
| --- | --- | --- |
| short (<200) | 37 | 610 |
| medium (200–799) | 52 | 2285 |
| long (800–2000) | 66 | 1756 |
| xlong (>2000) | 85 | 1339 |

**语言**：zh 42、en 119、mixed 70、unknown 9（源库：zh 411、en 4160、mixed 1319、unknown 100）。

**正文来源**：content 227、readable 13；**内容形态**：html 229、plain 11、markdown 0（HTML 包裹的正文优先判为 html）。

**截断**：3 条触发 30000 字符截断（原始长度 680111 / 370131 / 124314）；正文为空样本 9 条（作为空正文边界 case 保留）。

**订阅覆盖**：69 个有条目订阅全部入样；单源最多为必选集带来的「小众软件」42 条（见 §4 校准说明），其余非必选订阅均 ≤12 条。样本字符总量约 1.94M 字符，正文长度中位数 1085、均值 8081.2、最大 680111；`samples-240.jsonl` 约 1.39 MB。

样本中出现的来源类型包括：Obsidian Changelog / obsidian-* 插件频道、Telegram 频道（小声逼逼、折腾啥、即刻精选、校长读报、突发新闻、链接分享等）、Twitter（@Geek、@GitHubDaily、@歸藏、@黄赟、@予与vkx 等）、少数派、小众软件、限免/促销/白嫖/打折频道，以及 V2EX、AI 日报、博客、bilibili 空间等。

## 4. 历史 v1 基线校准观察（全部 47 条旧打分，来自真实 DB 查询）

> 这是**旧 rubric v1** 的历史结果，不是 v2、也不是人工标注；仅作校准对照基线。口径 SQL 见 §7。

- 分数：min **33**、max **85**、均值 **73.87**、中位数 **77**。
- 分数桶分布：

| 桶 | 条数 |
| --- | --- |
| <40 | 2 |
| 40–59 | 2 |
| 60–69 | 4 |
| 70–85 | **39** |
| >85 | 0 |

- **分类计数**：新闻资讯 26、评测 9、推广软文 5、货真价实的干货 5、观点评论 2。
- 广告标记 `is_ad` **7** 条；标题党 `is_clickbait` **0** 条。
- 提供方/模型：47 条全部为 `provider=xxx / model=jev-latest`；`details.rubric` 均为 `krss-quality-rubric-v1`。

**校准信号（重点关注）**

1. **70–85 集中度**：39/47（83%）落在 70–85 桶，无一条 >85、仅 2 条 <40；分数整体挤在中上区间，区分度不足，v2 需检查是否存在评分趋中/天花板效应。
2. **来源集中**：47 条旧打分中 **42 条来自「小众软件」**，其余分散在少数派、小声逼逼、Twitter @Geek 等；旧基线样本面偏窄，v2 离线评测不能只对照这 47 条的绝对分数，应结合人工档位判断。
3. **旧分类口径**：旧六分类含「推广软文」「货真价实的干货」等 v1 专属标签；v2 分类体系需做旧标签兼容/映射对照，回归时不要把旧类别名直接当作 v2 标签。
4. **标题党零命中**：47 条 `is_clickbait` 全为 0，样本内缺少标题党正例，离线集需靠人工标注或补充样本覆盖。

`existingQuality` 对象字段：`quality / category / isAd / isClickbait / providerName / model / details`；`details` 保留解析后的 `rubric / weighted / final / overall / overall_raw / dimensions / weights`（解析失败时回退原始字符串）。

## 5. 当前缺口：人工标注尚未完成（重要）

- **人工标注一列都还没填**。`labels-template.csv` 只预置了 `entryId, feed, title`，标注列留空：
  `human_quality_band(0-3), human_category, human_is_ad, human_is_clickbait, notes`。
- **严禁把模型/旧 v1 输出冒充人工标签**：`existingQuality` 是旧模型历史结果，不是人标；后续跑分得到的 v2 分数同样不是人标。人工档位必须由人按模板填写后，才能进入相关性/准确率统计。
- 标注口径建议（待标注人对齐）：
  - `human_quality_band(0-3)`：0 垃圾/纯广告噪声、1 偏差/水贴或标题党、2 中等可用有冗余、3 良好/干货一手。
  - `human_category`：内容类别（与 v2 分类体系对齐）。
  - `human_is_ad` / `human_is_clickbait`：是否广告推广、是否标题党（是/否）。
  - `notes`：边界疑点、证据存疑、重复搬运等备注。

## 6. 离线评测工具与实际基线（已集成 `backend/cmd/qualityeval`）

集成树提供 `backend/cmd/qualityeval` CLI：读取本目录 `samples-240.jsonl`，用 DB 副本里的质量打分设置（本次为 TypeSafe `xxx/jev-latest`，走本机代理）离线重跑 `JudgeQuality`，输出逐条结果 JSONL 与汇总 JSON；`--labels` 填好人工标注后可计算相关性/准确率/精确率召回率。

```bash
cd <集成树>/backend
HTTPS_PROXY=http://127.0.0.1:10808 HTTP_PROXY=http://127.0.0.1:10808 go run ./cmd/qualityeval \
  --db /path/to/krss.db \
  --samples ../docs/dev/evidence/quality-eval-20270102/samples-240.jsonl \
  --out ../docs/dev/evidence/quality-eval-20270102/results-v2-live-20270102.jsonl \
  --summary ../docs/dev/evidence/quality-eval-20270102/summary-v2-live-20270102.json \
  --labels ../docs/dev/evidence/quality-eval-20270102/labels-template.csv \
  --concurrency 6 --repeat 1
```

### 6.1 2027-01-02 实跑结果（rubric v2，227 条有效 / 13 条未打分）

- 样本 240 条中 **227 条成功打分、13 条未打分**（9 条空正文 + 4 条仅图片/iframe 等无可用正文，返回 `ErrEntryContentUnavailable`，不落 0 分）；0 条超时、0 条解析失败。
- 分数分布：min **10** / max **96** / 均值 **62.44** / 中位 **67**；桶 `<40:22`、`40-59:70`、`60-69:34`、`70-85:84`、`>85:17`（相比 v1 的 39/47 挤在 70–85，v2 在真实样本上区分度明显拉开，但 70–85 仍有 37% 集中，列为后续校准观察项）。
- 分类：新闻资讯 97、观点评论 58、货真价实的干货 32、评测 28、教程 12（无「未分类」/旧「推广软文」产出）。
- 标记：`is_ad` 30 条、`is_clickbait` 4 条；触发硬护栏 24 条（全部为纯推广 `promotion-ad-final-cap`，无证据封顶）。
- 输入清洗/截断：平均原文字符 3761.2 → 清洗后 1213.6 → 送入 1128.5；225 条全文、8 条触发结构感知截断（`head-tail-middle`；含 3 条 30000 字符截断样本）。
- 耗时：平均 1746ms、P50 1464ms、P95 3892ms、max 6920ms（6 并发，含网络往返）。
- **v1→v2 对照（47 条旧打分样本全部成功）**：v1 均值 73.87 → v2 均值 67.53，平均绝对差 7.06、中位差 5、同桶 30/47（按脚本五桶口径 `sameBucket=30`）；分类一致 36/47；广告一致 43/47、标题党一致 47/47。旧「推广软文」5 条在 v2 下按内容落入新闻资讯/评测/干货等并保留 `categoryRaw`，未迁移旧记录。
- **重复稳定性（每 8 条抽 1 条共 30 条，`--repeat 2`）**：29 条有效，精确一致 58.62%，分差 ≤5 占比 **100%**，平均最大分差 0.45，最大分差 **2**（`summary-repeat30-live-20270102.json`）。
- **人工标注指标尚未产出**：`labels-template.csv` 的 `human_*` 列全空，`humanLabels.labeledQuality=0`，工具按设计跳过相关性与准确率计算；需人工填写后再跑（不伪造人标）。

原始产物：`results-v2-live-20270102.jsonl`、`summary-v2-live-20270102.json`、`summary-repeat30-live-20270102.json`。

**指标口径**（`--labels` 填写后自动计算）：档位 Spearman 相关、档位精确/相邻档（≤1）准确率、广告/标题党精确率召回率、重复打分分差、输入清洗/截断统计、v1→v2 分数变化、耗时。

## 7. 可复现 SQL（v1 校准）

```sql
-- 规模
SELECT COUNT(*) FROM entries;
SELECT COUNT(DISTINCT feed_id) FROM entries;
SELECT COUNT(*) FROM entry_ai_quality;
SELECT COUNT(*) FROM entries WHERE readable_content IS NOT NULL AND readable_content <> '';

-- v1 分数桶 / 均值 / 中位数（中位数由脚本 statistics.median 计算）
SELECT MIN(quality), MAX(quality), AVG(quality) FROM entry_ai_quality;
SELECT
  SUM(quality < 40)            AS lt40,
  SUM(quality BETWEEN 40 AND 59) AS b40_59,
  SUM(quality BETWEEN 60 AND 69) AS b60_69,
  SUM(quality BETWEEN 70 AND 85) AS b70_85,
  SUM(quality > 85)            AS gt85
FROM entry_ai_quality;

-- 分类 / 广告 / 标题党
SELECT category, COUNT(*) FROM entry_ai_quality GROUP BY category ORDER BY 2 DESC;
SELECT SUM(is_ad), SUM(is_clickbait), COUNT(*) FROM entry_ai_quality;

-- 旧打分来源集中度
SELECT f.title, COUNT(*)
FROM entry_ai_quality q JOIN entries e ON e.id = q.entry_id
JOIN feeds f ON f.id = e.feed_id
GROUP BY f.title ORDER BY 2 DESC;
```

## 8. 回归用例建议清单（供后端回归测试对照，仅列清单）

以下边界 case 应在 v2 回归测试中至少各备 1 条真实样本（可从本批样本或后续补充集选取）：

1. **插件 1 分**：插件/外部来源给出 1 分或最低档时，宿主聚合、封顶与展示是否合理。
2. **promotion 正反向**：纯干货无推广 vs 通篇带货/软文两端，推广维度分值应拉开；反向检查误判干货为广告。
3. **长文结论在末尾**：核心结论/干货出现在正文后半段，检查截断与阅读是否漏判结尾价值。
4. **HTML 杂物**：含导航/页脚/推广链接/评论块/重复标签的 HTML 正文，清洗后不应把杂物计入信息价值。
5. **模型缺维度 / 脏 JSON**：普通模型返回缺维度、字段缺失或不可解析 JSON 时，是否兜底而非崩溃/给满分。
6. **非法规格概率**：返回的概率不落在 [0,1]、概率和不为 1、类别名不在枚举内时的校验与拒识。
7. **未落地证据**：正文主张无事实/数据/步骤支撑（空话、口号、情绪），价值维度应反映低信息量。
8. **纯噪声 / 纯推广**：无信息量噪声帖、纯引流推广帖，应落入低分/广告正例。
9. **旧分类兼容**：v1 旧类别（推广软文等）在新 rubric 下不冒出新分类：新打分落入「未分类」并保留 `categoryRaw`；前端历史记录仍可正常显示旧分类，不做迁移、不静默重打。
10. **空正文 / 极短条目**：正文为空或不足 200 字符时的打分与置信度表现（本批含 9 条空正文、37 条 short）。
11. **语言覆盖**：纯中文、纯英文、中英混合样本各有代表，检查语言相关阈值不因语言趋中。
12. **超长截断**：>30000 字符样本截断后分数/档位是否与清洗前可比，截断本身不引入档位跳变。

## 9. 文件清单

| 文件 | 说明 |
| --- | --- |
| `extract_samples.py` | 可复现抽样脚本（标准库，只读 DB） |
| `samples-240.jsonl` | 240 条真实样本（含正文、分层标签、旧 v1 结果） |
| `labels-template.csv` | 人工标注模板（标注列留空，未伪造人标） |
| `README.md` | 本基线报告 |
