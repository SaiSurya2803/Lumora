from __future__ import annotations

import sqlite3
import time
from datetime import datetime, timezone
from typing import Any

from ..db import get_setting


def now_ms_utc() -> int:
    return int(time.time() * 1000)


def compute_elapsed_ms(row: sqlite3.Row | dict[str, Any], now_ms: int | None = None) -> int:
    acc = max(0, int(row["accumulated_ms"] or 0))
    if int(row["is_running"] or 0) and row["started_at_ms"] is not None:
        current = now_ms if now_ms is not None else now_ms_utc()
        delta = max(0, current - int(row["started_at_ms"]))
        return acc + delta
    return acc


def serialize_timer(conn: sqlite3.Connection, now_ms: int | None = None) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM timer_state WHERE id = 1").fetchone()
    if row is None:
        return {}
    current = now_ms if now_ms is not None else now_ms_utc()
    elapsed_ms = compute_elapsed_ms(row, current)
    target_ms = int(row["target_duration_ms"] or 3000000)
    remaining_ms = max(0, target_ms - elapsed_ms) if row["mode"] == "pomodoro" else None
    is_finished = bool(row["mode"] == "pomodoro" and elapsed_ms >= target_ms)
    return {
        "mode": row["mode"],
        "phase": row["phase"],
        "is_running": bool(row["is_running"]),
        "subject_id": row["subject_id"],
        "topic_id": row["topic_id"],
        "block_id": row["block_id"],
        "started_at_ms": row["started_at_ms"],
        "accumulated_ms": int(row["accumulated_ms"] or 0),
        "target_duration_ms": target_ms,
        "elapsed_ms": elapsed_ms,
        "remaining_ms": remaining_ms,
        "is_finished": is_finished,
        "server_now_ms": current,
    }


