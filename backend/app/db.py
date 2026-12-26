from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Sequence

from .config import config

NEON_SCHEMA_PATH = Path(__file__).resolve().parent / "neon_schema.sql"
if not NEON_SCHEMA_PATH.exists():
    NEON_SCHEMA_PATH = config.repo_root / "migrations" / "neon_schema.sql"

_INSERT_OR_IGNORE_RE = re.compile(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+", re.IGNORECASE)
_INSERT_INTO_RE = re.compile(r"^\s*INSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_]*)\b", re.IGNORECASE)
_NO_ID_TABLES = {"settings", "timer_state"}


def translate_sqlite_sql_to_postgres(sql: str) -> tuple[str, bool]:
    """Translate portable SQLite queries used across Lumora to valid Postgres SQL.

    Handles:
      - `?` placeholders outside single-quoted string literals -> `%s`
      - `datetime('now')` -> `CURRENT_TIMESTAMP`
      - `INSERT OR IGNORE INTO ...` -> `INSERT INTO ... ON CONFLICT DO NOTHING`
      - Auto-appending `RETURNING id` for plain INSERT statements so `lastrowid` works.
    """
    raw = sql.strip()
    if raw.upper().startswith("PRAGMA "):
        return "", False

    is_insert_or_ignore = bool(_INSERT_OR_IGNORE_RE.match(raw))
    if is_insert_or_ignore:
        raw = _INSERT_OR_IGNORE_RE.sub("INSERT INTO ", raw, count=1)

    # Replace SQLite datetime('now')
    raw = re.sub(r"datetime\(\s*'now'\s*\)", "CURRENT_TIMESTAMP", raw, flags=re.IGNORECASE)

    # First scan whether any `?` placeholder exists outside single-quoted strings.
    in_sq = False
    has_placeholders = False
    k = 0
    while k < len(raw):
        ch = raw[k]
        if ch == "'":
            if in_sq and k + 1 < len(raw) and raw[k + 1] == "'":
                k += 2
                continue
            in_sq = not in_sq
        elif ch == "?" and not in_sq:
            has_placeholders = True
            break
        k += 1

    # Single-pass replacement: `?` -> `%s`, and literal `%` -> `%%` only when placeholders exist
    # (psycopg3 leaves `%%` raw when params=None).
    out: list[str] = []
    in_sq = False
    i = 0
    while i < len(raw):
        ch = raw[i]
        if ch == "'":
            out.append(ch)
            if in_sq and i + 1 < len(raw) and raw[i + 1] == "'":
                out.append("'")
                i += 2
                continue
            in_sq = not in_sq
            i += 1
            continue
        if ch == "?" and not in_sq:
            out.append("%s")
        elif ch == "%" and not in_sq and has_placeholders:
            out.append("%%")
        else:
            out.append(ch)
        i += 1
    translated = "".join(out).rstrip(";")

    if is_insert_or_ignore and "ON CONFLICT" not in translated.upper():
        translated += " ON CONFLICT DO NOTHING"

    wants_id = False
    m_ins = _INSERT_INTO_RE.match(translated)
    if (
        m_ins
        and m_ins.group(1).lower() not in _NO_ID_TABLES
        and "RETURNING " not in translated.upper()
        and not is_insert_or_ignore
    ):
        translated += " RETURNING id"
        wants_id = True

    return translated, wants_id


class _PgCursorWrapper:
    def __init__(self, cur: Any, lastrowid: int | None = None):
        self._cur = cur
        self.lastrowid = lastrowid

    @property
    def rowcount(self) -> int:
        return int(getattr(self._cur, "rowcount", 0) or 0)

    def fetchone(self) -> dict[str, Any] | None:
        return self._cur.fetchone()

    def fetchall(self) -> list[dict[str, Any]]:
        return self._cur.fetchall()


class PostgresConnectionWrapper:
    """Thin compatibility wrapper making psycopg3 match Lumora's sqlite3 call sites."""

    def __init__(self, pg_conn: Any):
        self._conn = pg_conn

    def execute(self, sql: str, params: Sequence[Any] = ()) -> _PgCursorWrapper:
        translated, wants_id = translate_sqlite_sql_to_postgres(sql)
        if not translated:
            return _PgCursorWrapper(self._conn.cursor(), None)
        cur = self._conn.cursor()
        cur.execute(translated, tuple(params) if params else None)
        last_id: int | None = None
        if wants_id:
            row = cur.fetchone()
            if row and "id" in row:
                last_id = int(row["id"])
        return _PgCursorWrapper(cur, last_id)

    def executemany(self, sql: str, seq_of_params: Sequence[Sequence[Any]]) -> None:
        translated, _ = translate_sqlite_sql_to_postgres(sql)
        if not translated:
            return
        # Remove trailing RETURNING id for executemany
        translated = re.sub(r"\s+RETURNING\s+id\s*$", "", translated, flags=re.IGNORECASE)
        with self._conn.cursor() as cur:
            cur.executemany(translated, [tuple(p) for p in seq_of_params])

    def executescript(self, script: str) -> None:
        with self._conn.cursor() as cur:
            cur.execute(script)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    short_name TEXT NOT NULL,
    exam_date TEXT NOT NULL,
    folder_name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#6366f1',
    is_elective INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'General',
    size_blocks REAL NOT NULL DEFAULT 1.0,
    status TEXT NOT NULL DEFAULT 'not_started'
        CHECK (status IN ('not_started', 'studying', 'studied', 'mastered')),
    best_quiz_score REAL,
    priority INTEGER NOT NULL DEFAULT 2,
    source_file TEXT,
    source_page INTEGER,
    user_edited INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(subject_id, name)
);

