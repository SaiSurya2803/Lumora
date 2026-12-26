from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from ..db import get_all_settings


# Starting timetable requested by the user (27 Dec 2026 - 27 Jan 2027)
# Maps YYYY-MM-DD -> list of (subject_slug, block_type, label)
# Exam days keep rest blocks plus a light preview of the next subject.
STARTING_PLAN_RULES: list[tuple[str, str, str, str, str]] = [
    ("2026-12-27", "2026-12-29", "cd", "study", "Core study — Compiler Design"),
    ("2026-12-30", "2027-01-01", "daa", "study", "Core study — Design & Analysis of Algorithms"),
    ("2027-01-02", "2027-01-03", "cn", "study", "Core study — Computer Networks"),
    ("2027-01-04", "2027-01-04", "pe1", "study", "Core study — Professional Elective I"),
    ("2027-01-05", "2027-01-07", "se", "study", "Core study — Software Engineering"),
    ("2027-01-09", "2027-01-11", "ppl", "study", "Core study — Principles of Programming Languages"),
    ("2027-01-13", "2027-01-15", "ai", "study", "Core study — Essentials of Artificial Intelligence"),
    ("2027-01-16", "2027-01-16", "cd", "revision", "Revision — Compiler Design"),
    ("2027-01-17", "2027-01-17", "daa", "revision", "Revision — Design & Analysis of Algorithms"),
    ("2027-01-18", "2027-01-18", "ai", "revision", "Revision — Essentials of Artificial Intelligence"),
    ("2027-01-20", "2027-01-20", "cd", "final_revision", "Final revision for next day's exam (CD)"),
    ("2027-01-22", "2027-01-22", "daa", "final_revision", "Final revision for next day's exam (DAA)"),
    ("2027-01-24", "2027-01-24", "pe1", "final_revision", "Final revision for next day's exam (PE-I)"),
    ("2027-01-26", "2027-01-26", "cn", "final_revision", "Final revision for next day's exam (CN)"),
]


def parse_hhmm(value: str) -> int:
    """Parse 'HH:MM' into minutes since midnight [0, 1439]."""
    parts = value.strip().split(":")
    if len(parts) != 2:
        raise ValueError(f"Invalid HH:MM time: {value!r}")
    h, m = int(parts[0]), int(parts[1])
    if not (0 <= h <= 23 and 0 <= m <= 59):
        raise ValueError(f"Out of range HH:MM time: {value!r}")
    return h * 60 + m


def format_hhmm(minutes: int) -> str:
    m = minutes % 1440
    return f"{m // 60:02d}:{m % 60:02d}"


def minute_in_sleep(minute_of_day: int, sleep_start: int, sleep_end: int) -> bool:
    """Return True if a single minute [0..1439] falls inside the sleep interval [sleep_start, sleep_end)."""
    m = minute_of_day % 1440
    if sleep_start == sleep_end:
        return False
    if sleep_start < sleep_end:
        return sleep_start <= m < sleep_end
    # Overnight sleep window, e.g., 23:30 (1410) -> 07:00 (420)
    return m >= sleep_start or m < sleep_end


def overlaps_sleep(start_min: int, end_min: int, sleep_start: int, sleep_end: int) -> bool:
    """Return True if ANY minute in [start_min, end_min) overlaps the sleep window."""
    if end_min <= start_min:
        return True
    for m in range(start_min, end_min):
        if minute_in_sleep(m, sleep_start, sleep_end):
            return True
    return False


@dataclass(frozen=True)
class TimeSlot:
    start_min: int
    end_min: int
    break_end_min: int

    @property
    def start_time(self) -> str:
        return format_hhmm(self.start_min)

    @property
    def end_time(self) -> str:
        return format_hhmm(self.end_min)

    @property
    def break_end_time(self) -> str:
        return format_hhmm(self.break_end_min)


