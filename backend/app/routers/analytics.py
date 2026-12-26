from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ..db import get_conn
from ..services.progress import compute_readiness_score, compute_subject_progress
from ..services.tutor import build_weak_topic_report

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


def _time_bucket(hour: int) -> str:
    if 5 <= hour <= 11:
        return "Morning (05–11)"
    if 12 <= hour <= 16:
        return "Afternoon (12–16)"
    if 17 <= hour <= 20:
        return "Evening (17–20)"
    return "Night (21–04)"


@router.get("/overview")
def get_analytics_overview() -> dict[str, Any]:
    with get_conn() as conn:
        subjects_rows = conn.execute("SELECT * FROM subjects ORDER BY exam_date ASC, id ASC").fetchall()

        # Total study sessions
        tot_sess = conn.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(active_minutes), 0) AS mins FROM study_sessions"
        ).fetchone()
        total_study_hours = round(float(tot_sess["mins"] or 0.0) / 60.0, 2)
        total_sessions = int(tot_sess["n"] or 0)

        # Planned vs actual overall & per subject
        planned_vs_actual: list[dict[str, Any]] = []
        subject_readiness: list[dict[str, Any]] = []
        total_planned_min = 0.0
        total_actual_min = 0.0

        for s in subjects_rows:
            sid = int(s["id"])
            prog = compute_subject_progress(conn, sid)
            b_row = conn.execute(
                """
                SELECT COALESCE(SUM(planned_minutes), 0) AS pmin,
                       COALESCE(SUM(actual_minutes), 0) AS amin
                FROM study_blocks
                WHERE subject_id = ? AND block_type != 'exam_rest'
                """,
                (sid,),
            ).fetchone()
            pmin = float(b_row["pmin"] or 0.0)
            amin = max(float(b_row["amin"] or 0.0), float(prog["studied_minutes"]))
            total_planned_min += pmin
            total_actual_min += amin
            planned_vs_actual.append(
                {
                    "subject_id": sid,
                    "subject_short": s["short_name"],
                    "subject_name": s["name"],
                    "color": s["color"],
                    "planned_hours": round(pmin / 60.0, 2),
                    "actual_hours": round(amin / 60.0, 2),
                    "blocks_completed": prog["blocks_completed"],
                    "blocks_total": prog["blocks_total"],
                    "blocks_missed": prog["blocks_missed"],
                }
            )
            mastered_ratio = (
                prog["counts"]["mastered"] / prog["total_topics"] if prog["total_topics"] > 0 else 0.0
            )
            r = compute_readiness_score(
                prog["progress_pct"],
                prog["avg_quiz_accuracy"],
                prog["blocks_completed"],
                prog["blocks_total"],
                mastered_ratio,
            )
            subject_readiness.append(
                {
                    "subject_id": sid,
                    "subject_short": s["short_name"],
                    "subject_name": s["name"],
                    "exam_date": s["exam_date"],
                    "color": s["color"],
                    "quiz_count": prog["quiz_count"],
                    **r,
                }
            )

        # Daily study hours (round in Python — Postgres has no ROUND(double precision, integer))
        daily_raw = conn.execute(
            """
            SELECT substr(started_at, 1, 10) AS day, COALESCE(SUM(active_minutes), 0) AS mins
            FROM study_sessions
            GROUP BY substr(started_at, 1, 10)
            ORDER BY day ASC
            LIMIT 35
            """
        ).fetchall()
        daily_rows = [
            {"day": r["day"], "hours": round(float(r["mins"] or 0.0) / 60.0, 2)}
            for r in daily_raw
        ]

        # Quiz accuracy trend (measured only — empty list when no quizzes taken!)
        quiz_rows = conn.execute(
            """
            SELECT q.id, q.created_at, q.score_pct, q.correct_count, q.total_count, q.quiz_type,
                   s.short_name AS subject_short, t.name AS topic_name
            FROM quiz_attempts q
            JOIN subjects s ON s.id = q.subject_id
            LEFT JOIN topics t ON t.id = q.topic_id
            ORDER BY q.created_at ASC, q.id ASC
            """
        ).fetchall()
        overall_quiz_avg = (
            round(sum(float(r["score_pct"]) for r in quiz_rows) / len(quiz_rows), 1)
            if quiz_rows
            else None
        )

        # Best time of day (measured strictly from study_sessions!)
        bucket_map: dict[str, dict[str, float]] = {}
        for r in conn.execute("SELECT hour_of_day, active_minutes FROM study_sessions").fetchall():
            b = _time_bucket(int(r["hour_of_day"]))
            entry = bucket_map.setdefault(b, {"minutes": 0.0, "sessions": 0.0})
            entry["minutes"] += float(r["active_minutes"] or 0.0)
            entry["sessions"] += 1.0
        time_of_day = [
            {
                "bucket": k,
                "hours": round(v["minutes"] / 60.0, 2),
                "sessions": int(v["sessions"]),
            }
            for k, v in sorted(bucket_map.items(), key=lambda kv: -kv[1]["minutes"])
        ]
        best_time = time_of_day[0]["bucket"] if time_of_day else None

        weak_report = build_weak_topic_report(conn)

        # Media & focus summary
        vid_row = conn.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(unique_watched_sec), 0) AS sec FROM video_logs"
        ).fetchone()
        read_row = conn.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(active_seconds), 0) AS sec, COALESCE(SUM(tab_switches), 0) AS tabs FROM reading_sessions"
        ).fetchone()
        focus_row = conn.execute(
            "SELECT COUNT(*) AS n, AVG(estimate_pct) AS avg_est FROM focus_estimates"
        ).fetchone()

    return {
        "total_study_hours": total_study_hours,
        "total_sessions": total_sessions,
        "planned_hours_total": round(total_planned_min / 60.0, 2),
        "actual_hours_total": round(total_actual_min / 60.0, 2),
        "overall_quiz_accuracy": overall_quiz_avg,  # None if unmeasured!
        "total_quiz_attempts": len(quiz_rows),
        "best_time_of_day": best_time,  # None if no sessions logged!
        "time_of_day_breakdown": time_of_day,
        "daily_study_hours": daily_rows,
        "planned_vs_actual": planned_vs_actual,
        "quiz_trend": [dict(r) for r in quiz_rows],
        "weak_topics": weak_report["weak_topics"],
        "readiness_formula": "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence% (withheld when 0 quizzes taken)",
        "readiness_per_subject": subject_readiness,
        "media_summary": {
            "videos_logged": int(vid_row["n"] or 0),
            "unique_video_minutes": round(float(vid_row["sec"] or 0.0) / 60.0, 1),
            "reading_sessions": int(read_row["n"] or 0),
            "reading_active_minutes": round(float(read_row["sec"] or 0.0) / 60.0, 1),
            "reading_tab_switches": int(read_row["tabs"] or 0),
            "focus_estimate_sessions": int(focus_row["n"] or 0),
            "focus_estimate_avg_pct": round(float(focus_row["avg_est"]), 1) if (focus_row["n"] and focus_row["avg_est"] is not None) else None,
        },
    }