CREATE TABLE IF NOT EXISTS materials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    page_count INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    mtime REAL NOT NULL DEFAULT 0,
    extracted_text_len INTEGER NOT NULL DEFAULT 0,
    ocr_used INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'indexed',
    error_message TEXT,
    indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS material_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL,
    text TEXT NOT NULL,
    ocr_used INTEGER NOT NULL DEFAULT 0,
    UNIQUE(material_id, page_num)
);

CREATE TABLE IF NOT EXISTS study_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    break_end_time TEXT NOT NULL,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    block_type TEXT NOT NULL DEFAULT 'study'
        CHECK (block_type IN ('study', 'revision', 'final_revision', 'exam_rest', 'light_preview')),
    title TEXT NOT NULL,
    planned_minutes INTEGER NOT NULL DEFAULT 50,
    actual_minutes REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'in_progress', 'completed', 'partial', 'missed', 'skipped')),
    origin TEXT NOT NULL DEFAULT 'seed'
        CHECK (origin IN ('seed', 'replanned', 'manual')),
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_study_blocks_date ON study_blocks(plan_date);
CREATE INDEX IF NOT EXISTS idx_study_blocks_subject ON study_blocks(subject_id);
CREATE INDEX IF NOT EXISTS idx_topics_subject ON topics(subject_id);
CREATE INDEX IF NOT EXISTS idx_material_pages_subject ON material_pages(subject_id);

CREATE TABLE IF NOT EXISTS replan_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    trigger TEXT NOT NULL,
    summary TEXT NOT NULL,
    changes_json TEXT NOT NULL DEFAULT '[]',
    overload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS timer_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'pomodoro' CHECK (mode IN ('pomodoro', 'stopwatch')),
    phase TEXT NOT NULL DEFAULT 'study' CHECK (phase IN ('study', 'break')),
    is_running INTEGER NOT NULL DEFAULT 0,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    block_id INTEGER REFERENCES study_blocks(id) ON DELETE SET NULL,
    started_at_ms INTEGER,
    accumulated_ms INTEGER NOT NULL DEFAULT 0,
    target_duration_ms INTEGER NOT NULL DEFAULT 3000000,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    block_id INTEGER REFERENCES study_blocks(id) ON DELETE SET NULL,
    mode TEXT NOT NULL DEFAULT 'pomodoro',
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_minutes REAL NOT NULL,
    active_minutes REAL NOT NULL,
    hour_of_day INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    quiz_type TEXT NOT NULL DEFAULT 'quiz',
    score_pct REAL NOT NULL,
    correct_count INTEGER NOT NULL,
    total_count INTEGER NOT NULL,
    questions_json TEXT NOT NULL DEFAULT '[]',
    answers_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    remind_at TEXT NOT NULL,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    fired INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rag_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL,
    page_num INTEGER NOT NULL,
    chunk_idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    embed_model TEXT NOT NULL,
    embedding_blob BLOB,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_rag_chunks_subject ON rag_chunks(subject_id);

CREATE TABLE IF NOT EXISTS tutor_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    mode TEXT NOT NULL DEFAULT 'chat',
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    verification_json TEXT NOT NULL DEFAULT '{}',
    provider_used TEXT,
    fallback_used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS flashcards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    source_file TEXT,
    source_page INTEGER,
    ease_factor REAL NOT NULL DEFAULT 2.5,
    interval_days INTEGER NOT NULL DEFAULT 0,
    repetitions INTEGER NOT NULL DEFAULT 0,
    due_date TEXT NOT NULL,
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_flashcards_due ON flashcards(subject_id, due_date);

