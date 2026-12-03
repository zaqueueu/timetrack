"""Análises detalhadas: página Análise, detalhe de uma categoria e detalhe de uma janela."""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from . import db
from .classifier import PRIVATE_TITLE
from .reports import (FOCUS_MIN_S, FOCUS_TOLERANCE_S, _blocks, _bucket_key, _split, load_period,
                      previous_ref, series)

WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]
TOP_CATEGORIES = 6           # nas barras empilhadas; o resto vira "Outras"
CONTIGUOUS_S = 5             # duas sessões com menos que isso entre elas são seguidas
FRAGMENT_BUCKETS = [(60, "< 1 min"), (300, "1–5 min"), (900, "5–15 min"),
                    (1800, "15–30 min"), (3600, "30–60 min"), (float("inf"), "60 min+")]


def _hour_profile(active):
    """Tempo por hora do dia (0–23), somando todos os dias do período."""
    out = [0.0] * 24
    for s in active:
        for bucket, sec in _split(s, "hour"):
            out[bucket.hour] += sec
    return [round(v) for v in out]


def _weekday_profile(active):
    out = [0.0] * 7
    for s in active:
        for bucket, sec in _split(s, "day"):
            out[bucket.weekday()] += sec
    return [round(v) for v in out]


def _heatmap(active):
    """Matriz dia da semana × hora com o tempo ativo."""
    grid = [[0.0] * 24 for _ in range(7)]
    for s in active:
        for bucket, sec in _split(s, "hour"):
            grid[bucket.weekday()][bucket.hour] += sec
    return [[round(v) for v in row] for row in grid]


def _days(active, d0: date, d1: date):
    """Tempo ativo em cada dia do período (para o calendário)."""
    per = defaultdict(float)
    for s in active:
        for bucket, sec in _split(s, "day"):
            per[bucket.date()] += sec
    out, d = [], d0
    while d < d1:
        out.append({"date": d.isoformat(), "weekday": d.weekday(), "seconds": round(per.get(d, 0))})
        d += timedelta(days=1)
    return out


def _window_blocks(active):
    """Visitas: trechos seguidos na mesma janela (troca de janela ou pausa encerra a visita)."""
    return _blocks(active, lambda s: (s["process"], s["title"]))


