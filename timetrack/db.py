"""Banco SQLite local do TimeTrack.

O banco fica em %LOCALAPPDATA%\\TimeTrack (fora do Google Drive) para evitar
conflitos de sincronização e corrupção do arquivo enquanto ele está aberto.
"""
import os
import sqlite3
import threading
from pathlib import Path

_DEFAULT_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "TimeTrack"
DB_PATH = Path(os.environ.get("TIMETRACK_DB", _DEFAULT_DIR / "timetrack.db"))

_init_lock = threading.Lock()
_initialized = set()

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    start_ts  REAL NOT NULL,
    end_ts    REAL NOT NULL,
    process   TEXT NOT NULL,          -- ex.: excel.exe ('' quando ocioso)
    app_name  TEXT NOT NULL,          -- ex.: Microsoft Excel
    title     TEXT NOT NULL,          -- título da janela (ou '[privado]')
    category  TEXT NOT NULL,          -- classificação
    idle      INTEGER NOT NULL DEFAULT 0,
    manual    INTEGER NOT NULL DEFAULT 0  -- 1 = classificação corrigida à mão
);
CREATE INDEX IF NOT EXISTS ix_sessions_start ON sessions(start_ts);
CREATE INDEX IF NOT EXISTS ix_sessions_end   ON sessions(end_ts);

CREATE TABLE IF NOT EXISTS rules (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    priority   INTEGER NOT NULL DEFAULT 100,  -- menor número = avaliada antes
    field      TEXT NOT NULL CHECK (field IN ('process','title','any')),
    match_type TEXT NOT NULL CHECK (match_type IN ('contains','equals','regex')),
    pattern    TEXT NOT NULL,
    category   TEXT NOT NULL,
    hide_title INTEGER NOT NULL DEFAULT 0,    -- 1 = não grava o título (privacidade)
    active     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

DEFAULT_SETTINGS = {
    "paused": "0",
    "idle_threshold_s": "300",
    "poll_interval_s": "2",
    "default_category": "Outros",
}

# (prioridade, campo, tipo, padrão, categoria)
DEFAULT_RULES = [
    (10, "title", "contains", "G&A", "Gestão de G&A"),
    (10, "title", "contains", "Orçamento", "Orçamento empresarial"),
    (10, "title", "contains", "Sienge", "Financeiro"),
    (10, "title", "contains", "Conciliação", "Conciliações financeiras"),
    (10, "title", "regex", r"\bDIST\b|\bDVAP\b", "Controles intercompany"),
    (10, "title", "regex", r"\bPLF\b", "Desenvolvimento PLF"),
    (50, "process", "equals", "pbidesktop.exe", "Dados e indicadores"),
    (50, "process", "equals", "outlook.exe", "Comunicação"),
    (50, "process", "equals", "olk.exe", "Comunicação"),
    (50, "process", "equals", "ms-teams.exe", "Comunicação"),
    (50, "process", "equals", "teams.exe", "Comunicação"),
    (50, "process", "equals", "whatsapp.exe", "Comunicação"),
    (50, "process", "equals", "code.exe", "Desenvolvimento"),
    (50, "process", "equals", "codex.exe", "Desenvolvimento"),
    (50, "process", "equals", "claude.exe", "Desenvolvimento"),
    (50, "process", "equals", "windowsterminal.exe", "Desenvolvimento"),
    (50, "process", "equals", "excel.exe", "Planilhas"),
    (50, "process", "equals", "winword.exe", "Documentos"),
    (50, "process", "equals", "powerpnt.exe", "Apresentações"),
    (50, "process", "equals", "explorer.exe", "Administrativo"),
    (60, "process", "regex", r"^(chrome|msedge|firefox|brave|opera)\.exe$", "Navegação"),
]


def connect(path: Path | None = None) -> sqlite3.Connection:
    path = Path(path or DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    key = str(path)
    if key not in _initialized:
        with _init_lock:
            if key not in _initialized:
                _init(conn)
                _initialized.add(key)
    return conn


def _init(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    for k, v in DEFAULT_SETTINGS.items():
        conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (k, v))
    seeded = conn.execute("SELECT value FROM settings WHERE key='rules_seeded'").fetchone()
    if not seeded:
        conn.executemany(
            "INSERT INTO rules(priority, field, match_type, pattern, category) VALUES (?,?,?,?,?)",
            DEFAULT_RULES,
        )
        conn.execute("INSERT INTO settings(key, value) VALUES ('rules_seeded', '1')")
    conn.commit()


def get_settings(conn) -> dict:
    return {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}


def set_setting(conn, key: str, value) -> None:
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)),
    )
    conn.commit()


def get_rules(conn, only_active=False) -> list[dict]:
    sql = "SELECT * FROM rules"
    if only_active:
        sql += " WHERE active=1"
    sql += " ORDER BY priority, id"
    return [dict(r) for r in conn.execute(sql)]


def sessions_between(conn, start_ts: float, end_ts: float) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM sessions WHERE end_ts > ? AND start_ts < ? ORDER BY start_ts",
        (start_ts, end_ts),
    )
    return [dict(r) for r in rows]
