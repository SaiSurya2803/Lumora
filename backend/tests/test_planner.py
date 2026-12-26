from __future__ import annotations

from pathlib import Path

import pytest

from app.db import get_conn, init_db, set_setting
from app.seed import seed_defaults
from app.services.planner import (
    available_slots_for_day,
    build_starting_timetable,
    overlaps_sleep,
    parse_hhmm,
    replan_schedule,
)


def _setup_db(tmp_path: Path) -> Path:
    db_file = tmp_path / "test.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
    return db_file


def test_never_schedules_over_overnight_sleep():
    slots = available_slots_for_day(
        daily_study_hours=10,
        block_study_min=50,
        block_break_min=10,
        day_start="21:00",
        sleep_start="23:30",
        sleep_end="07:00",
    )
    ss = parse_hhmm("23:30")
    se = parse_hhmm("07:00")
    assert len(slots) == 10
    for s in slots:
        assert not overlaps_sleep(s.start_min, s.break_end_min, ss, se), f"Slot overlapped sleep: {s}"


def test_starting_timetable_matches_requested_dates_and_exam_days(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        res = build_starting_timetable(conn, start_date_str="2026-12-27")
        assert res["created_blocks"] > 50

        def slugs_on(d: str) -> set[str]:
            rows = conn.execute(
                """
                SELECT s.slug, b.block_type FROM study_blocks b
                JOIN subjects s ON s.id = b.subject_id
                WHERE b.plan_date = ?
                """,
                (d,),
            ).fetchall()
            return {f"{r['slug']}:{r['block_type']}" for r in rows}

        # Requested core study dates
        assert slugs_on("2026-12-27") == {"cd:study"}
        assert slugs_on("2026-12-29") == {"cd:study"}
        assert slugs_on("2026-12-30") == {"daa:study"}
        assert slugs_on("2027-01-01") == {"daa:study"}
        assert slugs_on("2027-01-02") == {"cn:study"}
        assert slugs_on("2027-01-04") == {"pe1:study"}
        assert slugs_on("2027-01-05") == {"se:study"}
        assert slugs_on("2027-01-09") == {"ppl:study"}
        assert slugs_on("2027-01-13") == {"ai:study"}

        # Revision days
        assert slugs_on("2027-01-16") == {"cd:revision"}
        assert slugs_on("2027-01-17") == {"daa:revision"}
        assert slugs_on("2027-01-18") == {"ai:revision"}
        assert slugs_on("2027-01-20") == {"cd:final_revision"}
        assert slugs_on("2027-01-22") == {"daa:final_revision"}
        assert slugs_on("2027-01-24") == {"pe1:final_revision"}
        assert slugs_on("2027-01-26") == {"cn:final_revision"}

        # Exam day: rest + light preview of NEXT subject!
        se_exam_day = slugs_on("2027-01-08")
        assert "se:exam_rest" in se_exam_day
        assert "ppl:light_preview" in se_exam_day

        # Final exam day: rest only (no next exam)
        assert slugs_on("2027-01-27") == {"cn:exam_rest"}

        # Verify NO block ever overlaps sleep 23:30-07:00
        ss, se = parse_hhmm("23:30"), parse_hhmm("07:00")
        all_rows = conn.execute("SELECT start_time, break_end_time FROM study_blocks").fetchall()
        for r in all_rows:
            st = parse_hhmm(r["start_time"])
            en = parse_hhmm(r["break_end_time"])
            if en > st:
                assert not overlaps_sleep(st, en, ss, se), f"Block overlaps sleep: {dict(r)}"


def test_missed_day_replan_redistributes_and_logs_reasons(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        build_starting_timetable(conn, start_date_str="2026-12-27")
        # Mark all blocks on 2027-01-05 (SE) as missed
        conn.execute("UPDATE study_blocks SET status = 'missed' WHERE plan_date = '2027-01-05'")
        # Also mark one block on 2026-12-28 (CD) as partial with 20/50 mins done
        cd_blk = conn.execute(
            "SELECT id FROM study_blocks WHERE plan_date = '2026-12-28' LIMIT 1"
        ).fetchone()
        conn.execute(
            "UPDATE study_blocks SET status = 'partial', actual_minutes = 20 WHERE id = ?",
            (cd_blk["id"],),
        )

        # Now replan from 2027-01-06 — only 2 days remain before SE exam (Jan 8)!
        # With 8h/day = 16 slots available on Jan 6-7, plus 8 missed SE blocks -> OVERLOAD!
        res = replan_schedule(conn, from_date_str="2027-01-06", trigger="missed_day_test")
        assert res["carryover_count"] >= 9  # 8 SE missed + 1 CD partial
        assert len(res["changes"]) > 0
        assert res["overload"]["overloaded"] is True
        assert res["overload"]["deficit_by_subject"].get("SE", 0) > 0
        assert len(res["overload"]["suggestions"]) > 0
        assert "missed" in res["changes"][0]["reason"].lower() or "partial" in res["changes"][0]["reason"].lower()

        # Verify no SE study block was illegally placed ON or AFTER exam date 2027-01-08
        se_id = conn.execute("SELECT id FROM subjects WHERE slug = 'se'").fetchone()["id"]
        bad = conn.execute(
            """
            SELECT * FROM study_blocks
            WHERE subject_id = ? AND plan_date >= '2027-01-08'
              AND status = 'planned' AND block_type != 'exam_rest'
            """,
            (se_id,),
        ).fetchall()
        assert len(bad) == 0


def test_replan_keeps_exam_day_rest_and_respects_reduced_hours(tmp_path: Path):
    db = _setup_db(tmp_path)
    with get_conn(db) as conn:
        set_setting(conn, "daily_study_hours", 4)
        build_starting_timetable(conn, start_date_str="2026-12-27")
        conn.execute("UPDATE study_blocks SET status = 'missed' WHERE plan_date = '2026-12-27'")
        res = replan_schedule(conn, from_date_str="2026-12-28", trigger="reduced_hours")
        assert res["carryover_count"] == 4
        # Exam rest on Jan 8 must still exist!
        rest = conn.execute(
            "SELECT * FROM study_blocks WHERE plan_date = '2027-01-08' AND block_type = 'exam_rest'"
        ).fetchall()
        assert len(rest) == 1
