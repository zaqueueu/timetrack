"""Servidor HTTP local (só 127.0.0.1) com a API e a interface do painel."""
import json
import mimetypes
import re
import time
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import db, insights, reports, startup
from .classifier import PRIVATE_TITLE, validate_rule

STATIC_DIR = Path(__file__).parent / "static"
APP_MARKER = "TimeTrack"
ALLOWED_HOSTS = {"127.0.0.1", "localhost"}
FONT_TYPES = {".woff": "font/woff", ".woff2": "font/woff2", ".otf": "font/otf", ".ttf": "font/ttf"}


class AppContext:
    def __init__(self, tracker=None, on_shutdown=None):
        self.tracker = tracker
        self.on_shutdown = on_shutdown

    def changed(self):
        if self.tracker:
            self.tracker.request_reload()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _parse_date(s):
    try:
        return date.fromisoformat(s) if s else date.today()
    except ValueError:
        raise ApiError(400, "Data inválida.") from None


def make_handler(ctx: AppContext):
    class Handler(BaseHTTPRequestHandler):
        server_version = APP_MARKER

        def log_message(self, *args):  # silencioso
            pass

        # ---- infraestrutura ---------------------------------------------
        def _host_ok(self):
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]")
            return host in ALLOWED_HOSTS

        def _send(self, status, body: bytes, ctype, extra=None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-App", APP_MARKER)
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, data, status=200):
            self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"),
                       "application/json; charset=utf-8")

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n > 1_000_000:
                raise ApiError(413, "Requisição muito grande.")
            if not n:
                return {}
            try:
                return json.loads(self.rfile.read(n).decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                raise ApiError(400, "JSON inválido.") from None

        def _dispatch(self, method):
            if not self._host_ok():
                return self._send(403, b"Forbidden", "text/plain")
            url = urlparse(self.path)
            try:
                if url.path.startswith("/api/"):
                    # Proteção contra requisições de outros sites (CSRF): exige cabeçalho próprio,
                    # o que força um preflight CORS que este servidor nunca aprova.
                    if method != "GET" and self.headers.get("X-TimeTrack") != "1":
                        raise ApiError(403, "Requisição recusada.")
                    conn = db.connect()
                    try:
                        return self._api(method, url.path, parse_qs(url.query), conn)
                    finally:
                        conn.close()
                if method in ("GET", "HEAD"):
                    return self._static(url.path)
                raise ApiError(405, "Método não permitido.")
            except ApiError as e:
                self._json({"error": str(e)}, e.status)
            except (ValueError, KeyError, TypeError) as e:
                self._json({"error": f"Dados inválidos: {e}"}, 400)
            except Exception as e:  # erro inesperado: não derruba o servidor
                self._json({"error": f"Erro interno: {e}"}, 500)

        def do_GET(self):
            self._dispatch("GET")

        def do_HEAD(self):
            self._dispatch("HEAD")

        def do_POST(self):
            self._dispatch("POST")

        def do_PUT(self):
            self._dispatch("PUT")

        def do_DELETE(self):
            self._dispatch("DELETE")

        def _static(self, path):
            if path in ("", "/"):
                path = "/index.html"
            target = (STATIC_DIR / path.lstrip("/")).resolve()
            if STATIC_DIR.resolve() not in target.parents or not target.is_file():
                return self._send(404, b"Not found", "text/plain")
            ctype = (FONT_TYPES.get(target.suffix.lower())
                     or mimetypes.guess_type(target.name)[0] or "application/octet-stream")
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            self._send(200, target.read_bytes(), ctype)

        # ---- API ----------------------------------------------------------
        def _api(self, method, path, q, conn):
            first = lambda k, d=None: (q.get(k) or [d])[0]

            if path == "/api/status" and method == "GET":
                s = db.get_settings(conn)
                cur = conn.execute(
                    "SELECT app_name, title, category, idle, start_ts FROM sessions "
                    "ORDER BY id DESC LIMIT 1").fetchone()
                live = None
                if cur and s.get("paused") != "1" and ctx.tracker and ctx.tracker.current:
                    live = dict(cur)
                return self._json({"app": APP_MARKER, "paused": s.get("paused") == "1",
                                   "current": live, "now": time.time(),
                                   "db_path": str(db.DB_PATH)})

            if path == "/api/summary" and method == "GET":
                view = first("view", "day")
                if view not in ("day", "week", "month", "year"):
                    raise ApiError(400, "Visão inválida.")
                return self._json(reports.summary(conn, view, _parse_date(first("date"))))

            if path in ("/api/analysis", "/api/category", "/api/window") and method == "GET":
                view = first("view", "day")
                if view not in ("day", "week", "month", "year"):
                    raise ApiError(400, "Visão inválida.")
                ref = _parse_date(first("date"))
                if path == "/api/analysis":
                    return self._json(insights.analysis(conn, view, ref, first("category") or None))
                if path == "/api/category":
                    name = first("name")
                    if not name:
                        raise ApiError(400, "Informe a categoria.")
                    return self._json(insights.category_detail(conn, name, view, ref))
                process, title = first("process"), first("title", "")
                if not process:
                    raise ApiError(400, "Informe a janela.")
                try:
                    return self._json(insights.window_detail(conn, process, title, view, ref))
                except KeyError as e:
                    raise ApiError(404, e.args[0]) from None

            if path == "/api/export" and method == "GET":
                view = first("view", "day")
                ref = _parse_date(first("date"))
                d0, d1, _label, _g = reports.period_range(view, ref)
                body = reports.export_csv(conn, reports._ts(d0), reports._ts(d1))
                name = f"timetrack_{view}_{d0:%Y-%m-%d}.csv"
                return self._send(200, body, "text/csv; charset=utf-8",
                                  {"Content-Disposition": f'attachment; filename="{name}"'})

            if path == "/api/categories" and method == "GET":
                cats = {r[0] for r in conn.execute("SELECT DISTINCT category FROM rules")}
                cats |= {r[0] for r in conn.execute(
                    "SELECT DISTINCT category FROM sessions WHERE idle=0")}
                cats.add(db.get_settings(conn).get("default_category", "Outros"))
                return self._json(sorted(cats, key=str.casefold))

            if path == "/api/rules":
                if method == "GET":
                    return self._json(db.get_rules(conn))
                if method == "POST":
                    r = validate_rule(self._safe(self._body()))
                    cur = conn.execute(
                        "INSERT INTO rules(priority, field, match_type, pattern, category, "
                        "hide_title, active) VALUES (:priority,:field,:match_type,:pattern,"
                        ":category,:hide_title,:active)", r)
                    conn.commit()
                    ctx.changed()
                    return self._json({"id": cur.lastrowid}, 201)

            m = re.fullmatch(r"/api/rules/(\d+)", path)
            if m:
                rid = int(m.group(1))
                if method == "PUT":
                    r = validate_rule(self._safe(self._body()))
                    n = conn.execute(
                        "UPDATE rules SET priority=:priority, field=:field, match_type=:match_type,"
                        " pattern=:pattern, category=:category, hide_title=:hide_title,"
                        " active=:active WHERE id=:id", {**r, "id": rid}).rowcount
                    conn.commit()
                    if not n:
                        raise ApiError(404, "Regra não encontrada.")
                    ctx.changed()
                    return self._json({"ok": True})
                if method == "DELETE":
                    conn.execute("DELETE FROM rules WHERE id=?", (rid,))
                    conn.commit()
                    ctx.changed()
                    return self._json({"ok": True})

            if path == "/api/rules/reapply" and method == "POST":
                return self._json({"changed": reports.reapply_rules(conn)})

            if path == "/api/reclassify" and method == "POST":
                b = self._body()
                process, title = b.get("process"), b.get("title")
                category = (b.get("category") or "").strip()[:120]
                if not process or title is None or not category:
                    raise ApiError(400, "Informe a janela e a categoria.")
                t0 = t1 = None
                if b.get("scope") == "period":
                    t0, t1 = float(b["start"]), float(b["end"])
                n = reports.reclassify(conn, process, title, category, t0, t1)
                rule_id = None
                if b.get("create_rule") and title != PRIVATE_TITLE:
                    field = "title" if title else "process"
                    r = validate_rule({"priority": 5, "field": field, "match_type": "equals",
                                       "pattern": title or process, "category": category})
                    rule_id = conn.execute(
                        "INSERT INTO rules(priority, field, match_type, pattern, category, "
                        "hide_title, active) VALUES (:priority,:field,:match_type,:pattern,"
                        ":category,:hide_title,:active)", r).lastrowid
                    conn.commit()
                    ctx.changed()
                return self._json({"updated": n, "rule_id": rule_id})

            if path == "/api/activity/delete" and method == "POST":
                b = self._body()
                if not b.get("process") or b.get("title") is None:
                    raise ApiError(400, "Informe a janela.")
                n = conn.execute("DELETE FROM sessions WHERE idle=0 AND process=? AND title=?",
                                 (b["process"], b["title"])).rowcount
                conn.commit()
                return self._json({"deleted": n})

            if path == "/api/settings":
                if method == "GET":
                    return self._json(db.get_settings(conn))
                if method == "PUT":
                    b = self._body()
                    if "idle_threshold_s" in b:
                        v = int(b["idle_threshold_s"])
                        if not 60 <= v <= 7200:
                            raise ApiError(400, "Inatividade deve ficar entre 1 e 120 minutos.")
                        db.set_setting(conn, "idle_threshold_s", v)
                    if "default_category" in b:
                        v = str(b["default_category"]).strip()[:120]
                        if not v:
                            raise ApiError(400, "Categoria padrão não pode ficar vazia.")
                        db.set_setting(conn, "default_category", v)
                    ctx.changed()
                    return self._json(db.get_settings(conn))

            if path == "/api/pause" and method == "POST":
                paused = bool(self._body().get("paused"))
                db.set_setting(conn, "paused", "1" if paused else "0")
                ctx.changed()
                return self._json({"paused": paused})

            if path == "/api/startup":
                if method == "GET":
                    return self._json({"enabled": startup.is_enabled()})
                if method == "PUT":
                    want = bool(self._body().get("enabled"))
                    try:
                        enabled = startup.set_enabled(want)
                    except Exception as exc:
                        raise ApiError(500, f"Não foi possível alterar o início automático: {exc}")
                    return self._json({"enabled": enabled})

            if path == "/api/shutdown" and method == "POST":
                self._json({"ok": True})
                if ctx.on_shutdown:
                    ctx.on_shutdown()
                return

            raise ApiError(404, "Rota não encontrada.")

        @staticmethod
        def _safe(b):
            if not isinstance(b, dict):
                raise ApiError(400, "Formato inválido.")
            return b

    return Handler


class ExclusiveHTTPServer(ThreadingHTTPServer):
    """No Windows, SO_REUSEADDR deixa dois programas ouvirem a mesma porta e o
    navegador cai no programa errado. Aqui a porta é exclusiva: se outro
    programa já a usa, o bind falha com OSError."""
    allow_reuse_address = False
    daemon_threads = True

    def server_bind(self):
        import socket
        excl = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
        if excl is not None:
            self.socket.setsockopt(socket.SOL_SOCKET, excl, 1)
        super().server_bind()


def make_server(ctx: AppContext, port: int) -> ThreadingHTTPServer:
    return ExclusiveHTTPServer(("127.0.0.1", port), make_handler(ctx))
