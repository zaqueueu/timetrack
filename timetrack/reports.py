"""Consolidação dos dados para o painel e para a exportação."""
import csv
import io
from collections import defaultdict
from datetime import date, datetime, timedelta

from . import db
from .classifier import PRIVATE_TITLE, classify

FOCUS_MIN_S = 25 * 60     # bloco contínuo na mesma categoria = período de concentração
FOCUS_TOLERANCE_S = 60    # interrupções curtas (< 1 min) não quebram o bloco


def _ts(d: date) -> float:
    return datetime(d.year, d.month, d.day).timestamp()


def period_range(view: str, ref: date):
    """Retorna (início, fim, rótulo, granularidade da série)."""
    if view == "week":
        start = ref - timedelta(days=ref.weekday())
        end = start + timedelta(days=7)
        label = f"Semana de {start:%d/%m} a {(end - timedelta(days=1)):%d/%m/%Y}"
        return start, end, label, "day"
    if view == "month":
        start = ref.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1)
        meses = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho",
                 "agosto", "setembro", "outubro", "novembro", "dezembro"]
        return start, end, f"{meses[start.month - 1].capitalize()} de {start.year}", "day"
    if view == "year":
        start = date(ref.year, 1, 1)
        return start, date(ref.year + 1, 1, 1), f"Ano de {ref.year}", "month"
    return ref, ref + timedelta(days=1), f"{ref:%d/%m/%Y}", "hour"


def _clip(sessions, start_ts, end_ts):
    out = []
    for s in sessions:
        a, b = max(s["start_ts"], start_ts), min(s["end_ts"], end_ts)
        if b > a:
            out.append({**s, "start_ts": a, "end_ts": b, "dur": b - a})
    return out


def _blocks(sessions, key_fn, tolerance=0.0):
    """Agrupa sessões consecutivas com a mesma chave em blocos contínuos.
    Interrupções mais curtas que `tolerance` são absorvidas pelo bloco."""
    blocks = []
    for s in sessions:
        k = key_fn(s)
        if blocks and blocks[-1]["key"] == k and s["start_ts"] - blocks[-1]["end"] < 5:
            blocks[-1]["end"] = s["end_ts"]
            blocks[-1]["items"].append(s)
            continue
        blocks.append({"key": k, "start": s["start_ts"], "end": s["end_ts"], "items": [s]})
    if tolerance <= 0:
        return blocks
    merged = []
    for b in blocks:
        short = (b["end"] - b["start"]) < tolerance
        if (len(merged) >= 2 and not short and merged[-1]["short"]
                and merged[-2]["key"] == b["key"]
                and merged[-1]["start"] - merged[-2]["end"] < 5
                and b["start"] - merged[-1]["end"] < 5):
            interrupt = merged.pop()
            merged[-1]["end"] = b["end"]
            merged[-1]["items"] += interrupt["items"] + b["items"]
            merged[-1]["short"] = False
            continue
        merged.append({**b, "short": short})
    return merged


def _split(s, gran):
    """Divide uma sessão pelos baldes de tempo (hora, dia ou mês): gera (início do balde, segundos)."""
    cur = s["start_ts"]
    while cur < s["end_ts"]:
        dt = datetime.fromtimestamp(cur)
        if gran == "hour":
            bucket = dt.replace(minute=0, second=0, microsecond=0)
            nxt = bucket + timedelta(hours=1)
        elif gran == "day":
            bucket = datetime(dt.year, dt.month, dt.day)
            nxt = bucket + timedelta(days=1)
        else:
            bucket = datetime(dt.year, dt.month, 1)
            nxt = (bucket + timedelta(days=32)).replace(day=1)
        end = min(s["end_ts"], nxt.timestamp())
        yield bucket, end - cur
        cur = end


def _bucket_key(bucket: datetime, gran: str) -> str:
    if gran == "hour":
        return f"{bucket.hour:02d}h"
    if gran == "day":
        return f"{bucket:%d/%m}"
    return f"{bucket:%m/%Y}"


def series(active, d0, d1, gran):
    """Tempo por hora (dia), por dia (semana/mês) ou por mês (ano), com todos os baldes."""
    values = defaultdict(float)
    for s in active:
        for bucket, sec in _split(s, gran):
            values[_bucket_key(bucket, gran)] += sec
    return _series_skeleton(d0, d1, gran, values)


def load_period(conn, view: str, ref: date) -> dict:
    """Sessões do período já recortadas nos limites dele."""
    d0, d1, label, gran = period_range(view, ref)
    t0, t1 = _ts(d0), _ts(d1)
    sessions = _clip(db.sessions_between(conn, t0, t1), t0, t1)
    return {"d0": d0, "d1": d1, "label": label, "gran": gran, "t0": t0, "t1": t1,
            "sessions": sessions, "active": [s for s in sessions if not s["idle"]]}


def previous_ref(view: str, ref: date) -> date:
    """Uma data dentro do período anterior ao que contém `ref`."""
    d0, _d1, _l, _g = period_range(view, ref)
    return d0 - timedelta(days=1)


def kpis(sessions) -> dict:
    active = [s for s in sessions if not s["idle"]]
    total = sum(s["dur"] for s in sessions)
    active_s = sum(s["dur"] for s in active)
    switches = 0
    prev = None
    for s in active:
        if prev is not None and s["process"] != prev:
            switches += 1
        prev = s["process"]
    cat_blocks = _blocks(active, lambda s: s["category"], FOCUS_TOLERANCE_S)
    focus = [b for b in cat_blocks if b["end"] - b["start"] >= FOCUS_MIN_S]
    longest = max(cat_blocks, key=lambda b: b["end"] - b["start"], default=None)
    hours_active = active_s / 3600
    return {
        "monitored_s": round(total),
        "active_s": round(active_s),
        "idle_s": round(total - active_s),
        "switches": switches,
        "switches_per_hour": round(switches / hours_active, 1) if hours_active >= 0.25 else None,
        "focus_blocks": len(focus),
        "focus_s": round(sum(b["end"] - b["start"] for b in focus)),
        "longest_focus": None if not longest else {
            "category": longest["key"],
            "seconds": round(longest["end"] - longest["start"]),
            "start": longest["start"],
        },
    }


