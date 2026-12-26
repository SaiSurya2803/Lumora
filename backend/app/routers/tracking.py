from __future__ import annotations

import json
import re
from typing import Any, Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ..config import config
from ..db import get_all_settings, get_conn
from ..services.llm import LLMUnavailableError, generate_with_routing
from ..services.rag import format_context_block, retrieve_chunks

router = APIRouter(prefix="/api/tracking", tags=["tracking"])


def merge_segments(segments: list[list[float]]) -> tuple[list[list[float]], float]:
    """Merge overlapping [start, end] watched intervals and compute unique watched seconds."""
    cleaned: list[tuple[float, float]] = []
    for seg in segments:
        if len(seg) != 2:
            continue
        a, b = float(seg[0]), float(seg[1])
        if b <= a or a < 0:
            continue
        cleaned.append((a, b))
    if not cleaned:
        return [], 0.0
    cleaned.sort(key=lambda x: x[0])
    merged: list[list[float]] = [[cleaned[0][0], cleaned[0][1]]]
    for start, end in cleaned[1:]:
        if start <= merged[-1][1] + 0.75:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    unique_sec = round(sum(end - start for start, end in merged), 2)
    return [[round(s, 2), round(e, 2)] for s, e in merged], unique_sec


class VideoLogUpsert(BaseModel):
    subject_id: Optional[int] = None
    topic_id: Optional[int] = None
    source_type: Literal["local", "youtube"]
    source_ref: str = Field(min_length=1, max_length=500)
    title: str = Field(min_length=1, max_length=240)
    duration_sec: float = Field(default=0, ge=0)
    segments: list[list[float]] = Field(default_factory=list)
    playback_speed: float = Field(default=1.0, ge=0.25, le=4.0)
    pause_count: int = Field(default=0, ge=0)
    rewind_count: int = Field(default=0, ge=0)


class VideoNoteCreate(BaseModel):
    video_log_id: int
    timestamp_sec: float = Field(ge=0)
    content: str = Field(min_length=1, max_length=1000)


class RecallGenPayload(BaseModel):
    subject_id: Optional[int] = None
    section_title: str = "Video section"
    notes_text: str = ""


class ReadingSessionUpsert(BaseModel):
    id: Optional[int] = None
    subject_id: Optional[int] = None
    material_id: Optional[int] = None
    total_pages: int = Field(default=0, ge=0)
    pages_covered: list[int] = Field(default_factory=list)
    time_per_page: dict[str, float] = Field(default_factory=dict)
    active_seconds: float = Field(default=0, ge=0)
    idle_seconds: float = Field(default=0, ge=0)
    tab_switches: int = Field(default=0, ge=0)


class FocusEstimateCreate(BaseModel):
    subject_id: Optional[int] = None
    samples_total: int = Field(ge=1)
    face_present_samples: int = Field(ge=0)
    looking_away_samples: int = Field(ge=0)
    eyes_closed_samples: int = Field(ge=0)
    duration_sec: float = Field(ge=0)


