from __future__ import annotations

from pathlib import Path

import pytest

from app.db import get_conn, init_db
from app.seed import seed_defaults
from app.services.progress import (
    compute_readiness_score,
    compute_subject_progress,
    enforce_status_change,
    record_quiz_result,
)
from app.services.timer import apply_timer_action, serialize_timer


def _setup_db(tmp_path: Path) -> Path:
    db_file = tmp_path / "test_tp.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
    return db_file


def test_timer_survives_refresh_and_logs_session(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'cd'").fetchone()["id"]
        cur = conn.execute(
            "INSERT INTO topics (subject_id, name, unit) VALUES (?, 'Lexical Analysis', 'Unit 1')",
            (subj_id,),
        )
        topic_id = int(cur.lastrowid)

        t0 = 1_700_000_000_000
        st = apply_timer_action(conn, "start", subject_id=subj_id, topic_id=topic_id, now_ms=t0)
        assert st["is_running"] is True

        # Simulate page refresh 12 minutes later (720,000 ms)
        refreshed = serialize_timer(conn, now_ms=t0 + 720_000)
        assert refreshed["is_running"] is True
        assert refreshed["elapsed_ms"] == 720_000
        assert refreshed["remaining_ms"] == 3_000_000 - 720_000

        # Pause at 12m, resume at 20m, finish at 28m -> total 20m
        apply_timer_action(conn, "pause", now_ms=t0 + 720_000)
        apply_timer_action(conn, "start", now_ms=t0 + 1_200_000)
        done = apply_timer_action(conn, "complete_and_log", now_ms=t0 + 1_680_000, notes="Read NFA->DFA")
        assert done["logged_session_id"] is not None
        assert done["phase"] == "break"

        sess = conn.execute("SELECT * FROM study_sessions WHERE id = ?", (done["logged_session_id"],)).fetchone()
        assert abs(float(sess["duration_minutes"]) - 20.0) < 0.05


def test_mastered_requires_80_percent_quiz(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'se'").fetchone()["id"]
        cur = conn.execute(
            "INSERT INTO topics (subject_id, name, unit) VALUES (?, 'SDLC Models', 'Unit 1')",
            (subj_id,),
        )
        topic_id = int(cur.lastrowid)

        # No quiz yet -> blocked!
        with pytest.raises(ValueError, match="80%"):
            enforce_status_change(conn, topic_id, "mastered")

        # 75% quiz -> still blocked!
        q1 = record_quiz_result(conn, subj_id, topic_id, "quiz", 3, 4)
        assert q1["score_pct"] == 75.0
        assert q1["promoted_to_mastered"] is False
        with pytest.raises(ValueError, match="80%"):
            enforce_status_change(conn, topic_id, "mastered")

        # 80% quiz -> allowed and auto-promoted!
        q2 = record_quiz_result(conn, subj_id, topic_id, "quiz", 4, 5)
        assert q2["score_pct"] == 80.0
        assert q2["promoted_to_mastered"] is True
        row = enforce_status_change(conn, topic_id, "mastered")
        assert row["status"] == "mastered"


def test_no_fabricated_accuracy_when_zero_quizzes(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'cn'").fetchone()["id"]
        conn.execute(
            "INSERT INTO topics (subject_id, name, unit, status) VALUES (?, 'OSI Model', 'Unit 1', 'studied')",
            (subj_id,),
        )
        prog = compute_subject_progress(conn, subj_id)
        assert prog["quiz_count"] == 0
        assert prog["avg_quiz_accuracy"] is None
        assert prog["progress_pct"] == 75.0

        readiness = compute_readiness_score(prog["progress_pct"], prog["avg_quiz_accuracy"], 0, 4, 0.0)
        assert readiness["score"] is None
        assert "no quiz" in readiness["note"].lower()
