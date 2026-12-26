from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, datetime
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from ..config import config
from ..db import (
    active_db_info,
    get_all_settings,
    get_conn,
    is_integrity_error,
    is_postgres_conn,
    set_setting,
)
from ..models import (
    QuizScoreRecord,
    ReminderCreate,
    ReplanRequest,
    SettingsUpdate,
    StudyBlockCreate,
    StudyBlockUpdate,
    SubjectUpdate,
    TimerAction,
    TopicCreate,
    TopicUpdate,
)
from ..services.importer import (
    analyze_and_plan_subject,
    download_drive_link,
    ensure_subject,
    parse_drive_url,
    save_uploaded_file_or_zip,
)
from ..services.materials import scan_all_materials, scan_subject_materials
from ..services.planner import (
    build_starting_timetable,
    format_hhmm,
    minute_in_sleep,
    overlaps_sleep,
    parse_hhmm,
    replan_schedule,
)
from ..services.progress import (
    compute_readiness_score,
    compute_subject_progress,
    enforce_status_change,
    record_quiz_result,
)
from ..services.timer import apply_timer_action, serialize_timer

router = APIRouter(prefix="/api", tags=["core"])


def _row_dict(r: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(r) if r is not None else None


def _default_today() -> str:
    return date.today().isoformat()


@router.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "app": "Lumora",
        "gemini_configured": bool(config.gemini_api_key),
        "kimi_configured": bool(config.kimi_api_key),
        "database": active_db_info(),
        "today": _default_today(),
    }


@router.get("/settings")
def get_settings() -> dict[str, Any]:
    with get_conn() as conn:
        s = get_all_settings(conn)
    # Never return API keys or DATABASE_URL; only report safe status metadata.
    s["gemini_key_configured"] = bool(config.gemini_api_key)
    s["gemini_model"] = config.gemini_model
    s["kimi_key_configured"] = bool(config.kimi_api_key)
    s["kimi_model"] = config.kimi_model
    s["ollama_base_url"] = config.ollama_base_url
    s["database"] = active_db_info()
    return s


@router.put("/settings")
def update_settings(payload: SettingsUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        data = payload.model_dump(exclude_none=True, exclude={"rebuild_schedule"})
        # Validate HH:MM times
        for tkey in ("day_start", "sleep_start", "sleep_end"):
            if tkey in data:
                try:
                    parse_hhmm(data[tkey])
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail=str(exc))

        for k, v in data.items():
            set_setting(conn, k, v)

        # Keep timer target updated if pomodoro duration changed while stopped
        if "block_study_min" in data or "block_break_min" in data:
            trow = conn.execute("SELECT is_running, phase, accumulated_ms FROM timer_state WHERE id = 1").fetchone()
            if trow and not int(trow["is_running"]) and int(trow["accumulated_ms"]) == 0:
                all_s = get_all_settings(conn)
                mins = int(all_s.get("block_study_min", 50)) if trow["phase"] == "study" else int(all_s.get("block_break_min", 10))
                conn.execute("UPDATE timer_state SET target_duration_ms = ? WHERE id = 1", (mins * 60 * 1000,))

        rebuilt = None
        if payload.rebuild_schedule:
            rebuilt = build_starting_timetable(conn, start_date_str=max("2026-12-27", _default_today()), preserve_completed=True)

        out = get_all_settings(conn)
        out["gemini_key_configured"] = bool(config.gemini_api_key)
        out["gemini_model"] = config.gemini_model
        out["kimi_key_configured"] = bool(config.kimi_api_key)
        out["kimi_model"] = config.kimi_model
        out["ollama_base_url"] = config.ollama_base_url
        out["database"] = active_db_info()
        if rebuilt is not None:
            out["rebuilt"] = rebuilt
        return out


