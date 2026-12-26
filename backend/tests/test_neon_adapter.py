from __future__ import annotations

from pathlib import Path

from app.db import translate_sqlite_sql_to_postgres


def test_translate_placeholders_and_string_literals():
    sql = "SELECT * FROM topics WHERE subject_id = ? AND name = 'What? Really?' AND status = ?"
    out, wants_id = translate_sqlite_sql_to_postgres(sql)
    assert out == "SELECT * FROM topics WHERE subject_id = %s AND name = 'What? Really?' AND status = %s"
    assert wants_id is False


def test_translate_insert_returning_id_and_datetime_now():
    sql = "INSERT INTO topics (subject_id, name, updated_at) VALUES (?, ?, datetime('now'))"
    out, wants_id = translate_sqlite_sql_to_postgres(sql)
    assert "VALUES (%s, %s, CURRENT_TIMESTAMP)" in out
    assert out.endswith("RETURNING id")
    assert wants_id is True


def test_translate_insert_or_ignore_and_pragma():
    pg_sql, wants_id = translate_sqlite_sql_to_postgres(
        "INSERT OR IGNORE INTO settings (key, value_json) VALUES (?, ?)"
    )
    assert pg_sql == "INSERT INTO settings (key, value_json) VALUES (%s, %s) ON CONFLICT DO NOTHING"
    assert wants_id is False

    pragma_sql, pragma_wants = translate_sqlite_sql_to_postgres("PRAGMA foreign_keys = ON;")
    assert pragma_sql == ""
    assert pragma_wants is False


def test_neon_schema_uses_pgvector_and_no_sqlite_only_syntax():
    schema_path = Path(__file__).resolve().parents[2] / "migrations" / "neon_schema.sql"
    ddl = schema_path.read_text(encoding="utf-8")
    assert "CREATE EXTENSION IF NOT EXISTS vector;" in ddl
    assert "embedding_vec vector(768)" in ddl
    assert "BIGSERIAL PRIMARY KEY" in ddl
    assert "AUTOINCREMENT" not in ddl.upper()
    assert "DATETIME('NOW')" not in ddl.upper()
    assert "PRAGMA" not in ddl.upper()