def _fragmentation(blocks):
    out = [{"label": label, "count": 0, "seconds": 0.0} for _, label in FRAGMENT_BUCKETS]
    for b in blocks:
        dur = b["end"] - b["start"]
        for i, (limit, _label) in enumerate(FRAGMENT_BUCKETS):
            if dur < limit:
                out[i]["count"] += 1
                out[i]["seconds"] += dur
                break
    durations = sorted(b["end"] - b["start"] for b in blocks)
    median = durations[len(durations) // 2] if durations else 0
    for o in out:
        o["seconds"] = round(o["seconds"])
    return {"buckets": out, "median_s": round(median), "visits": len(blocks)}


def _transitions(active, key, label, limit=10):
    """Trocas mais frequentes de A para B (só trocas imediatas, sem pausa no meio)."""
    blocks = _blocks(active, key)
    names = {}
    count = Counter()
    for a, b in zip(blocks, blocks[1:]):
        if b["start"] - a["end"] >= CONTIGUOUS_S:
            continue
        names[a["key"]] = label(a["items"][0])
        names[b["key"]] = label(b["items"][0])
        count[(a["key"], b["key"])] += 1
    return [{"from": names[x], "to": names[y], "count": n} for (x, y), n in count.most_common(limit)]


def analysis(conn, view: str, ref: date, category: str | None = None) -> dict:
    p = load_period(conn, view, ref)
    active = p["active"]
    filtered = [s for s in active if s["category"] == category] if category else active

    # Barras empilhadas: categorias por balde de tempo.
    totals = Counter()
    for s in active:
        totals[s["category"]] += s["dur"]
    top = [c for c, _ in totals.most_common(TOP_CATEGORIES)]
    stacked = defaultdict(lambda: defaultdict(float))
    for s in active:
        cat = s["category"] if s["category"] in top else "Outras"
        for bucket, sec in _split(s, p["gran"]):
            stacked[_bucket_key(bucket, p["gran"])][cat] += sec
    skeleton = series([], p["d0"], p["d1"], p["gran"])
    stacked_out = [{"label": b["label"],
                    "values": {c: round(v) for c, v in stacked[b["label"]].items()}}
                   for b in skeleton]
    stacked_cats = top + (["Outras"] if len(totals) > len(top) else [])

    # Mapa de blocos: categoria → janelas.
    tree = defaultdict(lambda: defaultdict(float))
    apps = {}
    for s in active:
        tree[s["category"]][(s["process"], s["title"])] += s["dur"]
        apps[(s["process"], s["title"])] = s["app_name"]
    treemap = []
    for cat, wins in sorted(tree.items(), key=lambda kv: -sum(kv[1].values())):
        items = sorted(wins.items(), key=lambda kv: -kv[1])
        children = [{"process": pr, "title": t, "app_name": apps[(pr, t)], "seconds": round(v)}
                    for (pr, t), v in items[:8]]
        rest = sum(v for _, v in items[8:])
        treemap.append({"category": cat, "seconds": round(sum(wins.values())),
                        "windows": children, "rest_s": round(rest), "rest_n": len(items) - 8 if rest else 0})

    blocks = _window_blocks(filtered)
    return {
        "view": view, "label": p["label"], "start": p["t0"], "end": p["t1"],
        "granularity": p["gran"], "category": category,
        "categories": [c for c, _ in totals.most_common()],
        "active_s": round(sum(s["dur"] for s in filtered)),
        "weekdays": WEEKDAYS,
        "heatmap": _heatmap(filtered),
        "days": _days(filtered, p["d0"], p["d1"]),
        "stacked": {"categories": stacked_cats, "buckets": stacked_out},
        "treemap": treemap,
        "fragmentation": _fragmentation(blocks),
        "transitions": {
            "apps": _transitions(filtered, lambda s: s["process"], lambda s: s["app_name"]),
            "categories": _transitions(active, lambda s: s["category"], lambda s: s["category"]),
        },
    }


def category_detail(conn, name: str, view: str, ref: date) -> dict:
    p = load_period(conn, view, ref)
    all_active = p["active"]
    active = [s for s in all_active if s["category"] == name]
    total_active = sum(s["dur"] for s in all_active)
    seconds = sum(s["dur"] for s in active)

    prev = load_period(conn, view, previous_ref(view, ref))
    prev_s = sum(s["dur"] for s in prev["active"] if s["category"] == name)

    # Blocos de concentração nesta categoria (mesma regra do painel).
    cat_blocks = _blocks(all_active, lambda s: s["category"], FOCUS_TOLERANCE_S)
    mine = [b for b in cat_blocks if b["key"] == name]
    focus = [b for b in mine if b["end"] - b["start"] >= FOCUS_MIN_S]

    wins = defaultdict(lambda: {"seconds": 0.0, "last": 0.0})
    app_t = defaultdict(float)
    for s in active:
        w = wins[(s["process"], s["title"])]
        w["seconds"] += s["dur"]
        w["last"] = max(w["last"], s["end_ts"])
        w["app_name"] = s["app_name"]
        app_t[s["app_name"]] += s["dur"]
    visits = Counter(b["key"] for b in _window_blocks(active))
    windows = sorted(({"process": pr, "title": t, "app_name": v["app_name"],
                       "seconds": round(v["seconds"]), "visits": visits[(pr, t)],
                       "last": v["last"], "private": t == PRIVATE_TITLE}
                      for (pr, t), v in wins.items()), key=lambda w: -w["seconds"])

    rules = [r for r in db.get_rules(conn) if r["category"] == name]
    return {
        "name": name, "view": view, "label": p["label"], "start": p["t0"], "end": p["t1"],
        "granularity": p["gran"], "previous_label": prev["label"],
        "kpis": {
            "seconds": round(seconds),
            "share": round(100 * seconds / total_active, 1) if total_active else 0,
            "previous_s": round(prev_s),
            "windows": len(windows),
            "blocks": len(mine),
            "avg_block_s": round(sum(b["end"] - b["start"] for b in mine) / len(mine)) if mine else 0,
            "focus_blocks": len(focus),
            "focus_s": round(sum(b["end"] - b["start"] for b in focus)),
        },
        "series": series(active, p["d0"], p["d1"], p["gran"]),
        "hours": _hour_profile(active),
        "weekdays": _weekday_profile(active),
        "weekday_names": WEEKDAYS,
        "apps": [{"app_name": a, "seconds": round(v)} for a, v in sorted(app_t.items(), key=lambda kv: -kv[1])],
        "windows": windows[:200],
        "blocks": [{"start": b["start"], "end": b["end"], "seconds": round(b["end"] - b["start"]),
                    "focus": b["end"] - b["start"] >= FOCUS_MIN_S,
                    "windows": len({(i["process"], i["title"]) for i in b["items"] if i["category"] == name})}
                   for b in sorted(mine, key=lambda b: -(b["end"] - b["start"]))[:30]],
        "rules": rules,
    }


def window_detail(conn, process: str, title: str, view: str, ref: date) -> dict:
    p = load_period(conn, view, ref)
    all_active = p["active"]
    is_me = lambda s: s["process"] == process and s["title"] == title  # noqa: E731
    active = [s for s in all_active if is_me(s)]

    cats = Counter()
    for s in active:
        cats[s["category"]] += s["dur"]

    blocks = _window_blocks(all_active)
    mine_idx = [i for i, b in enumerate(blocks) if b["key"] == (process, title)]
    before, after = Counter(), Counter()
    label = lambda b: (b["key"][0], b["items"][0]["app_name"], b["key"][1])  # noqa: E731
    for i in mine_idx:
        b = blocks[i]
        if i > 0 and b["start"] - blocks[i - 1]["end"] < CONTIGUOUS_S:
            before[label(blocks[i - 1])] += 1
        if i + 1 < len(blocks) and blocks[i + 1]["start"] - b["end"] < CONTIGUOUS_S:
            after[label(blocks[i + 1])] += 1
    visits = [blocks[i] for i in mine_idx]
    durs = [b["end"] - b["start"] for b in visits]

    prev = load_period(conn, view, previous_ref(view, ref))
    prev_s = sum(s["dur"] for s in prev["active"] if is_me(s))

    row = conn.execute(
        "SELECT MIN(start_ts) AS first, MAX(end_ts) AS last, SUM(end_ts - start_ts) AS total, "
        "COUNT(DISTINCT date(start_ts, 'unixepoch', 'localtime')) AS days, MAX(manual) AS manual, "
        "MAX(app_name) AS app_name FROM sessions WHERE idle=0 AND process=? AND title=?",
        (process, title)).fetchone()
    if not row or row["first"] is None:
        raise KeyError("Janela não encontrada no histórico.")

    fmt = lambda c: [{"process": p, "app_name": a, "title": t, "count": n}  # noqa: E731
                     for (p, a, t), n in c.most_common(6)]
    return {
        "process": process, "title": title, "app_name": row["app_name"],
        "private": title == PRIVATE_TITLE, "manual": bool(row["manual"]),
        "category": cats.most_common(1)[0][0] if cats else None,
        "categories": [{"category": c, "seconds": round(v)} for c, v in cats.most_common()],
        "view": view, "label": p["label"], "start": p["t0"], "end": p["t1"],
        "granularity": p["gran"], "previous_label": prev["label"],
        "kpis": {
            "seconds": round(sum(durs)),
            "previous_s": round(prev_s),
            "visits": len(visits),
            "avg_visit_s": round(sum(durs) / len(durs)) if durs else 0,
            "longest_visit_s": round(max(durs, default=0)),
        },
        "all_time": {"first": row["first"], "last": row["last"],
                     "seconds": round(row["total"] or 0), "days": row["days"]},
        "series": series(active, p["d0"], p["d1"], p["gran"]),
        "hours": _hour_profile(active),
        "visits": [{"start": b["start"], "end": b["end"], "seconds": round(b["end"] - b["start"])}
                   for b in sorted(visits, key=lambda b: -b["start"])[:200]],
        "before": fmt(before),
        "after": fmt(after),
    }
