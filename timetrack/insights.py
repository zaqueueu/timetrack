"""Análises detalhadas: abertura por categoria e detalhe de uma janela."""
from collections import Counter, defaultdict
from datetime import date, timedelta

from . import db
from .classifier import PRIVATE_TITLE
from .reports import (FOCUS_MIN_S, FOCUS_TOLERANCE_S, _blocks, _split, load_period,
                      previous_ref, series)

WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]
CONTIGUOUS_S = 5             # duas sessões com menos que isso entre elas são seguidas


def _hour_profile(active):
    """Tempo por hora do dia (0–23), somando todos os dias do período."""
    out = [0.0] * 24
    for s in active:
        for bucket, sec in _split(s, "hour"):
            out[bucket.hour] += sec
    return [round(v) for v in out]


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


def categories_overview(conn, view: str, ref: date) -> dict:
    """Abertura por categoria: peso, janelas, números, dias e pontos de atenção."""
    p = load_period(conn, view, ref)
    active = p["active"]
    total = sum(s["dur"] for s in active)
    default = db.get_settings(conn).get("default_category", "Outros")

    by_cat = defaultdict(list)
    for s in active:
        by_cat[s["category"]].append(s)
    cat_blocks = _blocks(active, lambda s: s["category"], FOCUS_TOLERANCE_S)
    visits = Counter(b["key"] for b in _window_blocks(active))

    cats = []
    for name, ss in by_cat.items():
        seconds = sum(s["dur"] for s in ss)
        wins = defaultdict(lambda: {"seconds": 0.0})
        per_day = defaultdict(float)
        am = pm = 0.0
        for s in ss:
            w = wins[(s["process"], s["title"])]
            w["seconds"] += s["dur"]
            w["app_name"] = s["app_name"]
            for bucket, sec in _split(s, "hour"):
                per_day[bucket.date()] += sec
                if bucket.hour < 12:
                    am += sec
                else:
                    pm += sec
        blocks = [b["end"] - b["start"] for b in cat_blocks if b["key"] == name]
        focus = [d for d in blocks if d >= FOCUS_MIN_S]
        items = sorted(wins.items(), key=lambda kv: -kv[1]["seconds"])
        peak = max(per_day.items(), key=lambda kv: kv[1], default=None)
        hours = _hour_profile(ss)
        cats.append({
            "category": name,
            "seconds": round(seconds),
            "share": round(100 * seconds / total, 1) if total else 0,
            "windows_n": len(items),
            "windows": [{"process": pr, "title": t, "app_name": v["app_name"],
                         "seconds": round(v["seconds"]), "visits": visits[(pr, t)],
                         "private": t == PRIVATE_TITLE} for (pr, t), v in items[:30]],
            "rest_s": round(sum(v["seconds"] for _, v in items[30:])),
            "days_n": len(per_day),
            "per_active_day_s": round(seconds / len(per_day)) if per_day else 0,
            "blocks_n": len(blocks),
            "avg_block_s": round(sum(blocks) / len(blocks)) if blocks else 0,
            "longest_block_s": round(max(blocks, default=0)),
            "focus_n": len(focus),
            "focus_s": round(sum(focus)),
            "am_s": round(am),
            "pm_s": round(pm),
            "peak_day": {"date": peak[0].isoformat(), "seconds": round(peak[1])} if peak else None,
            "peak_hour": max(range(24), key=lambda h: hours[h]) if seconds else None,
            "series": series(ss, p["d0"], p["d1"], p["gran"]),
            "days": _days(ss, p["d0"], p["d1"]) if p["gran"] == "day" else [],
        })
    cats.sort(key=lambda c: -c["seconds"])

    # Pontos de atenção.
    multi = defaultdict(lambda: defaultdict(float))
    names = {}
    for s in active:
        if s["title"] == PRIVATE_TITLE:
            continue
        multi[(s["process"], s["title"])][s["category"]] += s["dur"]
        names[(s["process"], s["title"])] = s["app_name"]
    split = [{"process": pr, "title": t, "app_name": names[(pr, t)],
              "categories": [{"category": c, "seconds": round(v)}
                             for c, v in sorted(cs.items(), key=lambda kv: -kv[1])]}
             for (pr, t), cs in multi.items() if len(cs) > 1]
    split.sort(key=lambda w: -sum(c["seconds"] for c in w["categories"]))
    unclassified = next((c for c in cats if c["category"] == default), None)

    return {
        "view": view, "label": p["label"], "start": p["t0"], "end": p["t1"],
        "granularity": p["gran"], "d0": p["d0"].isoformat(), "weekdays": WEEKDAYS,
        "default_category": default,
        "total_s": round(total),
        "windows_n": len({(s["process"], s["title"]) for s in active}),
        "categories": cats,
        "attention": {
            "split_windows": split[:8],
            "unclassified": None if not unclassified else {
                "seconds": unclassified["seconds"], "share": unclassified["share"],
                "windows": unclassified["windows"][:5]},
            "small": [{"category": c["category"], "seconds": c["seconds"], "share": c["share"]}
                      for c in cats if c["share"] < 2],
        },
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
