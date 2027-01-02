#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
质量打分真实样本离线评测基线 · 样本抽取脚本

- 只读源 DB（sqlite URI mode=ro + query_only），不做任何写入；
- 确定性分层抽样：旧 v1 打分记录全量纳入、readable_content 样本尽量纳入，
  其余按「正文长度档 × 语言」分层，并在层内按 feed 轮流取样，避免集中在一两个大源；
- 输出稳定排序（feedId, entryId），UTF-8 无 BOM JSONL。

仅依赖 Python 3 标准库：sqlite3 / json / argparse / re / csv / statistics / collections。

用法：
    python3 extract_samples.py \
        --db /Users/huyan/Documents/Projests/krss/.data/krss.db \
        --out samples-240.jsonl \
        --count 240 \
        --labels-out labels-template.csv
"""

import argparse
import csv
import json
import re
import sqlite3
import statistics
import sys
from collections import Counter, defaultdict

TRUNCATE_CHARS = 30000

# 非必选样本中，单个订阅的取样上限（约 4%），避免大源垄断样本集
FEED_CAP = 12
# 代表性兜底：源库条目量靠前、但 0 入样的订阅，最多补多少条
REPRESENTATIVE_MAX = 12
# 长度档配额权重（short / medium / long / xlong）
BUCKET_WEIGHTS = {"short": 0.20, "medium": 0.30, "long": 0.30, "xlong": 0.20}

HAN_RE = re.compile(r"[一-鿿　-ヿ豈-﫿]")
LATIN_RE = re.compile(r"[A-Za-z]")
HTML_TAG_RE = re.compile(r"<[a-zA-Z][^>]*>")
MD_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s")
MD_BOLD_RE = re.compile(r"\*\*[^*]+\*\*")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\([^)]+\)")
MD_CODE_RE = re.compile(r"`[^`]+`")


def detect_language(body: str) -> str:
    """zh / en / mixed / unknown：先看是否含汉字、拉丁字母；两者都有时按数量比例划分，
    汉字或拉丁字母占比 ≥2:1 归纯语种，否则归 mixed。"""
    han_count = len(HAN_RE.findall(body))
    latin_count = len(LATIN_RE.findall(body))
    if han_count and latin_count:
        if han_count >= 2 * latin_count:
            return "zh"
        if latin_count >= 2 * han_count:
            return "en"
        return "mixed"
    if han_count:
        return "zh"
    if latin_count:
        return "en"
    return "unknown"


def length_bucket(n: int) -> str:
    if n < 200:
        return "short"
    if n < 800:
        return "medium"
    if n <= 2000:
        return "long"
    return "xlong"


def content_kind(body: str) -> str:
    """html / markdown / plain 的简单启发式判断。"""
    if HTML_TAG_RE.search(body):
        return "html"
    if (
        MD_HEADING_RE.search(body)
        or MD_BOLD_RE.search(body)
        or MD_LINK_RE.search(body)
        or MD_CODE_RE.search(body)
    ):
        return "markdown"
    return "plain"


def build_existing_quality(q: dict) -> dict:
    details_raw = q["details"] or ""
    details_out = None
    try:
        parsed = json.loads(details_raw)
        if isinstance(parsed, dict):
            details_out = {
                k: parsed[k]
                for k in ("rubric", "weighted", "final", "overall", "overall_raw", "dimensions", "weights")
                if k in parsed
            }
        else:
            details_out = parsed
    except (ValueError, TypeError):
        details_out = details_raw
    return {
        "quality": q["quality"],
        "category": q["category"],
        "isAd": bool(q["is_ad"]),
        "isClickbait": bool(q["is_clickbait"]),
        "providerName": q["provider_name"],
        "model": q["model"],
        "details": details_out,
    }


def load_rows(db_path: str):
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.execute("PRAGMA query_only = ON")
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            """
            SELECT e.id AS entry_id, e.feed_id AS feed_id, f.title AS feed_title,
                   e.title AS title, e.content AS content, e.readable_content AS readable_content
            FROM entries e
            JOIN feeds f ON f.id = e.feed_id
            ORDER BY e.feed_id, e.id
            """
        ).fetchall()
        quality = {
            r["entry_id"]: dict(r)
            for r in conn.execute(
                """
                SELECT entry_id, quality, category, is_ad, is_clickbait,
                       provider_name, model, details
                FROM entry_ai_quality
                """
            ).fetchall()
        }
    finally:
        conn.close()
    return rows, quality


def make_record(row: sqlite3.Row, existing: dict | None) -> dict:
    readable = row["readable_content"] or ""
    content = row["content"] or ""
    if readable:
        body = readable
        source = "readable"
    else:
        body = content
        source = "content"
    original_chars = len(body)
    truncated = original_chars > TRUNCATE_CHARS
    if truncated:
        body = body[:TRUNCATE_CHARS]
    rec = {
        "entryId": str(row["entry_id"]),
        "feedId": str(row["feed_id"]),
        "feed": row["feed_title"] or "",
        "title": row["title"] or "",
        "content": body,
        "source": source,
        "originalChars": original_chars,
        "language": detect_language(body),
        "lengthBucket": length_bucket(original_chars),
        "contentKind": content_kind(body),
        "contentTruncated": truncated,
    }
    if existing is not None:
        rec["existingQuality"] = build_existing_quality(existing)
    return rec


def feed_round_robin(
    records: list[dict], feed_counts: dict[str, int], cap: int = FEED_CAP
) -> list[dict]:
    """层内按 feed 轮流取样：feed 排序后循环取每个 feed 的下一条，保证来源分散；
    超过全局单 feed 上限的条目留在候选池，交由后续层/兜底补齐。"""
    by_feed = defaultdict(list)
    for rec in records:
        by_feed[rec["feedId"]].append(rec)
    for feed_id in by_feed:
        by_feed[feed_id].sort(key=lambda r: int(r["entryId"]))
    ordered_feeds = sorted(by_feed.keys(), key=lambda x: int(x))
    out: list[dict] = []
    while True:
        progressed = False
        for feed_id in ordered_feeds:
            if by_feed[feed_id] and feed_counts.get(feed_id, 0) < cap:
                out.append(by_feed[feed_id].pop(0))
                feed_counts[feed_id] = feed_counts.get(feed_id, 0) + 1
                progressed = True
        if not progressed:
            break
    return out


def allocate_quota(strata: dict[tuple, list[dict]], remaining: int) -> dict[tuple, int]:
    """两层配额：先按长度档权重分配，档内再均摊到各语言层；候选不足的余量再分配。"""
    cells = sorted(strata.keys())
    target: dict[tuple, int] = {c: 0 for c in cells}
    if not cells or remaining <= 0:
        return target

    buckets = sorted({b for b, _ in cells})
    bucket_pool = {b: sum(len(strata[k]) for k in cells if k[0] == b) for b in buckets}
    bucket_target = {
        b: min(round(remaining * BUCKET_WEIGHTS[b]), bucket_pool[b]) for b in buckets
    }

    leftover = remaining - sum(bucket_target.values())
    while leftover > 0:
        progressed = False
        for b in buckets:
            spare = bucket_pool[b] - bucket_target[b]
            if spare > 0:
                add = min(spare, leftover)
                bucket_target[b] += add
                leftover -= add
                progressed = True
            if leftover == 0:
                break
        if not progressed:
            break

    for b in buckets:
        lang_cells = sorted(k for k in cells if k[0] == b)
        lang_pool = {k: len(strata[k]) for k in lang_cells}
        per = bucket_target[b] // len(lang_cells) if lang_cells else 0
        cell_target = {k: min(per, lang_pool[k]) for k in lang_cells}
        left = bucket_target[b] - sum(cell_target.values())
        while left > 0:
            progressed = False
            for k in lang_cells:
                spare = lang_pool[k] - cell_target[k]
                if spare > 0:
                    add = min(spare, left)
                    cell_target[k] += add
                    left -= add
                    progressed = True
                if left == 0:
                    break
            if not progressed:
                break
        for k, v in cell_target.items():
            target[k] = v
    return target


def write_labels_csv(path: str, records: list[dict]) -> None:
    fields = [
        "entryId",
        "feed",
        "title",
        "human_quality_band(0-3)",
        "human_category",
        "human_is_ad",
        "human_is_clickbait",
        "notes",
    ]
    with open(path, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields, quoting=csv.QUOTE_MINIMAL)
        writer.writeheader()
        for rec in records:
            writer.writerow(
                {
                    "entryId": rec["entryId"],
                    "feed": rec["feed"],
                    "title": rec["title"],
                    "human_quality_band(0-3)": "",
                    "human_category": "",
                    "human_is_ad": "",
                    "human_is_clickbait": "",
                    "notes": "",
                }
            )


def v1_calibration(quality: dict[int, dict]) -> dict:
    scores = [q["quality"] for q in quality.values()]
    buckets = {
        "<40": sum(s < 40 for s in scores),
        "40-59": sum(40 <= s < 60 for s in scores),
        "60-69": sum(60 <= s < 70 for s in scores),
        "70-85": sum(70 <= s <= 85 for s in scores),
        ">85": sum(s > 85 for s in scores),
    }
    return {
        "count": len(scores),
        "min": min(scores) if scores else None,
        "max": max(scores) if scores else None,
        "mean": round(statistics.fmean(scores), 2) if scores else None,
        "median": statistics.median(scores) if scores else None,
        "scoreBuckets": buckets,
        "categoryCounts": dict(Counter(q["category"] for q in quality.values())),
        "adCount": sum(1 for q in quality.values() if q["is_ad"]),
        "clickbaitCount": sum(1 for q in quality.values() if q["is_clickbait"]),
        "providers": dict(Counter(f"{q['provider_name']}/{q['model']}" for q in quality.values())),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="抽取质量打分离线评测样本集（只读 DB）")
    ap.add_argument("--db", required=True, help="源 Krss SQLite DB 路径（只读）")
    ap.add_argument("--out", required=True, help="输出 JSONL 路径")
    ap.add_argument("--count", type=int, default=240, help="样本总数（默认 240）")
    ap.add_argument("--labels-out", help="可选：输出人工标注模板 CSV 路径")
    args = ap.parse_args()

    rows, quality = load_rows(args.db)

    records_by_id: dict[int, dict] = {}
    mandatory_ids: set[int] = set(quality.keys())
    readable_ids: set[int] = set()

    for row in rows:
        eid = row["entry_id"]
        if (row["readable_content"] or ""):
            readable_ids.add(eid)
        rec = make_record(row, quality.get(eid))
        records_by_id[eid] = rec

    # readable_content 样本尽量纳入（与旧打分集合取并集）
    mandatory_ids |= readable_ids
    mandatory_ids &= set(records_by_id.keys())

    mandatory = [records_by_id[eid] for eid in sorted(mandatory_ids, key=int)]
    chosen: list[dict] = list(mandatory)
    chosen_ids = {r["entryId"] for r in chosen}
    mandatory_entry_ids = set(chosen_ids)
    feed_counts: dict[str, int] = Counter(r["feedId"] for r in chosen)

    remaining = args.count - len(chosen)
    if remaining < 0:
        print(f"[warn] 必选样本 {len(chosen)} 条已超过目标 {args.count}，全部保留", file=sys.stderr)
        remaining = 0

    strata: dict[tuple, list[dict]] = defaultdict(list)
    for rec in records_by_id.values():
        if rec["entryId"] in chosen_ids:
            continue
        strata[(rec["lengthBucket"], rec["language"])].append(rec)

    quota = allocate_quota(strata, remaining)
    for cell, n in quota.items():
        pool = feed_round_robin(strata[cell], feed_counts)
        chosen.extend(pool[:n])

    # 代表性兜底：源库条目量靠前、但 0 入样的订阅各补 1 条，避免大源被轮流取样漏掉；
    # 若因此超量，从非必选且样本最多的订阅逐条回退。
    pop_counts = Counter(r["feedId"] for r in records_by_id.values())
    present_feeds = {r["feedId"] for r in chosen}
    missing_feeds = sorted(
        (f for f in pop_counts if f not in present_feeds),
        key=lambda f: (-pop_counts[f], int(f)),
    )
    leftover_by_feed: dict[str, list[dict]] = defaultdict(list)
    for rec in records_by_id.values():
        if rec["entryId"] not in chosen_ids:
            leftover_by_feed[rec["feedId"]].append(rec)
    for fid in missing_feeds[:REPRESENTATIVE_MAX]:
        if not leftover_by_feed[fid]:
            continue
        rep = sorted(leftover_by_feed[fid], key=lambda r: int(r["entryId"]))[0]
        chosen.append(rep)
        chosen_ids.add(rep["entryId"])
        feed_counts[fid] = feed_counts.get(fid, 0) + 1

    while len(chosen) > args.count:
        over_feeds = sorted(
            (f for f, c in Counter(r["feedId"] for r in chosen).items() if c > 1),
            key=lambda f: -feed_counts[f],
        )
        drop_fid = over_feeds[0]
        idx = next(
            i for i, r in enumerate(chosen) if r["feedId"] == drop_fid and r["entryId"] not in mandatory_entry_ids
        )
        removed = chosen.pop(idx)
        chosen_ids.discard(removed["entryId"])
        feed_counts[drop_fid] -= 1

    # 兜底：若分层后仍不足（某层候选太少/单源触顶等），先按 cap 补齐，仍不够则放开 cap 补齐
    if len(chosen) < args.count:
        leftover = [r for r in records_by_id.values() if r["entryId"] not in {c["entryId"] for c in chosen}]
        chosen.extend(feed_round_robin(leftover, feed_counts)[: args.count - len(chosen)])
    if len(chosen) < args.count:
        chosen_ids = {r["entryId"] for r in chosen}
        leftover = [r for r in records_by_id.values() if r["entryId"] not in chosen_ids]
        leftover.sort(key=lambda r: (int(r["feedId"]), int(r["entryId"])))
        chosen.extend(leftover[: args.count - len(chosen)])

    chosen.sort(key=lambda r: (int(r["feedId"]), int(r["entryId"])))

    # 去重校验
    ids = [r["entryId"] for r in chosen]
    assert len(ids) == len(set(ids)), "存在重复 entryId"
    assert len(chosen) == args.count, f"样本数 {len(chosen)} != 目标 {args.count}"

    with open(args.out, "w", encoding="utf-8", newline="") as f:
        for rec in chosen:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    if args.labels_out:
        write_labels_csv(args.labels_out, chosen)

    # ---- 统计输出（供 README 复算核对）----
    print(f"样本总数: {len(chosen)}")
    print(f"纳入旧 v1 打分记录: {sum(1 for r in chosen if 'existingQuality' in r)} / 源库 {len(quality)}")
    print(f"readable_content 来源: {sum(1 for r in chosen if r['source'] == 'readable')}")
    print("长度档分布:", dict(Counter(r["lengthBucket"] for r in chosen)))
    print("语言分布:", dict(Counter(r["language"] for r in chosen)))
    print("内容形态分布:", dict(Counter(r["contentKind"] for r in chosen)))
    print("来源分布:", dict(Counter(r["source"] for r in chosen)))
    print("截断样本:", sum(1 for r in chosen if r["contentTruncated"]))
    feed_counts = Counter(r["feed"] for r in chosen)
    print(f"覆盖订阅数: {len(feed_counts)}；来源最多 Top5: {feed_counts.most_common(5)}")
    print("v1 校准基线:", json.dumps(v1_calibration(quality), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