def available_slots_for_day(
    daily_study_hours: float,
    block_study_min: int = 50,
    block_break_min: int = 10,
    day_start: str = "09:00",
    sleep_start: str = "23:30",
    sleep_end: str = "07:00",
    max_blocks_override: int | None = None,
) -> list[TimeSlot]:
    """Generate consecutive 50m-study / 10m-break slots strictly outside the sleep window.

    Never returns a slot that touches sleep (neither study nor break).
    If day_start falls in sleep, advances to sleep_end.
    """
    ss = parse_hhmm(sleep_start)
    se = parse_hhmm(sleep_end)
    cursor = parse_hhmm(day_start)
    slot_len = block_study_min + block_break_min

    if max_blocks_override is not None:
        target_blocks = max(0, int(max_blocks_override))
    else:
        # 8 hours / day = 8 × (50m study + 10m break) = 8 × 60m blocks
        total_min = int(round(daily_study_hours * 60))
        target_blocks = max(1, total_min // slot_len)

    slots: list[TimeSlot] = []
    # Walk from cursor up to end of awake window (at most 1440 mins after start)
    scanned_end = 1440
    # Advance cursor out of sleep if needed
    while cursor < scanned_end and minute_in_sleep(cursor, ss, se):
        cursor += 1

    # Also allow picking up earlier post-wake slots if cursor starts late and we still need blocks
    def _collect(start_m: int, end_m: int) -> None:
        c = start_m
        while c + block_study_min <= end_m and len(slots) < target_blocks:
            study_end = c + block_study_min
            break_end = min(end_m, study_end + block_break_min)
            if not overlaps_sleep(c, break_end, ss, se):
                if all(not (c < s.break_end_min and break_end > s.start_min) for s in slots):
                    slots.append(TimeSlot(c, study_end, break_end))
                    c += slot_len
                    continue
            c += 10

    _collect(cursor, scanned_end)
    if len(slots) < target_blocks:
        # Try earlier awake window before day_start (still never over sleep!)
        _collect(0, cursor)

    slots.sort(key=lambda s: s.start_min)
    return slots


def _rule_for_date(d_str: str) -> tuple[str, str, str] | None:
    for start_s, end_s, slug, btype, label in STARTING_PLAN_RULES:
        if start_s <= d_str <= end_s:
            return slug, btype, label
    return None


def _load_subjects_sorted(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    return list(conn.execute("SELECT * FROM subjects ORDER BY exam_date ASC, id ASC").fetchall())


def _topics_by_subject(conn: sqlite3.Connection) -> dict[int, list[sqlite3.Row]]:
    rows = conn.execute(
        "SELECT * FROM topics ORDER BY subject_id ASC, priority DESC, id ASC"
    ).fetchall()
    out: dict[int, list[sqlite3.Row]] = {}
    for r in rows:
        out.setdefault(int(r["subject_id"]), []).append(r)
    return out


def _get_scheduler_prefs(conn: sqlite3.Connection) -> dict[str, Any]:
    s = get_all_settings(conn)
    return {
        "daily_study_hours": float(s.get("daily_study_hours", 8)),
        "block_study_min": int(s.get("block_study_min", 50)),
        "block_break_min": int(s.get("block_break_min", 10)),
        "day_start": str(s.get("day_start", "09:00")),
        "sleep_start": str(s.get("sleep_start", "23:30")),
        "sleep_end": str(s.get("sleep_end", "07:00")),
    }


def build_starting_timetable(
    conn: sqlite3.Connection,
    start_date_str: str = "2026-12-27",
    preserve_completed: bool = True,
) -> dict[str, Any]:
    """Generate the user's starting timetable from start_date through the final exam date.

    Preserves completed/in_progress/partial/missed blocks if preserve_completed=True.
    Never schedules over the configured sleep window.
    """
    prefs = _get_scheduler_prefs(conn)
    subjects = _load_subjects_sorted(conn)
    if not subjects:
        return {"created_blocks": 0, "dates_covered": 0}

    by_slug = {r["slug"]: r for r in subjects}
    exam_map: dict[str, list[sqlite3.Row]] = {}
    for subj in subjects:
        exam_map.setdefault(subj["exam_date"], []).append(subj)

    last_exam = max(date.fromisoformat(s["exam_date"]) for s in subjects)
    start_dt = date.fromisoformat(start_date_str)
    if start_dt > last_exam:
        return {"created_blocks": 0, "dates_covered": 0}

    topics_map = _topics_by_subject(conn)
    topic_cursors: dict[int, int] = {int(s["id"]): 0 for s in subjects}

    if preserve_completed:
        conn.execute(
            "DELETE FROM study_blocks WHERE plan_date >= ? AND status = 'planned'",
            (start_date_str,),
        )
    else:
        conn.execute("DELETE FROM study_blocks WHERE plan_date >= ?", (start_date_str,))

    def _next_topic(subject_id: int) -> sqlite3.Row | None:
        tlist = topics_map.get(subject_id, [])
        if not tlist:
            return None
        # Prefer not mastered topics first
        pending = [t for t in tlist if t["status"] != "mastered"]
        pool = pending if pending else tlist
        idx = topic_cursors.get(subject_id, 0) % len(pool)
        topic_cursors[subject_id] = idx + 1
        return pool[idx]

    def _next_subject_after(exam_date_str: str) -> sqlite3.Row | None:
        for s in subjects:
            if s["exam_date"] > exam_date_str:
                return s
        return None

    created = 0
    dates_covered = 0
    cur = start_dt
    while cur <= last_exam:
        d_str = cur.isoformat()
        dates_covered += 1
        existing_starts = {
            r["start_time"]
            for r in conn.execute(
                "SELECT start_time FROM study_blocks WHERE plan_date = ?", (d_str,)
            ).fetchall()
        }

        exams_today = exam_map.get(d_str, [])
        if exams_today:
            exam_subj = exams_today[0]
            # Exam day: rest, then a light preview of the next subject (max 2 blocks)
            slots = available_slots_for_day(
                daily_study_hours=prefs["daily_study_hours"],
                block_study_min=prefs["block_study_min"],
                block_break_min=prefs["block_break_min"],
                day_start=prefs["day_start"],
                sleep_start=prefs["sleep_start"],
                sleep_end=prefs["sleep_end"],
                max_blocks_override=3,
            )
            # First slot: Exam rest / recovery block (starting after midday if possible)
            rest_start = max(parse_hhmm("13:00"), parse_hhmm(prefs["sleep_end"]) + 60)
            if not overlaps_sleep(
                rest_start,
                rest_start + 60,
                parse_hhmm(prefs["sleep_start"]),
                parse_hhmm(prefs["sleep_end"]),
            ):
                rest_start_str = format_hhmm(rest_start)
                if rest_start_str not in existing_starts:
                    conn.execute(
                        """
                        INSERT INTO study_blocks
                            (plan_date, start_time, end_time, break_end_time, subject_id, topic_id,
                             block_type, title, planned_minutes, status, origin, reason)
                        VALUES (?, ?, ?, ?, ?, NULL, 'exam_rest', ?, 50, 'planned', 'seed', ?)
                        """,
                        (
                            d_str,
                            rest_start_str,
                            format_hhmm(rest_start + 50),
                            format_hhmm(rest_start + 60),
                            exam_subj["id"],
                            f"Exam Day Rest — {exam_subj['short_name']}",
                            f"Post-exam recovery after {exam_subj['name']}.",
                        ),
                    )
                    existing_starts.add(rest_start_str)
                    created += 1

            next_subj = _next_subject_after(d_str)
            if next_subj is not None:
                preview_start = max(parse_hhmm("17:00"), rest_start + 120)
                preview_slots = available_slots_for_day(
                    daily_study_hours=2,
                    block_study_min=prefs["block_study_min"],
                    block_break_min=prefs["block_break_min"],
                    day_start=format_hhmm(preview_start),
                    sleep_start=prefs["sleep_start"],
                    sleep_end=prefs["sleep_end"],
                    max_blocks_override=2,
                )
                for pslot in preview_slots:
                    if pslot.start_time in existing_starts:
                        continue
                    topic = _next_topic(int(next_subj["id"]))
                    t_title = (
                        f"Light Preview: {next_subj['short_name']} — {topic['name']}"
                        if topic
                        else f"Light Preview: {next_subj['short_name']} (scan ./materials/ for topics)"
                    )
                    conn.execute(
                        """
                        INSERT INTO study_blocks
                            (plan_date, start_time, end_time, break_end_time, subject_id, topic_id,
                             block_type, title, planned_minutes, status, origin, reason)
                        VALUES (?, ?, ?, ?, ?, ?, 'light_preview', ?, ?, 'planned', 'seed', ?)
                        """,
                        (
                            d_str,
                            pslot.start_time,
                            pslot.end_time,
                            pslot.break_end_time,
                            next_subj["id"],
                            topic["id"] if topic else None,
                            t_title,
                            prefs["block_study_min"],
                            f"Exam day rule: light preview for next exam ({next_subj['name']} on {next_subj['exam_date']}).",
                        ),
                    )
                    created += 1
            cur += timedelta(days=1)
            continue

        # Non-exam day: check starting timetable rule, else pick next upcoming exam's subject
        rule = _rule_for_date(d_str)
        target_subj: sqlite3.Row | None = None
        block_type = "study"
        reason = ""

        if rule is not None:
            slug, btype, label = rule
            target_subj = by_slug.get(slug)
            block_type = btype
            reason = label

        # If tomorrow is an exam day, enforce final revision for tomorrow's exam
        tomorrow_str = (cur + timedelta(days=1)).isoformat()
        if target_subj is None and tomorrow_str in exam_map:
            target_subj = exam_map[tomorrow_str][0]
            block_type = "final_revision"
            reason = f"Final revision for next day's exam ({target_subj['short_name']})."

        if target_subj is None:
            upcoming = [s for s in subjects if s["exam_date"] > d_str]
            if upcoming:
                target_subj = upcoming[0]
                block_type = "study"
                reason = f"Nearest upcoming exam ({target_subj['exam_date']})."

        if target_subj is not None:
            slots = available_slots_for_day(
                daily_study_hours=prefs["daily_study_hours"],
                block_study_min=prefs["block_study_min"],
                block_break_min=prefs["block_break_min"],
                day_start=prefs["day_start"],
                sleep_start=prefs["sleep_start"],
                sleep_end=prefs["sleep_end"],
            )
            for idx, slot in enumerate(slots):
                if slot.start_time in existing_starts:
                    continue
                topic = _next_topic(int(target_subj["id"]))
                if topic:
                    prefix = (
                        "Final Revision"
                        if block_type == "final_revision"
                        else "Revision"
                        if block_type == "revision"
                        else "Study"
                    )
                    title = f"{prefix}: {target_subj['short_name']} — {topic['name']}"
                else:
                    prefix = (
                        "Final Revision"
                        if block_type == "final_revision"
                        else "Revision"
                        if block_type == "revision"
                        else "Study Block"
                    )
                    title = f"{prefix}: {target_subj['short_name']} (Block {idx + 1})"

                conn.execute(
                    """
                    INSERT INTO study_blocks
                        (plan_date, start_time, end_time, break_end_time, subject_id, topic_id,
                         block_type, title, planned_minutes, status, origin, reason)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', 'seed', ?)
                    """,
                    (
                        d_str,
                        slot.start_time,
                        slot.end_time,
                        slot.break_end_time,
                        target_subj["id"],
                        topic["id"] if topic else None,
                        block_type,
                        title,
                        prefs["block_study_min"],
                        reason,
                    ),
                )
                created += 1

        cur += timedelta(days=1)

    return {"created_blocks": created, "dates_covered": dates_covered}


def compute_priority_weight(
    exam_date_str: str,
    ref_date_str: str,
    best_quiz_score: float | None,
    size_blocks: float,
    priority: int = 2,
) -> tuple[float, dict[str, float]]:
    """Compute adaptive scheduling weight: exam closeness × weak quiz score × topic size × user priority."""
    exam_dt = date.fromisoformat(exam_date_str)
    ref_dt = date.fromisoformat(ref_date_str)
    days_left = max(1, (exam_dt - ref_dt).days)
    exam_closeness = round(10.0 / days_left, 4)

    if best_quiz_score is None:
        weak_factor = 1.0
    elif best_quiz_score < 50:
        weak_factor = 1.7
    elif best_quiz_score < 80:
        weak_factor = 1.35
    else:
        weak_factor = 0.55

    size_factor = round(max(0.5, min(4.0, float(size_blocks))), 3)
    prio_factor = round(0.75 + 0.15 * max(1, min(5, int(priority))), 3)
    total = round(exam_closeness * weak_factor * size_factor * prio_factor, 4)
    return total, {
        "days_left": float(days_left),
        "exam_closeness": exam_closeness,
        "weak_quiz_factor": weak_factor,
        "size_factor": size_factor,
        "priority_factor": prio_factor,
    }


def replan_schedule(
    conn: sqlite3.Connection,
    from_date_str: str,
    trigger: str = "manual_replan",
) -> dict[str, Any]:
    """Adaptively redistribute missed/partial/remaining study work across remaining days.

    Weighting: exam closeness × weak quiz scores × topic size.
    Never schedules over sleep, never schedules past a subject's exam date,
    keeps completed blocks untouched, and preserves exam-day rest blocks.
    Detects overload when demand > available capacity before each exam and
    recommends concrete topics to deprioritise.
    """
    prefs = _get_scheduler_prefs(conn)
    block_min = prefs["block_study_min"]
    subjects = _load_subjects_sorted(conn)
    if not subjects:
        return {"summary": "No subjects found.", "changes": [], "overload": {"overloaded": False}}

    subj_by_id = {int(s["id"]): s for s in subjects}
    exam_dates_set = {s["exam_date"] for s in subjects}
    last_exam = max(date.fromisoformat(s["exam_date"]) for s in subjects)
    from_dt = date.fromisoformat(from_date_str)

    # 1. Inspect missed/partial blocks up to last_exam (carry-over work!)
    missed_rows = conn.execute(
        """
        SELECT * FROM study_blocks
        WHERE status IN ('missed', 'partial')
          AND block_type != 'exam_rest'
          AND subject_id IS NOT NULL
        ORDER BY plan_date ASC, start_time ASC
        """
    ).fetchall()

    # Keep track of existing planned blocks from from_date onwards (we'll rebuild them adaptively)
    prev_planned = conn.execute(
        """
        SELECT * FROM study_blocks
        WHERE plan_date >= ? AND status = 'planned' AND block_type != 'exam_rest'
        ORDER BY plan_date ASC, start_time ASC
        """,
        (from_date_str,),
    ).fetchall()

    # Compute carried-over minutes per (subject_id, topic_id)
    carryover_items: list[dict[str, Any]] = []
    carryover_keys: set[tuple[int, int | None]] = set()
    for row in missed_rows:
        sid = int(row["subject_id"])
        subj = subj_by_id.get(sid)
        if not subj or subj["exam_date"] < from_date_str:
            continue
        rem_min = max(0.0, float(row["planned_minutes"]) - float(row["actual_minutes"] or 0.0))
        if rem_min < 10:
            continue
        tid = int(row["topic_id"]) if row["topic_id"] is not None else None
        carryover_keys.add((sid, tid))
        carryover_items.append(
            {
                "subject_id": sid,
                "topic_id": tid,
                "source_date": row["plan_date"],
                "remaining_minutes": rem_min,
                "blocks_needed": max(1, int((rem_min + block_min - 1) // block_min)),
                "origin_status": row["status"],
                "title": row["title"],
                "block_type": row["block_type"],
            }
        )

    # 2. Build demand queue from:
    #    (a) carryover missed/partial work
    #    (b) previously planned future work (preserving total work baseline)
    #    (c) unscheduled topics that are not_started / studying
    demand: list[dict[str, Any]] = []
    topic_rows = conn.execute("SELECT * FROM topics").fetchall()
    topic_by_id = {int(t["id"]): t for t in topic_rows}

    # Count already-completed minutes per topic / subject
    completed_by_subj: dict[int, int] = {}
    for r in conn.execute(
        "SELECT subject_id, COUNT(*) AS c FROM study_blocks WHERE status = 'completed' AND subject_id IS NOT NULL GROUP BY subject_id"
    ).fetchall():
        completed_by_subj[int(r["subject_id"])] = int(r["c"])

    # Add carryover blocks first with detailed reason
    for item in carryover_items:
        subj = subj_by_id[item["subject_id"]]
        t = topic_by_id.get(item["topic_id"]) if item["topic_id"] else None
        score = float(t["best_quiz_score"]) if (t and t["best_quiz_score"] is not None) else None
        size = float(t["size_blocks"]) if t else 1.0
        prio = int(t["priority"]) if t else 3
        weight, factors = compute_priority_weight(
            subj["exam_date"], from_date_str, score, size, prio
        )
        # Boost missed/partial slightly so they get rescheduled promptly
        weight = round(weight * 1.25, 4)
        for _ in range(item["blocks_needed"]):
            demand.append(
                {
                    "subject_id": item["subject_id"],
                    "topic_id": item["topic_id"],
                    "block_type": item["block_type"] if item["block_type"] != "light_preview" else "study",
                    "weight": weight,
                    "factors": factors,
                    "is_carryover": True,
                    "from_date": item["source_date"],
                    "origin_status": item["origin_status"],
                    "title": item["title"],
                    "reason": (
                        f"Rescheduled {item['origin_status']} session from {item['source_date']} "
                        f"({int(round(item['remaining_minutes']))} min left; exam in {int(factors['days_left'])}d"
                        + (f", quiz {score:.0f}%" if score is not None else "")
                        + ")"
                    ),
                    "topic_name": t["name"] if t else None,
                    "best_quiz_score": score,
                    "size_blocks": size,
                }
            )

    # Track how many blocks are already covered in carryover per subject
    prev_count_by_subj: dict[int, int] = {}
    prev_dates_by_subj: dict[int, list[str]] = {}
    for p in prev_planned:
        if p["subject_id"] is None:
            continue
        sid = int(p["subject_id"])
        prev_count_by_subj[sid] = prev_count_by_subj.get(sid, 0) + 1
        prev_dates_by_subj.setdefault(sid, []).append(p["plan_date"])

    # Build remaining planned work from prev_planned, excluding mastered topics
    for p in prev_planned:
        if p["subject_id"] is None:
            continue
        sid = int(p["subject_id"])
        subj = subj_by_id.get(sid)
        if not subj or subj["exam_date"] < from_date_str:
            continue
        tid = int(p["topic_id"]) if p["topic_id"] is not None else None
        t = topic_by_id.get(tid) if tid else None
        if t and t["status"] == "mastered":
            continue
        score = float(t["best_quiz_score"]) if (t and t["best_quiz_score"] is not None) else None
        size = float(t["size_blocks"]) if t else 1.0
        prio = int(t["priority"]) if t else 2
        weight, factors = compute_priority_weight(
            subj["exam_date"], from_date_str, score, size, prio
        )
        # Preserve exam-day light preview separately
        if p["block_type"] == "light_preview":
            continue
        demand.append(
            {
                "subject_id": sid,
                "topic_id": tid,
                "block_type": p["block_type"],
                "weight": weight,
                "factors": factors,
                "is_carryover": False,
                "from_date": p["plan_date"],
                "origin_status": "planned",
                "title": p["title"],
                "reason": (
                    f"Weighted by exam in {int(factors['days_left'])}d "
                    f"(w={weight:.2f}, size={size:g}"
                    + (f", quiz {score:.0f}%" if score is not None else "")
                    + ")"
                ),
                "topic_name": t["name"] if t else None,
                "best_quiz_score": score,
                "size_blocks": size,
            }
        )

    # Sort demand strictly by earliest exam deadline first (EDF) combined with priority weight!
    # Also ensure newly imported topics (no planned or completed block yet) are scheduled!
    scheduled_topic_ids = {
        int(r["topic_id"])
        for r in conn.execute(
            "SELECT DISTINCT topic_id FROM study_blocks WHERE topic_id IS NOT NULL AND status IN ('completed', 'in_progress', 'planned')"
        ).fetchall()
    }
    for t in topic_rows:
        tid = int(t["id"])
        if tid in scheduled_topic_ids or t["status"] == "mastered":
            continue
        sid = int(t["subject_id"])
        subj = subj_by_id.get(sid)
        if not subj or subj["exam_date"] < from_date_str:
            continue
        if any(d["topic_id"] == tid for d in demand):
            continue
        score = float(t["best_quiz_score"]) if t["best_quiz_score"] is not None else None
        size = float(t["size_blocks"] or 1.0)
        blocks_needed = max(1, int(round(size)))
        weight, factors = compute_priority_weight(
            subj["exam_date"], from_date_str, score, size, int(t["priority"] or 2)
        )
        for bi in range(blocks_needed):
            suffix = f" ({bi + 1}/{blocks_needed})" if blocks_needed > 1 else ""
            demand.append(
                {
                    "subject_id": sid,
                    "topic_id": tid,
                    "block_type": "study",
                    "weight": weight,
                    "factors": factors,
                    "is_carryover": False,
                    "from_date": from_date_str,
                    "origin_status": "new_topic",
                    "title": f"Study: {subj['short_name']} — {t['name']}{suffix}",
                    "reason": (
                        f"Newly imported topic ({size:g} block(s); exam in {int(factors['days_left'])}d, "
                        f"w={weight:.2f})"
                    ),
                    "topic_name": t["name"],
                    "best_quiz_score": score,
                    "size_blocks": size,
                }
            )

    # Items whose exam is sooner MUST get slots before their exam date.
    demand.sort(
        key=lambda d: (
            subj_by_id[d["subject_id"]]["exam_date"],
            0 if d["is_carryover"] else (1 if d["origin_status"] == "new_topic" else 2),
            -d["weight"],
        )
    )

    # 3. Clear planned non-rest non-light-preview blocks >= from_date (keep completed/partial/missed/exam_rest/light_preview)
    conn.execute(
        """
        DELETE FROM study_blocks
        WHERE plan_date >= ?
          AND status = 'planned'
          AND block_type NOT IN ('exam_rest', 'light_preview')
        """,
        (from_date_str,),
    )

    # 4. Compute available slots per remaining non-exam date
    day_slots: dict[str, list[TimeSlot]] = {}
    cur = from_dt
    while cur <= last_exam:
        d_str = cur.isoformat()
        if d_str not in exam_dates_set:
            occupied = {
                r["start_time"]
                for r in conn.execute(
                    "SELECT start_time FROM study_blocks WHERE plan_date = ?", (d_str,)
                ).fetchall()
            }
            all_slots = available_slots_for_day(
                daily_study_hours=prefs["daily_study_hours"],
                block_study_min=prefs["block_study_min"],
                block_break_min=prefs["block_break_min"],
                day_start=prefs["day_start"],
                sleep_start=prefs["sleep_start"],
                sleep_end=prefs["sleep_end"],
            )
            day_slots[d_str] = [s for s in all_slots if s.start_time not in occupied]
        cur += timedelta(days=1)

    # 5. Assign demand items respecting:
    #    - Never on or after the subject's exam date
    #    - Prefer keeping final_revision on the day right before exam
    #    - Prioritize carryover items into earliest available slots before exam
    placed: list[dict[str, Any]] = []
    unplaced: list[dict[str, Any]] = []
    changes: list[dict[str, Any]] = []

    for item in demand:
        subj = subj_by_id[item["subject_id"]]
        exam_d = subj["exam_date"]
        candidate_dates = [d for d in sorted(day_slots.keys()) if d < exam_d and day_slots[d]]

        # Keep final revision on exam - 1 day if open
        exam_minus_1 = (date.fromisoformat(exam_d) - timedelta(days=1)).isoformat()
        chosen_date: str | None = None
        if item["block_type"] == "final_revision" and exam_minus_1 in candidate_dates:
            chosen_date = exam_minus_1
        elif item["from_date"] in candidate_dates and not item["is_carryover"]:
            chosen_date = item["from_date"]
        elif candidate_dates:
            # Put carryover or bumped items on the earliest open day before the exam
            chosen_date = candidate_dates[0]

        if chosen_date is None:
            unplaced.append(item)
            continue

        slot = day_slots[chosen_date].pop(0)
        conn.execute(
            """
            INSERT INTO study_blocks
                (plan_date, start_time, end_time, break_end_time, subject_id, topic_id,
                 block_type, title, planned_minutes, status, origin, reason)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', 'replanned', ?)
            """,
            (
                chosen_date,
                slot.start_time,
                slot.end_time,
                slot.break_end_time,
                item["subject_id"],
                item["topic_id"],
                item["block_type"],
                item["title"],
                block_min,
                item["reason"],
            ),
        )
        placed.append({**item, "new_date": chosen_date, "start_time": slot.start_time})
        if item["is_carryover"] or chosen_date != item["from_date"]:
            changes.append(
                {
                    "subject": subj["short_name"],
                    "subject_name": subj["name"],
                    "title": item["title"],
                    "from_date": item["from_date"],
                    "to_date": chosen_date,
                    "start_time": slot.start_time,
                    "kind": "carryover" if item["is_carryover"] else "shifted",
                    "reason": item["reason"],
                }
            )

    # 6. Overload detection & deprioritisation suggestions
    overloaded = len(unplaced) > 0
    deficit_by_subject: dict[str, int] = {}
    for u in unplaced:
        sn = subj_by_id[u["subject_id"]]["short_name"]
        deficit_by_subject[sn] = deficit_by_subject.get(sn, 0) + 1

    deprioritise_suggestions: list[dict[str, Any]] = []
    if overloaded:
        # Suggest lowest-weight unplaced or placed items (large size or already high quiz score or low priority)
        scored_candidates = sorted(
            unplaced + [p for p in placed if p.get("block_type") != "final_revision"],
            key=lambda x: (
                0 if (x.get("best_quiz_score") is not None and x["best_quiz_score"] >= 80) else 1,
                x["weight"],
                -float(x.get("size_blocks", 1.0)),
            ),
        )
        seen_titles: set[str] = set()
        for c in scored_candidates:
            key = f"{c['subject_id']}:{c['title']}"
            if key in seen_titles:
                continue
            seen_titles.add(key)
            s = subj_by_id[c["subject_id"]]
            why_parts = [f"weight {c['weight']:.2f}"]
            if c.get("best_quiz_score") is not None and c["best_quiz_score"] >= 80:
                why_parts.append(f"already scored {c['best_quiz_score']:.0f}% on quiz")
            else:
                why_parts.append(f"exam is {int(c['factors']['days_left'])} days away")
            deprioritise_suggestions.append(
                {
                    "subject": s["short_name"],
                    "title": c["title"],
                    "topic_id": c["topic_id"],
                    "reason": f"Lowest relative urgency ({', '.join(why_parts)}). Review summary/PYQs instead of full block.",
                }
            )
            if len(deprioritise_suggestions) >= 6:
                break

    total_deficit_hours = round((len(unplaced) * block_min) / 60.0, 2)
    if overloaded:
        summary = (
            f"Replanned {len(placed)} blocks ({len(carryover_items)} missed/partial carried over). "
            f"WARNING: {len(unplaced)} blocks ({total_deficit_hours}h) no longer fit before exams — see deprioritisation suggestions."
        )
    elif changes:
        summary = (
            f"Replanned {len(placed)} blocks: {len(carryover_items)} missed/partial sessions redistributed "
            f"and {len(changes)} schedule adjustments made (weighted by exam closeness, weak quiz scores, and topic size)."
        )
    else:
        summary = f"Schedule verified from {from_date_str}: {len(placed)} blocks fit cleanly outside sleep hours with no missed work to move."

    overload_obj = {
        "overloaded": overloaded,
        "unplaced_blocks": len(unplaced),
        "deficit_hours": total_deficit_hours,
        "deficit_by_subject": deficit_by_subject,
        "suggestions": deprioritise_suggestions,
    }

    conn.execute(
        """
        INSERT INTO replan_logs (trigger, summary, changes_json, overload_json)
        VALUES (?, ?, ?, ?)
        """,
        (trigger, summary, json.dumps(changes), json.dumps(overload_obj)),
    )

    return {
        "summary": summary,
        "carryover_count": len(carryover_items),
        "placed_count": len(placed),
        "changes": changes,
        "overload": overload_obj,
    }
