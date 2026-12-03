"""Motor de monitoramento: consulta a janela ativa a cada N segundos e grava
sessões consolidadas (uma linha por trecho contínuo na mesma janela)."""
import threading
import time

from . import db, winapi
from .classifier import PRIVATE_TITLE, classify

IDLE_KEY = ("__idle__",)
FLUSH_EVERY_S = 10        # grava o fim da sessão corrente a cada 10 s
RELOAD_EVERY_S = 30       # relê regras e configurações a cada 30 s
GAP_FACTOR = 5            # intervalo > 5x o normal = PC suspenso/hibernado


class Tracker:
    def __init__(self, conn=None):
        self.conn = conn or db.connect()
        self.current = None       # dict: id, key, start, end
        self.last_poll = None
        self.last_flush = 0.0
        self.last_reload = 0.0
        self.rules = []
        self.settings = {}
        self._reload_flag = threading.Event()
        self._stop = threading.Event()
        self.reload()

    # ---- configuração ---------------------------------------------------
    def reload(self):
        self.rules = db.get_rules(self.conn, only_active=True)
        self.settings = db.get_settings(self.conn)
        self.last_reload = time.time()

    def request_reload(self):
        """Chamado por outras threads (servidor, ícone) após mudar regras/config."""
        self._reload_flag.set()

    @property
    def paused(self) -> bool:
        return self.settings.get("paused") == "1"

    @property
    def poll_interval(self) -> float:
        return max(1.0, float(self.settings.get("poll_interval_s", 2)))

    @property
    def idle_threshold(self) -> float:
        return max(30.0, float(self.settings.get("idle_threshold_s", 300)))

    # ---- gravação -------------------------------------------------------
    def _open(self, key, start, now, process, app_name, title, category, idle):
        cur = self.conn.execute(
            "INSERT INTO sessions(start_ts, end_ts, process, app_name, title, category, idle) "
            "VALUES (?,?,?,?,?,?,?)",
            (start, now, process, app_name, title, category, 1 if idle else 0),
        )
        self.conn.commit()
        self.current = {"id": cur.lastrowid, "key": key, "start": start, "end": now}
        self.last_flush = now

    def _flush(self):
        if self.current:
            self.conn.execute("UPDATE sessions SET end_ts=? WHERE id=?",
                              (self.current["end"], self.current["id"]))
            self.conn.commit()

    def close_current(self, end=None):
        if not self.current:
            return
        if end is not None:
            self.current["end"] = max(self.current["start"], end)
        self._flush()
        self.current = None

    # ---- ciclo ----------------------------------------------------------
    def tick(self, now: float, fg, idle_s: float):
        """Processa uma amostra. `fg` = (processo, caminho, título) ou None."""
        if self._reload_flag.is_set() or now - self.last_reload > RELOAD_EVERY_S:
            self._reload_flag.clear()
            self.reload()

        # Retorno de suspensão/hibernação: encerra a sessão no último registro válido.
        if self.last_poll is not None and now - self.last_poll > self.poll_interval * GAP_FACTOR:
            self.close_current()
        self.last_poll = now

        if self.paused:
            self.close_current()
            return

        is_idle = (
            fg is None
            or fg[0] in winapi.LOCK_PROCESSES
            or idle_s >= self.idle_threshold
        )

        if is_idle:
            key = IDLE_KEY
        else:
            process, _path, title = fg
            key = (process, title)

        if self.current and self.current["key"] == key:
            self.current["end"] = now
            if now - self.last_flush >= FLUSH_EVERY_S:
                self._flush()
                self.last_flush = now
            return

        if is_idle:
            # A inatividade começou na última entrada de teclado/mouse.
            idle_start = now - idle_s if idle_s >= self.idle_threshold else now
            if self.current:
                idle_start = max(idle_start, self.current["start"])
                self.close_current(end=idle_start)
            self._open(key, idle_start, now, "", "Inatividade", "", "Inatividade", True)
            return

        self.close_current(end=now)
        process, _path, title = fg
        category, hide = classify(self.rules, process, title,
                                  self.settings.get("default_category", "Outros"))
        stored_title = PRIVATE_TITLE if hide else title[:300]
        self._open(key, now, now, process, winapi.friendly_name(process),
                   stored_title, category, False)

    def run(self):
        while not self._stop.is_set():
            now = time.time()
            try:
                self.tick(now, winapi.foreground_window(), winapi.idle_seconds())
            except Exception as exc:  # nunca derruba o monitor por uma amostra ruim
                print(f"[tracker] erro: {exc!r}")
            self._stop.wait(self.poll_interval)
        self.close_current(end=time.time())

    def stop(self):
        self._stop.set()


def start_in_thread() -> tuple[Tracker, threading.Thread]:
    holder = {}
    ready = threading.Event()

    def target():
        # A conexão SQLite precisa ser criada na thread que a usa.
        holder["t"] = Tracker()
        ready.set()
        holder["t"].run()

    th = threading.Thread(target=target, name="tracker", daemon=True)
    th.start()
    ready.wait(10)
    return holder["t"], th
