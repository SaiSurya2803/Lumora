from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.db import get_conn, init_db, is_integrity_error, translate_sqlite_sql_to_postgres
from app.main import app
from app.seed import seed_defaults
from app.services.hardware import check_ollama_status
from app.services.llm import GeminiProvider, LLMUnavailableError, OllamaProvider
from app.services.materials import scan_subject_materials
from app.services.tutor import _extract_json_block, _safe_page_num


def _make_temp_env(tmp_path: Path):
    db_file = tmp_path / "test.db"
    mat_dir = tmp_path / "materials"
    mat_dir.mkdir(parents=True, exist_ok=True)
    return db_file, mat_dir


def test_percent_escaping_only_when_placeholders_exist():
    sql_no_params, _ = translate_sqlite_sql_to_postgres("SELECT '100%' AS pct")
    assert sql_no_params == "SELECT '100%' AS pct"

    sql_with_params, _ = translate_sqlite_sql_to_postgres("SELECT * FROM topics WHERE name LIKE '%foo%' AND subject_id = ?")
    assert "LIKE '%foo%'" in sql_with_params
    assert "subject_id = %s" in sql_with_params

    sql_mod_param, _ = translate_sqlite_sql_to_postgres("SELECT id % 2 FROM topics WHERE subject_id = ?")
    assert "id %% 2" in sql_mod_param


def test_is_integrity_error_recognizes_postgres_exception_names():
    class UniqueViolation(Exception):
        pass

    assert is_integrity_error(UniqueViolation("duplicate key")) is True
    assert is_integrity_error(ValueError("unrelated")) is False


def test_vercel_skips_stale_material_pruning(tmp_path: Path):
    db_file, mat_dir = _make_temp_env(tmp_path)
    init_db(db_file)
    with patch.dict(os.environ, {"LUMORA_DB": str(db_file), "LUMORA_MATERIALS": str(mat_dir), "VERCEL": "1"}):
        with get_conn(db_file) as conn:
            seed_defaults(conn)
            subj = conn.execute("SELECT id, folder_name FROM subjects WHERE slug = 'se'").fetchone()
            folder = mat_dir / subj["folder_name"]
            folder.mkdir(parents=True, exist_ok=True)

            # First upload / import indexed into DB
            f1 = folder / "unit1.txt"
            f1.write_text("Software Engineering Unit 1 SDLC Waterfall model.", encoding="utf-8")
            scan_subject_materials(conn, int(subj["id"]), enable_ocr=False)
            assert conn.execute("SELECT COUNT(*) AS c FROM materials WHERE subject_id = ?", (subj["id"],)).fetchone()["c"] == 1

            # Simulate fresh Vercel cold-start container: f1 is gone from /tmp, only f2 exists
            f1.unlink()
            f2 = folder / "unit2.txt"
            f2.write_text("Software Engineering Unit 2 Agile Scrum model.", encoding="utf-8")
            scan_subject_materials(conn, int(subj["id"]), enable_ocr=False)

            rows = conn.execute("SELECT filename FROM materials WHERE subject_id = ? ORDER BY filename", (subj["id"],)).fetchall()
            assert [r["filename"] for r in rows] == ["unit1.txt", "unit2.txt"]


def test_vercel_skips_localhost_ollama_probes():
    with patch.dict(os.environ, {"VERCEL": "1"}):
        status = check_ollama_status()
        assert status["cli_installed"] is False
        assert status["running"] is False
        assert status["pulled_models"] == []
        assert OllamaProvider().is_available() is False
        try:
            OllamaProvider().generate("sys", "usr")
            assert False, "Expected LLMUnavailableError"
        except LLMUnavailableError as exc:
            assert "cloud deployments" in str(exc).lower()


def test_gemini_error_includes_safe_message_and_redacts_key():
    fake_key = "SUPER_SECRET_KEY_12345"
    mock_resp = httpx.Response(
        status_code=400,
        json={"error": {"message": f"Invalid request with key {fake_key}"}},
    )
    with patch("httpx.Client.post", return_value=mock_resp):
        prov = GeminiProvider(api_key=fake_key, model="gemini-3.8-flash")
        try:
            prov.generate("sys", "usr")
            assert False, "Expected LLMUnavailableError"
        except LLMUnavailableError as exc:
            msg = str(exc)
            assert "HTTP 400" in msg
            assert fake_key not in msg
            assert "[redacted]" in msg


def test_tutor_json_and_page_num_guards():
    try:
        _extract_json_block("not json at all")
        assert False, "Expected ValueError"
    except ValueError:
        pass
    assert _safe_page_num("p.4", 1) == 4
    assert _safe_page_num("N/A", 2) == 2
    assert _safe_page_num(0, 3) == 1


def test_analytics_duplicate_topic_and_import_roundtrip(tmp_path: Path):
    db_file, mat_dir = _make_temp_env(tmp_path)
    with patch.dict(os.environ, {"LUMORA_DB": str(db_file), "LUMORA_MATERIALS": str(mat_dir), "DB_BACKEND": "sqlite"}):
        init_db(db_file)
        with get_conn(db_file) as conn:
            seed_defaults(conn)
            conn.execute(
                """
                INSERT INTO study_sessions (subject_id, mode, started_at, ended_at, duration_minutes, active_minutes, hour_of_day)
                VALUES (1, 'pomodoro', '2026-12-27T09:00:00', '2026-12-27T09:50:00', 50, 50, 9)
                """
            )

        client = TestClient(app)

        # Analytics daily_study_hours computed cleanly in Python
        r_ana = client.get("/api/analytics/overview")
        assert r_ana.status_code == 200
        daily = r_ana.json()["daily_study_hours"]
        assert daily == [{"day": "2026-12-27", "hours": 0.83}]

        # Duplicate topic create & rename both return 409
        t1 = client.post("/api/topics", json={"subject_id": 1, "name": "Alpha"})
        assert t1.status_code == 200
        t1_id = t1.json()["id"]
        assert client.post("/api/topics", json={"subject_id": 1, "name": "Alpha"}).status_code == 409

        t2 = client.post("/api/topics", json={"subject_id": 1, "name": "Beta"})
        assert t2.status_code == 200
        t2_id = t2.json()["id"]
        assert client.put(f"/api/topics/{t2_id}", json={"name": "Alpha"}).status_code == 409

        # Export -> Import roundtrip preserves rows and child-first deletion
        exp = client.get("/api/export")
        assert exp.status_code == 200
        r_imp = client.post("/api/import", json=exp.json())
        assert r_imp.status_code == 200
        assert r_imp.json()["ok"] is True

        # Missing reading session ID returns 404 instead of 500
        r_read = client.post("/api/tracking/reading", json={"id": 999999, "total_pages": 5})
        assert r_read.status_code == 404

        # Invalid column name in import rejected cleanly
        bad_imp = client.post("/api/import", json={"tables": {"topics": [{"id; DROP TABLE topics": 1}]}})
        assert bad_imp.status_code == 400

        # Ensure temp topic still exists cleanly
        assert client.delete(f"/api/topics/{t1_id}").status_code == 200