CREATE TABLE IF NOT EXISTS video_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('local', 'youtube')),
    source_ref TEXT NOT NULL,
    title TEXT NOT NULL,
    duration_sec REAL NOT NULL DEFAULT 0,
    segments_json TEXT NOT NULL DEFAULT '[]',
    unique_watched_sec REAL NOT NULL DEFAULT 0,
    playback_speed REAL NOT NULL DEFAULT 1.0,
    pause_count INTEGER NOT NULL DEFAULT 0,
    rewind_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS video_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_log_id INTEGER NOT NULL REFERENCES video_logs(id) ON DELETE CASCADE,
    timestamp_sec REAL NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reading_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL,
    total_pages INTEGER NOT NULL DEFAULT 0,
    pages_covered_json TEXT NOT NULL DEFAULT '[]',
    time_per_page_json TEXT NOT NULL DEFAULT '{}',
    active_seconds REAL NOT NULL DEFAULT 0,
    idle_seconds REAL NOT NULL DEFAULT 0,
    tab_switches INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS focus_estimates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
    samples_total INTEGER NOT NULL DEFAULT 0,
    face_present_samples INTEGER NOT NULL DEFAULT 0,
    looking_away_samples INTEGER NOT NULL DEFAULT 0,
    eyes_closed_samples INTEGER NOT NULL DEFAULT 0,
    estimate_pct REAL,
    duration_sec REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


def _use_postgres(db_path: Path | None = None) -> bool:
    # Explicit db_path argument always targets local SQLite (used in isolated unit tests).
    if db_path is not None:
        return False
    return config.db_backend == "postgres" and bool(config.database_url)


def _connect_sqlite(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or config.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def _connect_postgres() -> PostgresConnectionWrapper:
    import psycopg
    from psycopg.rows import dict_row

    pg = psycopg.connect(config.database_url, row_factory=dict_row, autocommit=False)
    return PostgresConnectionWrapper(pg)


@contextmanager
def get_conn(db_path: Path | None = None) -> Iterator[Any]:
    conn: Any = _connect_postgres() if _use_postgres(db_path) else _connect_sqlite(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> None:
    if _use_postgres(db_path):
        ddl = NEON_SCHEMA_PATH.read_text(encoding="utf-8")
        with get_conn(None) as conn:
            conn.executescript(ddl)
            conn.execute(
                """
                INSERT INTO timer_state (id, mode, phase, is_running, accumulated_ms, target_duration_ms)
                VALUES (1, 'pomodoro', 'study', 0, 0, 3000000)
                ON CONFLICT (id) DO NOTHING
                """
            )
        return

    with get_conn(db_path) as conn:
        conn.executescript(SCHEMA_SQL)
        conn.execute(
            """
            INSERT OR IGNORE INTO timer_state (id, mode, phase, is_running, accumulated_ms, target_duration_ms)
            VALUES (1, 'pomodoro', 'study', 0, 0, 3000000)
            """
        )


def active_db_info() -> dict[str, Any]:
    """Return safe, non-secret DB backend metadata (never leaks DATABASE_URL or password)."""
    if _use_postgres(None):
        from urllib.parse import urlparse

        host = urlparse(config.database_url).hostname or "neon-postgres"
        return {
            "backend": "neon_postgres",
            "label": "Neon Postgres",
            "host": host,
            "url_configured": True,
        }
    return {
        "backend": "sqlite",
        "label": "Local SQLite (offline)",
        "host": config.db_path.name,
        "url_configured": bool(config.database_url),
    }


def get_setting(conn: sqlite3.Connection, key: str, default: Any = None) -> Any:
    row = conn.execute("SELECT value_json FROM settings WHERE key = ?", (key,)).fetchone()
    if row is None:
        return default
    return json.loads(row["value_json"])


def set_setting(conn: sqlite3.Connection, key: str, value: Any) -> None:
    conn.execute(
        """
        INSERT INTO settings (key, value_json, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = datetime('now')
        """,
        (key, json.dumps(value)),
    )


def is_integrity_error(exc: Exception) -> bool:
    """Return True for SQLite or Postgres UNIQUE/FK/CHECK constraint violations."""
    if isinstance(exc, sqlite3.IntegrityError):
        return True
    return type(exc).__name__ in {
        "IntegrityError",
        "UniqueViolation",
        "ForeignKeyViolation",
        "CheckViolation",
        "NotNullViolation",
    }


def is_postgres_conn(conn: Any) -> bool:
    return isinstance(conn, PostgresConnectionWrapper)


def get_all_settings(conn: sqlite3.Connection) -> dict[str, Any]:
    rows = conn.execute("SELECT key, value_json FROM settings").fetchall()
    return {r["key"]: json.loads(r["value_json"]) for r in rows}