@router.get("/videos")
def list_video_logs() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT v.*, s.short_name AS subject_short
            FROM video_logs v LEFT JOIN subjects s ON s.id = v.subject_id
            ORDER BY v.updated_at DESC
            """
        ).fetchall()
        out = []
        for r in rows:
            notes = [
                dict(n)
                for n in conn.execute(
                    "SELECT * FROM video_notes WHERE video_log_id = ? ORDER BY timestamp_sec ASC",
                    (r["id"],),
                ).fetchall()
            ]
            d = dict(r)
            d["segments"] = json.loads(d.pop("segments_json") or "[]")
            d["coverage_pct"] = (
                round(min(100.0, (d["unique_watched_sec"] / d["duration_sec"]) * 100.0), 1)
                if d["duration_sec"] > 0
                else None
            )
            d["notes"] = notes
            out.append(d)
        return out


@router.post("/videos")
def upsert_video_log(payload: VideoLogUpsert) -> dict[str, Any]:
    merged, unique_sec = merge_segments(payload.segments)
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM video_logs WHERE source_type = ? AND source_ref = ?",
            (payload.source_type, payload.source_ref),
        ).fetchone()
        if existing:
            prev_segs = json.loads(existing["segments_json"] or "[]")
            merged, unique_sec = merge_segments(prev_segs + payload.segments)
            dur = max(float(existing["duration_sec"] or 0), payload.duration_sec)
            conn.execute(
                """
                UPDATE video_logs
                SET subject_id = ?, topic_id = ?, title = ?, duration_sec = ?,
                    segments_json = ?, unique_watched_sec = ?, playback_speed = ?,
                    pause_count = ?, rewind_count = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    payload.subject_id,
                    payload.topic_id,
                    payload.title,
                    dur,
                    json.dumps(merged),
                    unique_sec,
                    payload.playback_speed,
                    payload.pause_count,
                    payload.rewind_count,
                    existing["id"],
                ),
            )
            vid = int(existing["id"])
        else:
            cur = conn.execute(
                """
                INSERT INTO video_logs
                    (subject_id, topic_id, source_type, source_ref, title, duration_sec,
                     segments_json, unique_watched_sec, playback_speed, pause_count, rewind_count)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.subject_id,
                    payload.topic_id,
                    payload.source_type,
                    payload.source_ref,
                    payload.title,
                    payload.duration_sec,
                    json.dumps(merged),
                    unique_sec,
                    payload.playback_speed,
                    payload.pause_count,
                    payload.rewind_count,
                ),
            )
            vid = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM video_logs WHERE id = ?", (vid,)).fetchone()
    d = dict(row)
    d["segments"] = json.loads(d.pop("segments_json") or "[]")
    d["coverage_pct"] = (
        round(min(100.0, (d["unique_watched_sec"] / d["duration_sec"]) * 100.0), 1)
        if d["duration_sec"] > 0
        else None
    )
    return d


@router.post("/videos/notes")
def add_video_note(payload: VideoNoteCreate) -> dict[str, Any]:
    with get_conn() as conn:
        exists = conn.execute("SELECT id FROM video_logs WHERE id = ?", (payload.video_log_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Video log not found")
        cur = conn.execute(
            "INSERT INTO video_notes (video_log_id, timestamp_sec, content) VALUES (?, ?, ?)",
            (payload.video_log_id, payload.timestamp_sec, payload.content.strip()),
        )
        row = conn.execute("SELECT * FROM video_notes WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return dict(row)


@router.post("/videos/recall-questions")
def video_recall_questions(payload: RecallGenPayload) -> dict[str, Any]:
    """Return 3 recall questions after a video section.

    Uses grounded RAG + active LLM if subject materials & LLM are available;
    otherwise returns 3 honest active-recall reflection prompts (no fabricated facts).
    """
    fallback_questions = [
        f"In your own words, what is the single core idea explained in '{payload.section_title}'?",
        "Write down one step, formula, or condition from this section without looking back at the video.",
        "Which part felt unclear or deserves a quick check in your PDF/PPTX notes?",
    ]
    if not payload.subject_id:
        return {"questions": fallback_questions, "source": "reflection-prompts"}

    with get_conn() as conn:
        s = get_all_settings(conn)
        chunks, _ = retrieve_chunks(
            conn,
            subject_id=payload.subject_id,
            query=f"{payload.section_title} {payload.notes_text}".strip(),
            top_k=4,
            ollama_embed_model=str(s.get("ollama_embed_model", "nomic-embed-text")),
        )
        if not chunks:
            return {"questions": fallback_questions, "source": "reflection-prompts (no indexed materials)"}
        try:
            ctx = format_context_block(chunks)
            res = generate_with_routing(
                mode=str(s.get("llm_provider", "auto")),
                system_prompt="Return ONLY JSON: {\"questions\": [\"q1\", \"q2\", \"q3\"]}. Ground questions ONLY in the sources.",
                user_prompt=(
                    f"After watching section '{payload.section_title}' (student notes: {payload.notes_text or 'none'}), "
                    f"ask exactly 3 short active-recall questions grounded in:\n\n{ctx}"
                ),
                ollama_model=str(s.get("ollama_model", config.ollama_model)),
                json_mode=True,
            )
            m = re.search(r"\{.*\}", res.text, re.DOTALL)
            parsed = json.loads(m.group(0) if m else res.text)
            qs = parsed.get("questions") if isinstance(parsed, dict) else None
            if isinstance(qs, list) and len(qs) >= 3:
                return {"questions": [str(q) for q in qs[:3]], "source": f"{res.provider}:{res.model}"}
        except (LLMUnavailableError, Exception):
            pass
    return {"questions": fallback_questions, "source": "reflection-prompts (LLM offline)"}


@router.get("/reading")
def list_reading_sessions() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT r.*, m.filename AS material_name, s.short_name AS subject_short
            FROM reading_sessions r
            LEFT JOIN materials m ON m.id = r.material_id
            LEFT JOIN subjects s ON s.id = r.subject_id
            ORDER BY r.updated_at DESC LIMIT 40
            """
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["pages_covered"] = json.loads(d.pop("pages_covered_json") or "[]")
        d["time_per_page"] = json.loads(d.pop("time_per_page_json") or "{}")
        out.append(d)
    return out


@router.post("/reading")
def save_reading_session(payload: ReadingSessionUpsert) -> dict[str, Any]:
    pages_sorted = sorted(set(payload.pages_covered))
    with get_conn() as conn:
        if payload.id:
            conn.execute(
                """
                UPDATE reading_sessions
                SET total_pages = ?, pages_covered_json = ?, time_per_page_json = ?,
                    active_seconds = ?, idle_seconds = ?, tab_switches = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    payload.total_pages,
                    json.dumps(pages_sorted),
                    json.dumps(payload.time_per_page),
                    payload.active_seconds,
                    payload.idle_seconds,
                    payload.tab_switches,
                    payload.id,
                ),
            )
            rid = payload.id
        else:
            cur = conn.execute(
                """
                INSERT INTO reading_sessions
                    (subject_id, material_id, total_pages, pages_covered_json, time_per_page_json,
                     active_seconds, idle_seconds, tab_switches)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.subject_id,
                    payload.material_id,
                    payload.total_pages,
                    json.dumps(pages_sorted),
                    json.dumps(payload.time_per_page),
                    payload.active_seconds,
                    payload.idle_seconds,
                    payload.tab_switches,
                ),
            )
            rid = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM reading_sessions WHERE id = ?", (rid,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Reading session not found")
    d = dict(row)
    d["pages_covered"] = json.loads(d.pop("pages_covered_json") or "[]")
    d["time_per_page"] = json.loads(d.pop("time_per_page_json") or "{}")
    return d


