from __future__ import annotations

import sqlite3
from typing import Any


MASTERY_MIN_QUIZ_SCORE = 80.0


def enforce_status_change(
    conn: sqlite3.Connection,
    topic_id: int,
    new_status: str,
) -> dict[str, Any]:
    """Validate task state transition.

    Rule: 'mastered' strictly requires best_quiz_score >= 80.
    """
    row = conn.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
    if row is None:
        raise KeyError(f"Topic {topic_id} not found")

    if new_status == "mastered":
        best = row["best_quiz_score"]
        if best is None or float(best) < MASTERY_MIN_QUIZ_SCORE:
            current_str = "no quiz recorded yet" if best is None else f"{float(best):.1f}%"
            raise ValueError(
                f"Cannot mark '{row['name']}' as mastered: requires a quiz score of "
                f"{MASTERY_MIN_QUIZ_SCORE:.0f}% or higher (current: {current_str})."
            )

    conn.execute(
        "UPDATE topics SET status = ?, updated_at = datetime('now') WHERE id = ?",
        (new_status, topic_id),
    )
    updated = conn.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
    return dict(updated)


def record_quiz_result(
    conn: sqlite3.Connection,
    subject_id: int,
    topic_id: int | None,
    quiz_type: str,
    correct_count: int,
    total_count: int,
    questions_json: str = "[]",
    answers_json: str = "[]",
) -> dict[str, Any]:
    if total_count <= 0:
        raise ValueError("total_count must be > 0")
    correct_count = max(0, min(correct_count, total_count))
    score_pct = round((correct_count / total_count) * 100.0, 2)

    cur = conn.execute(
        """
        INSERT INTO quiz_attempts
            (subject_id, topic_id, quiz_type, score_pct, correct_count, total_count, questions_json, answers_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (subject_id, topic_id, quiz_type, score_pct, correct_count, total_count, questions_json, answers_json),
    )
    attempt_id = int(cur.lastrowid)

    promoted_to_mastered = False
    if topic_id is not None:
        t = conn.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
        if t is not None:
            prev_best = float(t["best_quiz_score"]) if t["best_quiz_score"] is not None else -1.0
            new_best = max(prev_best, score_pct)
            new_status = t["status"]
            if score_pct >= MASTERY_MIN_QUIZ_SCORE:
                new_status = "mastered"
                promoted_to_mastered = True
            elif t["status"] == "not_started":
                new_status = "studying"
            conn.execute(
                """
                UPDATE topics
                SET best_quiz_score = ?, status = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (new_best, new_status, topic_id),
            )

    return {
        "attempt_id": attempt_id,
        "score_pct": score_pct,
        "correct_count": correct_count,
        "total_count": total_count,
        "promoted_to_mastered": promoted_to_mastered,
    }


def compute_subject_progress(conn: sqlite3.Connection, subject_id: int) -> dict[str, Any]:
    """Compute honest progress stats per subject without inventing accuracy when unmeasured."""
    rows = conn.execute(
        "SELECT status, best_quiz_score, size_blocks FROM topics WHERE subject_id = ?",
        (subject_id,),
    ).fetchall()
    counts = {"not_started": 0, "studying": 0, "studied": 0, "mastered": 0}
    total_weight = 0.0
    weighted_done = 0.0

    stage_weight = {
        "not_started": 0.0,
        "studying": 0.35,
        "studied": 0.75,
        "mastered": 1.0,
    }

    for r in rows:
        st = r["status"]
        if st in counts:
            counts[st] += 1
        sz = max(0.25, float(r["size_blocks"] or 1.0))
        total_weight += sz
        weighted_done += sz * stage_weight.get(st, 0.0)

    total_topics = len(rows)
    progress_pct = round((weighted_done / total_weight) * 100.0, 1) if total_weight > 0 else 0.0

    q_row = conn.execute(
        """
        SELECT COUNT(*) AS n, AVG(score_pct) AS avg_score
        FROM quiz_attempts
        WHERE subject_id = ?
        """,
        (subject_id,),
    ).fetchone()
    quiz_count = int(q_row["n"]) if q_row else 0
    avg_quiz_accuracy = round(float(q_row["avg_score"]), 1) if (quiz_count > 0 and q_row["avg_score"] is not None) else None

    s_row = conn.execute(
        "SELECT COALESCE(SUM(active_minutes), 0) AS mins FROM study_sessions WHERE subject_id = ?",
        (subject_id,),
    ).fetchone()
    studied_minutes = round(float(s_row["mins"] or 0.0), 1)

    b_row = conn.execute(
        """
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
               SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) AS missed,
               SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partial
        FROM study_blocks
        WHERE subject_id = ? AND block_type != 'exam_rest'
        """,
        (subject_id,),
    ).fetchone()

    m_row = conn.execute(
        "SELECT COUNT(*) AS n FROM materials WHERE subject_id = ? AND status = 'indexed'",
        (subject_id,),
    ).fetchone()

    return {
        "total_topics": total_topics,
        "counts": counts,
        "progress_pct": progress_pct,
        "quiz_count": quiz_count,
        "avg_quiz_accuracy": avg_quiz_accuracy,  # None when unmeasured!
        "studied_minutes": studied_minutes,
        "blocks_total": int(b_row["total"] or 0) if b_row else 0,
        "blocks_completed": int(b_row["done"] or 0) if b_row else 0,
        "blocks_missed": int(b_row["missed"] or 0) if b_row else 0,
        "blocks_partial": int(b_row["partial"] or 0) if b_row else 0,
        "material_count": int(m_row["n"] or 0) if m_row else 0,
    }


def compute_readiness_score(
    progress_pct: float,
    avg_quiz_accuracy: float | None,
    blocks_completed: int,
    blocks_total: int,
    mastered_ratio: float,
) -> dict[str, Any]:
    """Compute subject readiness score with explicit formula and measured-only components.

    Formula:
      When quiz data exists:
        Readiness = 0.40 * Progress% + 0.35 * AvgQuizAccuracy% + 0.15 * Mastered% + 0.10 * BlockAdherence%
      When NO quiz has been taken yet:
        AvgQuizAccuracy is NOT invented. Readiness shows None (unmeasured) until at least 1 quiz is taken,
        plus a separate study_completion_score = 0.80 * Progress% + 0.20 * BlockAdherence%.
    """
    adherence_pct = round((blocks_completed / blocks_total) * 100.0, 1) if blocks_total > 0 else 0.0
    mastered_pct = round(mastered_ratio * 100.0, 1)
    if avg_quiz_accuracy is None:
        return {
            "score": None,
            "formula": "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence% (requires ≥1 quiz attempt)",
            "components": {
                "progress_pct": round(progress_pct, 1),
                "quiz_accuracy_pct": None,
                "mastered_pct": mastered_pct,
                "adherence_pct": adherence_pct,
            },
            "note": "No quiz taken yet — readiness score is withheld rather than fabricating quiz accuracy.",
        }
    score = (
        0.40 * progress_pct
        + 0.35 * avg_quiz_accuracy
        + 0.15 * mastered_pct
        + 0.10 * adherence_pct
    )
    return {
        "score": round(max(0.0, min(100.0, score)), 1),
        "formula": "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence%",
        "components": {
            "progress_pct": round(progress_pct, 1),
            "quiz_accuracy_pct": round(avg_quiz_accuracy, 1),
            "mastered_pct": mastered_pct,
            "adherence_pct": adherence_pct,
        },
        "note": None,
    }