@router.get("/dashboard")
def get_dashboard(today: str | None = Query(default=None)) -> dict[str, Any]:
    ref_date = today or _default_today()
    ref_dt = date.fromisoformat(ref_date)

    with get_conn() as conn:
        subjects_rows = conn.execute("SELECT * FROM subjects ORDER BY exam_date ASC, id ASC").fetchall()
        subjects = []
        missing_materials = []
        for s in subjects_rows:
            prog = compute_subject_progress(conn, int(s["id"]))
            exam_dt = date.fromisoformat(s["exam_date"])
            days_left = (exam_dt - ref_dt).days
            mastered_ratio = (
                prog["counts"]["mastered"] / prog["total_topics"] if prog["total_topics"] > 0 else 0.0
            )
            readiness = compute_readiness_score(
                prog["progress_pct"],
                prog["avg_quiz_accuracy"],
                prog["blocks_completed"],
                prog["blocks_total"],
                mastered_ratio,
            )
            mat_exists = prog["material_count"] > 0
            if not mat_exists:
                missing_materials.append(s["name"])
            subjects.append(
                {
                    **dict(s),
                    "days_left": days_left,
                    "progress": prog,
                    "readiness": readiness,
                    "has_materials": mat_exists,
                }
            )

        today_blocks = [
            dict(r)
            for r in conn.execute(
                """
                SELECT b.*, s.short_name AS subject_short, s.name AS subject_name, s.color AS subject_color,
                       t.name AS topic_name, t.status AS topic_status, t.best_quiz_score AS topic_best_score
                FROM study_blocks b
                LEFT JOIN subjects s ON s.id = b.subject_id
                LEFT JOIN topics t ON t.id = b.topic_id
                WHERE b.plan_date = ?
                ORDER BY b.start_time ASC
                """,
                (ref_date,),
            ).fetchall()
        ]

        # If today (e.g. 26 Dec) has no blocks yet, also surface the next scheduled day!
        next_plan_date = None
        if not today_blocks:
            row_next = conn.execute(
                "SELECT MIN(plan_date) AS d FROM study_blocks WHERE plan_date > ?",
                (ref_date,),
            ).fetchone()
            if row_next and row_next["d"]:
                next_plan_date = row_next["d"]
                today_blocks = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT b.*, s.short_name AS subject_short, s.name AS subject_name, s.color AS subject_color,
                               t.name AS topic_name, t.status AS topic_status, t.best_quiz_score AS topic_best_score
                        FROM study_blocks b
                        LEFT JOIN subjects s ON s.id = b.subject_id
                        LEFT JOIN topics t ON t.id = b.topic_id
                        WHERE b.plan_date = ?
                        ORDER BY b.start_time ASC
                        """,
                        (next_plan_date,),
                    ).fetchall()
                ]

        latest_replan = conn.execute(
            "SELECT * FROM replan_logs ORDER BY id DESC LIMIT 1"
        ).fetchone()
        replan_info = None
        if latest_replan:
            replan_info = {
                "id": latest_replan["id"],
                "created_at": latest_replan["created_at"],
                "trigger": latest_replan["trigger"],
                "summary": latest_replan["summary"],
                "changes": json.loads(latest_replan["changes_json"]),
                "overload": json.loads(latest_replan["overload_json"]),
            }

        overdue_missed = conn.execute(
            "SELECT COUNT(*) AS c FROM study_blocks WHERE status IN ('missed', 'partial')"
        ).fetchone()["c"]

        timer = serialize_timer(conn)
        settings = get_all_settings(conn)

    return {
        "today": ref_date,
        "schedule_display_date": next_plan_date or ref_date,
        "showing_upcoming_day": next_plan_date is not None,
        "subjects": subjects,
        "today_blocks": today_blocks,
        "overdue_missed_count": int(overdue_missed or 0),
        "missing_materials": missing_materials,
        "latest_replan": replan_info,
        "timer": timer,
        "sleep_window": {
            "start": settings.get("sleep_start", "23:30"),
            "end": settings.get("sleep_end", "07:00"),
            "daily_study_hours": settings.get("daily_study_hours", 8),
        },
    }


class SubjectCreatePayload(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    short_name: str | None = None
    exam_date: str


class DriveImportPayload(BaseModel):
    url: str = Field(min_length=10, max_length=1000)
    subject_id: int | None = None
    new_subject_name: str | None = None
    new_short_name: str | None = None
    new_exam_date: str | None = None
    enable_ocr: bool = True
    auto_plan: bool = True


@router.get("/subjects")
def list_subjects() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM subjects ORDER BY exam_date ASC, id ASC").fetchall()
        out = []
        for s in rows:
            prog = compute_subject_progress(conn, int(s["id"]))
            out.append({**dict(s), "progress": prog})
        return out


@router.post("/subjects")
def create_subject(payload: SubjectCreatePayload) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            row = ensure_subject(
                conn,
                subject_id=None,
                new_subject_name=payload.name,
                new_short_name=payload.short_name,
                new_exam_date=payload.exam_date,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        (config.materials_dir / row["folder_name"]).mkdir(parents=True, exist_ok=True)
        return dict(row)


@router.delete("/subjects/{subject_id}")
def delete_subject(subject_id: int) -> dict[str, Any]:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM subjects WHERE id = ?", (subject_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Subject not found")
        return {"deleted": subject_id}


@router.put("/subjects/{subject_id}")
def update_subject(subject_id: int, payload: SubjectUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Subject not found")
        updates = payload.model_dump(exclude_none=True)
        if "exam_date" in updates:
            try:
                date.fromisoformat(updates["exam_date"])
            except ValueError:
                raise HTTPException(status_code=400, detail="exam_date must be YYYY-MM-DD")
        if updates:
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(
                f"UPDATE subjects SET {cols}, updated_at = datetime('now') WHERE id = ?",
                (*updates.values(), subject_id),
            )
        updated = conn.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,)).fetchone()
        return dict(updated)


@router.get("/topics")
def list_topics(subject_id: int | None = Query(default=None)) -> list[dict[str, Any]]:
    with get_conn() as conn:
        if subject_id is not None:
            rows = conn.execute(
                """
                SELECT t.*, s.short_name AS subject_short, s.color AS subject_color
                FROM topics t JOIN subjects s ON s.id = t.subject_id
                WHERE t.subject_id = ?
                ORDER BY t.unit ASC, t.priority DESC, t.id ASC
                """,
                (subject_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT t.*, s.short_name AS subject_short, s.color AS subject_color
                FROM topics t JOIN subjects s ON s.id = t.subject_id
                ORDER BY s.exam_date ASC, t.unit ASC, t.priority DESC, t.id ASC
                """
            ).fetchall()
        return [dict(r) for r in rows]