def apply_timer_action(
    conn: sqlite3.Connection,
    action: str,
    mode: str | None = None,
    phase: str | None = None,
    subject_id: int | None = None,
    topic_id: int | None = None,
    block_id: int | None = None,
    now_ms: int | None = None,
    notes: str = "",
    mark_block_status: str | None = None,
) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM timer_state WHERE id = 1").fetchone()
    current = now_ms if now_ms is not None else now_ms_utc()
    study_ms = int(get_setting(conn, "block_study_min", 50)) * 60 * 1000
    break_ms = int(get_setting(conn, "block_break_min", 10)) * 60 * 1000

    logged_session_id: int | None = None

    if action == "link":
        new_subj = subject_id if subject_id is not None else row["subject_id"]
        new_topic = topic_id
        new_block = block_id
        conn.execute(
            """
            UPDATE timer_state
            SET subject_id = ?, topic_id = ?, block_id = ?, updated_at = datetime('now')
            WHERE id = 1
            """,
            (new_subj, new_topic, new_block),
        )
    elif action == "start":
        if not int(row["is_running"]):
            new_subj = subject_id if subject_id is not None else row["subject_id"]
            new_topic = topic_id if topic_id is not None else row["topic_id"]
            new_block = block_id if block_id is not None else row["block_id"]
            conn.execute(
                """
                UPDATE timer_state
                SET is_running = 1, started_at_ms = ?, subject_id = ?, topic_id = ?, block_id = ?,
                    updated_at = datetime('now')
                WHERE id = 1
                """,
                (current, new_subj, new_topic, new_block),
            )
            if new_block is not None:
                conn.execute(
                    "UPDATE study_blocks SET status = 'in_progress', updated_at = datetime('now') WHERE id = ? AND status = 'planned'",
                    (new_block,),
                )
            if new_topic is not None:
                conn.execute(
                    "UPDATE topics SET status = 'studying', updated_at = datetime('now') WHERE id = ? AND status = 'not_started'",
                    (new_topic,),
                )
    elif action == "pause":
        if int(row["is_running"]):
            elapsed = compute_elapsed_ms(row, current)
            conn.execute(
                """
                UPDATE timer_state
                SET is_running = 0, started_at_ms = NULL, accumulated_ms = ?, updated_at = datetime('now')
                WHERE id = 1
                """,
                (elapsed,),
            )
    elif action == "reset":
        target = study_ms if row["phase"] == "study" else break_ms
        conn.execute(
            """
            UPDATE timer_state
            SET is_running = 0, started_at_ms = NULL, accumulated_ms = 0, target_duration_ms = ?,
                updated_at = datetime('now')
            WHERE id = 1
            """,
            (target,),
        )
    elif action == "switch_mode":
        new_mode = mode or ("stopwatch" if row["mode"] == "pomodoro" else "pomodoro")
        target = study_ms if row["phase"] == "study" else break_ms
        conn.execute(
            """
            UPDATE timer_state
            SET mode = ?, is_running = 0, started_at_ms = NULL, accumulated_ms = 0,
                target_duration_ms = ?, updated_at = datetime('now')
            WHERE id = 1
            """,
            (new_mode, target),
        )
    elif action == "switch_phase":
        new_phase = phase or ("break" if row["phase"] == "study" else "study")
        target = study_ms if new_phase == "study" else break_ms
        conn.execute(
            """
            UPDATE timer_state
            SET phase = ?, is_running = 0, started_at_ms = NULL, accumulated_ms = 0,
                target_duration_ms = ?, updated_at = datetime('now')
            WHERE id = 1
            """,
            (new_phase, target),
        )
    elif action == "complete_and_log":
        elapsed_ms = compute_elapsed_ms(row, current)
        duration_min = round(elapsed_ms / 60000.0, 2)
        if duration_min >= 0.1 and row["phase"] == "study":
            end_dt = datetime.fromtimestamp(current / 1000.0)
            start_dt = datetime.fromtimestamp(max(0, current - elapsed_ms) / 1000.0)
            cur = conn.execute(
                """
                INSERT INTO study_sessions
                    (subject_id, topic_id, block_id, mode, started_at, ended_at, duration_minutes, active_minutes, hour_of_day, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    row["subject_id"],
                    row["topic_id"],
                    row["block_id"],
                    row["mode"],
                    start_dt.isoformat(timespec="seconds"),
                    end_dt.isoformat(timespec="seconds"),
                    duration_min,
                    duration_min,
                    start_dt.hour,
                    notes,
                ),
            )
            logged_session_id = int(cur.lastrowid)

            if row["block_id"] is not None:
                blk = conn.execute("SELECT planned_minutes, actual_minutes FROM study_blocks WHERE id = ?", (row["block_id"],)).fetchone()
                if blk is not None:
                    new_actual = round(float(blk["actual_minutes"] or 0.0) + duration_min, 2)
                    planned = float(blk["planned_minutes"] or 50)
                    if mark_block_status:
                        new_status = mark_block_status
                    elif new_actual >= planned * 0.9:
                        new_status = "completed"
                    else:
                        new_status = "partial"
                    conn.execute(
                        "UPDATE study_blocks SET actual_minutes = ?, status = ?, updated_at = datetime('now') WHERE id = ?",
                        (new_actual, new_status, row["block_id"]),
                    )
            if row["topic_id"] is not None and duration_min >= 5:
                conn.execute(
                    """
                    UPDATE topics
                    SET status = CASE WHEN status = 'not_started' THEN 'studying' ELSE status END,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (row["topic_id"],),
                )

        # Reset timer and toggle Pomodoro phase
        next_phase = "break" if (row["mode"] == "pomodoro" and row["phase"] == "study") else "study"
        target = study_ms if next_phase == "study" else break_ms
        conn.execute(
            """
            UPDATE timer_state
            SET phase = ?, is_running = 0, started_at_ms = NULL, accumulated_ms = 0,
                target_duration_ms = ?, updated_at = datetime('now')
            WHERE id = 1
            """,
            (next_phase, target),
        )
    else:
        raise ValueError(f"Unknown timer action: {action}")

    state = serialize_timer(conn, current)
    state["logged_session_id"] = logged_session_id
    return state