@router.get("/focus")
def list_focus_estimates() -> list[dict[str, Any]]:
    with get_conn() as conn:
        return [
            dict(r)
            for r in conn.execute(
                """
                SELECT f.*, s.short_name AS subject_short
                FROM focus_estimates f LEFT JOIN subjects s ON s.id = f.subject_id
                ORDER BY f.created_at DESC LIMIT 30
                """
            ).fetchall()
        ]


@router.post("/focus")
def save_focus_estimate(payload: FocusEstimateCreate) -> dict[str, Any]:
    # Transparent rough attention-signal ratio (NOT a measure of understanding!)
    engaged = max(0, payload.face_present_samples - payload.looking_away_samples - payload.eyes_closed_samples)
    estimate_pct = round(max(0.0, min(100.0, (engaged / payload.samples_total) * 100.0)), 1)
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO focus_estimates
                (subject_id, samples_total, face_present_samples, looking_away_samples,
                 eyes_closed_samples, estimate_pct, duration_sec)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.subject_id,
                payload.samples_total,
                payload.face_present_samples,
                payload.looking_away_samples,
                payload.eyes_closed_samples,
                estimate_pct,
                payload.duration_sec,
            ),
        )
        row = conn.execute("SELECT * FROM focus_estimates WHERE id = ?", (int(cur.lastrowid),)).fetchone()
    return dict(row)