@router.post("/topics")
def create_topic(payload: TopicCreate) -> dict[str, Any]:
    with get_conn() as conn:
        subj = conn.execute("SELECT id FROM subjects WHERE id = ?", (payload.subject_id,)).fetchone()
        if not subj:
            raise HTTPException(status_code=404, detail="Subject not found")
        try:
            cur = conn.execute(
                """
                INSERT INTO topics (subject_id, name, unit, size_blocks, priority, notes, user_edited)
                VALUES (?, ?, ?, ?, ?, ?, 1)
                """,
                (
                    payload.subject_id,
                    payload.name.strip(),
                    payload.unit.strip() or "General",
                    payload.size_blocks,
                    payload.priority,
                    payload.notes,
                ),
            )
        except Exception as exc:
            if is_integrity_error(exc):
                raise HTTPException(status_code=409, detail="Topic with this name already exists in this subject.")
            raise
        row = conn.execute("SELECT * FROM topics WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return dict(row)


@router.put("/topics/{topic_id}")
def update_topic(topic_id: int, payload: TopicUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Topic not found")

        if payload.status is not None:
            try:
                enforce_status_change(conn, topic_id, payload.status)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

        updates = payload.model_dump(exclude_none=True, exclude={"status"})
        if updates:
            updates["user_edited"] = 1
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            try:
                conn.execute(
                    f"UPDATE topics SET {cols}, updated_at = datetime('now') WHERE id = ?",
                    (*updates.values(), topic_id),
                )
            except Exception as exc:
                if is_integrity_error(exc):
                    raise HTTPException(status_code=409, detail="Topic with this name already exists in this subject.")
                raise
        row = conn.execute("SELECT * FROM topics WHERE id = ?", (topic_id,)).fetchone()
        return dict(row)


@router.delete("/topics/{topic_id}")
def delete_topic(topic_id: int) -> dict[str, Any]:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM topics WHERE id = ?", (topic_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Topic not found")
        return {"deleted": topic_id}


@router.post("/quizzes/record")
def record_quiz(payload: QuizScoreRecord) -> dict[str, Any]:
    with get_conn() as conn:
        return record_quiz_result(
            conn,
            payload.subject_id,
            payload.topic_id,
            payload.quiz_type,
            payload.correct_count,
            payload.total_count,
        )


@router.get("/plan")
def get_plan(
    start_date: str | None = Query(default=None),
    end_date: str | None = Query(default=None),
) -> dict[str, Any]:
    with get_conn() as conn:
        query = """
            SELECT b.*, s.short_name AS subject_short, s.name AS subject_name, s.color AS subject_color,
                   s.exam_date AS subject_exam_date, t.name AS topic_name, t.status AS topic_status
            FROM study_blocks b
            LEFT JOIN subjects s ON s.id = b.subject_id
            LEFT JOIN topics t ON t.id = b.topic_id
            WHERE 1=1
        """
        params: list[Any] = []
        if start_date:
            query += " AND b.plan_date >= ?"
            params.append(start_date)
        if end_date:
            query += " AND b.plan_date <= ?"
            params.append(end_date)
        query += " ORDER BY b.plan_date ASC, b.start_time ASC"
        blocks = [dict(r) for r in conn.execute(query, params).fetchall()]

        logs = []
        for r in conn.execute("SELECT * FROM replan_logs ORDER BY id DESC LIMIT 10").fetchall():
            logs.append(
                {
                    "id": r["id"],
                    "created_at": r["created_at"],
                    "trigger": r["trigger"],
                    "summary": r["summary"],
                    "changes": json.loads(r["changes_json"]),
                    "overload": json.loads(r["overload_json"]),
                }
            )
    return {"blocks": blocks, "replan_logs": logs}


@router.post("/plan/blocks")
def create_block(payload: StudyBlockCreate) -> dict[str, Any]:
    with get_conn() as conn:
        s = get_all_settings(conn)
        ss = parse_hhmm(str(s.get("sleep_start", "23:30")))
        se = parse_hhmm(str(s.get("sleep_end", "07:00")))
        st = parse_hhmm(payload.start_time)
        en = parse_hhmm(payload.end_time)
        if payload.block_type != "exam_rest" and overlaps_sleep(st, en, ss, se):
            raise HTTPException(
                status_code=400,
                detail=f"Cannot schedule over your sleep window ({s.get('sleep_start', '23:30')}–{s.get('sleep_end', '07:00')}).",
            )
        break_end = format_hhmm(en + int(s.get("block_break_min", 10)))
        cur = conn.execute(
            """
            INSERT INTO study_blocks
                (plan_date, start_time, end_time, break_end_time, subject_id, topic_id,
                 block_type, title, planned_minutes, status, origin, reason)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', 'manual', ?)
            """,
            (
                payload.plan_date,
                payload.start_time,
                payload.end_time,
                break_end,
                payload.subject_id,
                payload.topic_id,
                payload.block_type,
                payload.title,
                payload.planned_minutes,
                payload.reason,
            ),
        )
        row = conn.execute("SELECT * FROM study_blocks WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return dict(row)


@router.put("/plan/blocks/{block_id}")
def update_block(block_id: int, payload: StudyBlockUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        existing = conn.execute("SELECT * FROM study_blocks WHERE id = ?", (block_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Study block not found")
        updates = payload.model_dump(exclude_none=True)
        if updates:
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(
                f"UPDATE study_blocks SET {cols}, updated_at = datetime('now') WHERE id = ?",
                (*updates.values(), block_id),
            )
        # If marked completed and linked to a topic currently not_started/studying, advance to studied (never auto-mastered!)
        if payload.status == "completed" and existing["topic_id"] is not None:
            conn.execute(
                """
                UPDATE topics
                SET status = CASE WHEN status IN ('not_started', 'studying') THEN 'studied' ELSE status END,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (existing["topic_id"],),
            )
        # Auto-replan hook if user marks a session missed or partial? Return flag so UI shows replan button or triggers it.
        updated = conn.execute("SELECT * FROM study_blocks WHERE id = ?", (block_id,)).fetchone()
        return dict(updated)


@router.post("/plan/replan")
def trigger_replan(payload: ReplanRequest) -> dict[str, Any]:
    from_date = payload.from_date or max("2026-12-27", _default_today())
    with get_conn() as conn:
        return replan_schedule(conn, from_date_str=from_date, trigger=payload.trigger)


@router.post("/plan/reset-starting")
def reset_starting_timetable() -> dict[str, Any]:
    with get_conn() as conn:
        res = build_starting_timetable(conn, start_date_str="2026-12-27", preserve_completed=False)
        conn.execute("DELETE FROM replan_logs")
        return {"ok": True, **res}


@router.get("/timer")
def get_timer() -> dict[str, Any]:
    with get_conn() as conn:
        return serialize_timer(conn)


@router.post("/timer")
def timer_action(payload: TimerAction) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return apply_timer_action(
                conn,
                action=payload.action,
                mode=payload.mode,
                phase=payload.phase,
                subject_id=payload.subject_id,
                topic_id=payload.topic_id,
                block_id=payload.block_id,
                now_ms=payload.now_ms,
                notes=payload.notes,
                mark_block_status=payload.mark_block_status,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))


@router.get("/materials")
def list_materials(subject_id: int | None = Query(default=None)) -> dict[str, Any]:
    with get_conn() as conn:
        subjects = [dict(r) for r in conn.execute("SELECT * FROM subjects ORDER BY exam_date ASC").fetchall()]
        if subject_id is not None:
            mats = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM materials WHERE subject_id = ? ORDER BY rel_path ASC",
                    (subject_id,),
                ).fetchall()
            ]
        else:
            mats = [
                dict(r)
                for r in conn.execute(
                    "SELECT m.*, s.short_name AS subject_short FROM materials m JOIN subjects s ON s.id = m.subject_id ORDER BY s.exam_date ASC, m.rel_path ASC"
                ).fetchall()
            ]
        counts = {
            int(r["subject_id"]): int(r["c"])
            for r in conn.execute("SELECT subject_id, COUNT(*) AS c FROM materials GROUP BY subject_id").fetchall()
        }
        missing = []
        for s in subjects:
            folder_exists = (config.materials_dir / s["folder_name"]).exists()
            s["file_count"] = counts.get(int(s["id"]), 0)
            s["folder_exists"] = folder_exists
            if s["file_count"] == 0:
                missing.append(s["name"])
    return {
        "materials_dir": str(config.materials_dir),
        "subjects": subjects,
        "materials": mats,
        "missing_subjects": missing,
    }


@router.post("/materials/scan")
def scan_materials(
    subject_id: int | None = Query(default=None),
    enable_ocr: bool = Query(default=True),
) -> dict[str, Any]:
    from ..services.rag import build_rag_index

    with get_conn() as conn:
        embed_model = str(get_all_settings(conn).get("ollama_embed_model", "nomic-embed-text"))
        if subject_id is not None:
            try:
                res = scan_subject_materials(conn, subject_id, enable_ocr=enable_ocr)
                if res.get("has_files"):
                    res["rag_index"] = build_rag_index(conn, subject_id=subject_id, ollama_embed_model=embed_model)
                return res
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=str(exc))
        res = scan_all_materials(conn, enable_ocr=enable_ocr)
        res["rag_index"] = build_rag_index(conn, subject_id=None, ollama_embed_model=embed_model)
        return res


@router.post("/materials/upload")
async def upload_materials(
    files: list[UploadFile] = File(...),
    subject_id: int | None = Form(default=None),
    new_subject_name: str | None = Form(default=None),
    new_short_name: str | None = Form(default=None),
    new_exam_date: str | None = Form(default=None),
    enable_ocr: bool = Form(default=True),
    auto_plan: bool = Form(default=True),
) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="Please choose at least one file or ZIP archive.")

    with get_conn() as conn:
        try:
            subj = ensure_subject(
                conn,
                subject_id=subject_id,
                new_subject_name=new_subject_name,
                new_short_name=new_short_name,
                new_exam_date=new_exam_date,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        upload_dir = config.materials_dir / subj["folder_name"] / "Uploads"
        saved_paths: list[str] = []
        skipped_files: list[str] = []
        for uf in files:
            raw = await uf.read()
            try:
                saved, skipped = save_uploaded_file_or_zip(upload_dir, uf.filename or "upload.bin", raw)
                saved_paths.extend(saved)
                skipped_files.extend(skipped)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))

        if not saved_paths:
            raise HTTPException(
                status_code=400,
                detail="No supported files found in upload (supported: PDF, PPTX, DOCX, PNG/JPG/WEBP/BMP, TXT/MD/PY/C/PL, ZIP).",
            )

        analysis = analyze_and_plan_subject(
            conn,
            int(subj["id"]),
            enable_ocr=enable_ocr,
            auto_plan=auto_plan,
        )
        return {
            "subject": dict(subj),
            "saved_files": saved_paths,
            "skipped_files": skipped_files,
            **analysis,
        }


@router.post("/materials/import-drive")
def import_drive_link(payload: DriveImportPayload) -> dict[str, Any]:
    try:
        kind, item_id = parse_drive_url(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    with get_conn() as conn:
        try:
            subj = ensure_subject(
                conn,
                subject_id=payload.subject_id,
                new_subject_name=payload.new_subject_name,
                new_short_name=payload.new_short_name,
                new_exam_date=payload.new_exam_date,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        dest_dir = config.materials_dir / subj["folder_name"] / "DriveImports" / item_id[:12]
        try:
            dl = download_drive_link(kind, item_id, dest_dir)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        analysis = analyze_and_plan_subject(
            conn,
            int(subj["id"]),
            enable_ocr=payload.enable_ocr,
            auto_plan=payload.auto_plan,
        )
        return {
            "subject": dict(subj),
            "drive_kind": kind,
            "drive_id": item_id,
            "downloaded_files": dl.get("downloaded", []),
            "skipped_files": dl.get("skipped", []),
            "failed_files": dl.get("failed", []),
            "note": dl.get("note"),
            **analysis,
        }


@router.get("/materials/{material_id}/pages")
def get_material_pages(material_id: int) -> dict[str, Any]:
    with get_conn() as conn:
        mat = conn.execute("SELECT * FROM materials WHERE id = ?", (material_id,)).fetchone()
        if not mat:
            raise HTTPException(status_code=404, detail="Material not found")
        pages = [
            dict(r)
            for r in conn.execute(
                "SELECT page_num, text, ocr_used FROM material_pages WHERE material_id = ? ORDER BY page_num ASC",
                (material_id,),
            ).fetchall()
        ]
    return {"material": dict(mat), "pages": pages}


@router.get("/reminders")
def list_reminders() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [
            dict(r)
            for r in conn.execute(
                "SELECT r.*, s.short_name AS subject_short FROM reminders r LEFT JOIN subjects s ON s.id = r.subject_id ORDER BY r.remind_at ASC"
            ).fetchall()
        ]


@router.post("/reminders")
def create_reminder(payload: ReminderCreate) -> dict[str, Any]:
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO reminders (title, remind_at, subject_id) VALUES (?, ?, ?)",
            (payload.title.strip(), payload.remind_at, payload.subject_id),
        )
        row = conn.execute("SELECT * FROM reminders WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return dict(row)


@router.post("/reminders/{reminder_id}/mark-fired")
def mark_reminder_fired(reminder_id: int) -> dict[str, Any]:
    with get_conn() as conn:
        conn.execute("UPDATE reminders SET fired = 1 WHERE id = ?", (reminder_id,))
        return {"ok": True}


@router.delete("/reminders/{reminder_id}")
def delete_reminder(reminder_id: int) -> dict[str, Any]:
    with get_conn() as conn:
        conn.execute("DELETE FROM reminders WHERE id = ?", (reminder_id,))
        return {"deleted": reminder_id}


EXPORT_TABLES = [
    "settings",
    "subjects",
    "topics",
    "study_blocks",
    "replan_logs",
    "study_sessions",
    "quiz_attempts",
    "reminders",
    "tutor_messages",
    "flashcards",
    "video_logs",
    "video_notes",
    "reading_sessions",
    "focus_estimates",
]


@router.get("/export")
def export_data() -> dict[str, Any]:
    with get_conn() as conn:
        payload: dict[str, Any] = {
            "app": "ExamPilot",
            "version": 1,
            "exported_at": datetime.now().isoformat(timespec="seconds"),
            "tables": {},
        }
        for tbl in EXPORT_TABLES:
            rows = [dict(r) for r in conn.execute(f"SELECT * FROM {tbl}").fetchall()]
            payload["tables"][tbl] = rows
    return payload


_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
_SERIAL_ID_TABLES = {t for t in EXPORT_TABLES if t != "settings"}


@router.post("/import")
def import_data(payload: dict[str, Any]) -> dict[str, Any]:
    tables = payload.get("tables")
    if not isinstance(tables, dict):
        raise HTTPException(status_code=400, detail="Invalid export JSON: missing 'tables' object.")

    target_tables = [tbl for tbl in EXPORT_TABLES if isinstance(tables.get(tbl), list)]
    with get_conn() as conn:
        is_pg = is_postgres_conn(conn)
        if not is_pg:
            conn.execute("PRAGMA foreign_keys = OFF;")
        imported_counts: dict[str, int] = {}
        try:
            # Delete child-first so FK constraints are respected cleanly on Postgres as well as SQLite.
            for tbl in reversed(target_tables):
                conn.execute(f"DELETE FROM {tbl}")

            # Insert parent-first.
            for tbl in target_tables:
                rows = tables[tbl]
                if not rows:
                    imported_counts[tbl] = 0
                    continue
                if not isinstance(rows[0], dict):
                    raise HTTPException(status_code=400, detail=f"Invalid row format in table '{tbl}'.")
                cols = list(rows[0].keys())
                if not cols or not all(_IDENT_RE.match(str(c)) for c in cols):
                    raise HTTPException(status_code=400, detail=f"Invalid column name in table '{tbl}'.")
                placeholders = ", ".join("?" for _ in cols)
                col_sql = ", ".join(cols)
                conn.executemany(
                    f"INSERT INTO {tbl} ({col_sql}) VALUES ({placeholders})",
                    [tuple(r.get(c) for c in cols) for r in rows],
                )
                imported_counts[tbl] = len(rows)

            # Reset Postgres BIGSERIAL sequences after importing explicit IDs.
            if is_pg:
                for tbl in target_tables:
                    if tbl in _SERIAL_ID_TABLES:
                        conn.execute(
                            f"""
                            SELECT setval(
                                pg_get_serial_sequence('{tbl}', 'id'),
                                COALESCE((SELECT MAX(id) FROM {tbl}), 1),
                                (SELECT MAX(id) IS NOT NULL FROM {tbl})
                            )
                            """
                        )
        except HTTPException:
            raise
        except Exception as exc:
            if is_integrity_error(exc):
                raise HTTPException(status_code=400, detail="Import failed due to a database constraint mismatch. Ensure you are importing a complete Lumora backup.")
            raise
        finally:
            if not is_pg:
                conn.execute("PRAGMA foreign_keys = ON;")
    return {"ok": True, "imported": imported_counts}