def summary(conn, view: str, ref: date) -> dict:
    p = load_period(conn, view, ref)
    sessions, active, gran = p["sessions"], p["active"], p["gran"]

    by_app = defaultdict(float)
    by_cat = defaultdict(float)
    by_title = defaultdict(lambda: {"seconds": 0.0, "categories": defaultdict(float), "manual": 0})
    for s in active:
        by_app[(s["app_name"], s["process"])] += s["dur"]
        by_cat[s["category"]] += s["dur"]
        t = by_title[(s["process"], s["title"])]
        t["seconds"] += s["dur"]
        t["categories"][s["category"]] += s["dur"]
        t["app_name"] = s["app_name"]
        t["manual"] = max(t["manual"], s["manual"])

    activities = []
    for (proc, title), v in by_title.items():
        main_cat = max(v["categories"].items(), key=lambda kv: kv[1])[0]
        activities.append({
            "process": proc, "title": title, "app_name": v["app_name"],
            "category": main_cat, "seconds": round(v["seconds"]),
            "manual": v["manual"], "private": title == PRIVATE_TITLE,
        })
    activities.sort(key=lambda a: -a["seconds"])

    timeline = []
    if gran == "hour":
        for b in _blocks(sessions, lambda s: (s["category"], s["idle"])):
            apps = defaultdict(float)
            for it in b["items"]:
                apps[it["app_name"]] += it["dur"]
            timeline.append({
                "start": b["start"], "end": b["end"],
                "category": b["key"][0], "idle": bool(b["key"][1]),
                "apps": [a for a, _ in sorted(apps.items(), key=lambda kv: -kv[1])[:3]],
            })

    prev = load_period(conn, view, previous_ref(view, ref))
    return {
        "view": view, "label": p["label"], "start": p["t0"], "end": p["t1"], "granularity": gran,
        "kpis": kpis(sessions),
        "previous": {"label": prev["label"], **kpis(prev["sessions"])},
        "by_app": [{"app_name": a, "process": pr, "seconds": round(v)}
                   for (a, pr), v in sorted(by_app.items(), key=lambda kv: -kv[1])],
        "by_category": [{"category": c, "seconds": round(v)}
                        for c, v in sorted(by_cat.items(), key=lambda kv: -kv[1])],
        "activities": activities[:300],
        "series": series(active, p["d0"], p["d1"], gran),
        "timeline": timeline,
    }


def _series_skeleton(d0, d1, gran, values):
    keys = []
    if gran == "hour":
        keys = [f"{h:02d}h" for h in range(24)]
    elif gran == "day":
        d = d0
        while d < d1:
            keys.append(f"{d:%d/%m}")
            d += timedelta(days=1)
    else:
        keys = [f"{m:02d}/{d0.year}" for m in range(1, 13)]
    return [{"label": k, "seconds": round(values.get(k, 0))} for k in keys]


def reclassify(conn, process: str, title: str, category: str, t0=None, t1=None) -> int:
    """Correção manual: aplica a categoria às sessões dessa janela (no período, se dado)."""
    sql = "UPDATE sessions SET category=?, manual=1 WHERE idle=0 AND process=? AND title=?"
    args = [category, process, title]
    if t0 is not None and t1 is not None:
        sql += " AND end_ts > ? AND start_ts < ?"
        args += [t0, t1]
    n = conn.execute(sql, args).rowcount
    conn.commit()
    return n


def reapply_rules(conn) -> int:
    """Reaplica as regras a todo o histórico (exceto correções manuais e títulos ocultos)."""
    rules = db.get_rules(conn, only_active=True)
    default = db.get_settings(conn).get("default_category", "Outros")
    changed = 0
    rows = conn.execute(
        "SELECT DISTINCT process, title, category FROM sessions "
        "WHERE idle=0 AND manual=0 AND title != ?", (PRIVATE_TITLE,)).fetchall()
    for r in rows:
        cat, _hide = classify(rules, r["process"], r["title"], default)
        if cat != r["category"]:
            changed += conn.execute(
                "UPDATE sessions SET category=? WHERE idle=0 AND manual=0 AND process=? "
                "AND title=? AND category=?", (cat, r["process"], r["title"], r["category"])
            ).rowcount
    conn.commit()
    return changed


def export_csv(conn, t0: float, t1: float) -> bytes:
    """CSV com ';' e BOM UTF-8: abre direto no Excel em português."""
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow(["Data", "Início", "Fim", "Duração (min)", "Aplicativo", "Processo",
                "Janela", "Categoria", "Inatividade", "Correção manual"])
    for s in _clip(db.sessions_between(conn, t0, t1), t0, t1):
        a, b = datetime.fromtimestamp(s["start_ts"]), datetime.fromtimestamp(s["end_ts"])
        w.writerow([
            f"{a:%d/%m/%Y}", f"{a:%H:%M:%S}", f"{b:%H:%M:%S}",
            f"{s['dur'] / 60:.2f}".replace(".", ","),
            s["app_name"], s["process"], s["title"], s["category"],
            "Sim" if s["idle"] else "Não", "Sim" if s["manual"] else "Não",
        ])
    return ("﻿" + buf.getvalue()).encode("utf-8")
