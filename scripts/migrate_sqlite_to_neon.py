"""One-command migration from local SQLite (`data/exampilot.db`) to Neon Postgres (`DATABASE_URL`).

Usage:
  1. Create a free project named `lumora` at https://neon.tech
  2. Set DATABASE_URL in `.env` (never commit `.env` to Git)
  3. Run:
       .\\.venv\\Scripts\\python.exe scripts\\migrate_sqlite_to_neon.py
"""

from __future__ import annotations

import os
import sqlite3
import sys
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(REPO_ROOT / ".env", override=False)

MIGRATION_TABLES = [
    "settings",
    "subjects",
    "topics",
    "materials",
    "material_pages",
    "study_blocks",
    "replan_logs",
    "timer_state",
    "study_sessions",
    "quiz_attempts",
    "reminders",
    "rag_chunks",
    "tutor_messages",
    "flashcards",
    "video_logs",
    "video_notes",
    "reading_sessions",
    "focus_estimates",
]


def main() -> int:
    db_url = (os.getenv("DATABASE_URL") or "").strip()
    if not db_url.startswith(("postgres://", "postgresql://")):
        print("ERROR: Set a valid Neon DATABASE_URL in .env before running this script.")
        return 1

    sqlite_path = Path(os.getenv("LUMORA_DB") or os.getenv("EXAM_PILOT_DB") or (REPO_ROOT / "data" / "exampilot.db"))
    if not sqlite_path.is_absolute():
        sqlite_path = (REPO_ROOT / sqlite_path).resolve()
    if not sqlite_path.exists():
        print(f"ERROR: Local SQLite file not found at {sqlite_path}")
        return 1

    schema_sql = (REPO_ROOT / "migrations" / "neon_schema.sql").read_text(encoding="utf-8")

    import psycopg

    sq = sqlite3.connect(str(sqlite_path))
    sq.row_factory = sqlite3.Row

    with psycopg.connect(db_url, autocommit=False) as pg:
        with pg.cursor() as cur:
            print("Applying migrations/neon_schema.sql ...")
            cur.execute(schema_sql)

            for tbl in MIGRATION_TABLES:
                rows = sq.execute(f"SELECT * FROM {tbl}").fetchall()
                if not rows:
                    print(f"  [skip] {tbl}: 0 rows")
                    continue
                cols = list(rows[0].keys())
                col_sql = ", ".join(cols)
                placeholders = ", ".join("%s" for _ in cols)
                values = [tuple(r[c] for c in cols) for r in rows]
                cur.executemany(
                    f"INSERT INTO {tbl} ({col_sql}) VALUES ({placeholders}) ON CONFLICT DO NOTHING",
                    values,
                )
                if "id" in cols:
                    cur.execute(
                        f"SELECT setval(pg_get_serial_sequence('{tbl}', 'id'), COALESCE((SELECT MAX(id) FROM {tbl}), 1), true)"
                    )
                print(f"  [OK] {tbl}: {len(rows)} row(s)")
        pg.commit()

    sq.close()
    print("DONE: Local SQLite data migrated to Neon Postgres cleanly.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
