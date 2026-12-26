from __future__ import annotations

import json
from typing import Any, Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ..db import get_all_settings, get_conn
from ..services.hardware import inspect_system_hardware
from ..services.llm import LLMUnavailableError
from ..services.progress import record_quiz_result
from ..services.rag import build_rag_index
from ..services.tutor import (
    apply_sm2_review,
    build_weak_topic_report,
    generate_flashcards,
    generate_mock_test,
    generate_quiz,
    run_grounded_tutor_query,
)

router = APIRouter(prefix="/api/tutor", tags=["tutor"])


class TutorQueryPayload(BaseModel):
    subject_id: int
    query: str = Field(min_length=2, max_length=2000)
    mode: Literal["chat", "explain_simply", "exam_answer", "formula_sheet"] = "chat"
    marks: Optional[Literal[2, 5, 10]] = None


class QuizGenPayload(BaseModel):
    subject_id: int
    topic_query: str = "core concepts"
    num_questions: int = Field(default=5, ge=1, le=10)


class QuizSubmitPayload(BaseModel):
    subject_id: int
    topic_id: Optional[int] = None
    questions: list[dict[str, Any]]
    selected_indices: list[int]


class FlashcardGenPayload(BaseModel):
    subject_id: int
    topic_id: Optional[int] = None
    topic_query: str = "key definitions and concepts"
    count: int = Field(default=5, ge=1, le=12)


class FlashcardReviewPayload(BaseModel):
    quality: int = Field(ge=1, le=5)


@router.get("/hardware")
def get_hardware_status() -> dict[str, Any]:
    return inspect_system_hardware()


@router.post("/index")
def reindex_rag(subject_id: int | None = Query(default=None)) -> dict[str, Any]:
    with get_conn() as conn:
        s = get_all_settings(conn)
        embed_model = str(s.get("ollama_embed_model", "nomic-embed-text"))
        return build_rag_index(conn, subject_id=subject_id, ollama_embed_model=embed_model)


@router.get("/index/stats")
def rag_index_stats() -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT subject_id, COUNT(*) AS chunks, MAX(embed_model) AS embed_model
            FROM rag_chunks
            GROUP BY subject_id
            """
        ).fetchall()
    return {
        "by_subject": [dict(r) for r in rows],
        "total_chunks": sum(int(r["chunks"]) for r in rows),
    }


@router.get("/messages")
def get_chat_history(subject_id: int = Query(...)) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM tutor_messages WHERE subject_id = ? ORDER BY id ASC LIMIT 100",
            (subject_id,),
        ).fetchall()
    out = []
    for r in rows:
        out.append(
            {
                "id": r["id"],
                "subject_id": r["subject_id"],
                "role": r["role"],
                "mode": r["mode"],
                "content": r["content"],
                "citations": json.loads(r["citations_json"] or "[]"),
                "verification": json.loads(r["verification_json"] or "{}"),
                "provider_used": r["provider_used"],
                "fallback_used": bool(r["fallback_used"]),
                "created_at": r["created_at"],
            }
        )
    return out


@router.delete("/messages")
def clear_chat_history(subject_id: int = Query(...)) -> dict[str, Any]:
    with get_conn() as conn:
        conn.execute("DELETE FROM tutor_messages WHERE subject_id = ?", (subject_id,))
    return {"ok": True}


@router.post("/ask")
def ask_tutor(payload: TutorQueryPayload) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return run_grounded_tutor_query(
                conn,
                subject_id=payload.subject_id,
                query=payload.query,
                mode=payload.mode,
                marks=payload.marks,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except LLMUnavailableError as exc:
            raise HTTPException(status_code=503, detail=str(exc))


@router.post("/quiz/generate")
def api_generate_quiz(payload: QuizGenPayload) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return generate_quiz(
                conn,
                subject_id=payload.subject_id,
                topic_query=payload.topic_query,
                num_questions=payload.num_questions,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except LLMUnavailableError as exc:
            raise HTTPException(status_code=503, detail=str(exc))


@router.post("/quiz/submit")
def api_submit_quiz(payload: QuizSubmitPayload) -> dict[str, Any]:
    total = len(payload.questions)
    if total == 0:
        raise HTTPException(status_code=400, detail="Quiz has no questions.")
    correct = 0
    breakdown = []
    for idx, q in enumerate(payload.questions):
        expected = int(q.get("correct_index", -1))
        chosen = payload.selected_indices[idx] if idx < len(payload.selected_indices) else -1
        ok = chosen == expected
        if ok:
            correct += 1
        breakdown.append(
            {
                "question": q.get("question"),
                "chosen": chosen,
                "correct_index": expected,
                "is_correct": ok,
                "explanation": q.get("explanation", ""),
                "citation": q.get("citation", ""),
            }
        )
    with get_conn() as conn:
        recorded = record_quiz_result(
            conn,
            subject_id=payload.subject_id,
            topic_id=payload.topic_id,
            quiz_type="ai_quiz",
            correct_count=correct,
            total_count=total,
            questions_json=json.dumps(payload.questions),
            answers_json=json.dumps(payload.selected_indices),
        )
    return {**recorded, "breakdown": breakdown}


@router.post("/mock-test")
def api_mock_test(subject_id: int = Query(...)) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return generate_mock_test(conn, subject_id=subject_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except LLMUnavailableError as exc:
            raise HTTPException(status_code=503, detail=str(exc))


@router.get("/flashcards")
def list_flashcards(
    subject_id: int | None = Query(default=None),
    due_only: bool = Query(default=False),
) -> list[dict[str, Any]]:
    from datetime import date

    today_s = date.today().isoformat()
    query = "SELECT f.*, s.short_name AS subject_short FROM flashcards f JOIN subjects s ON s.id = f.subject_id WHERE 1=1"
    params: list[Any] = []
    if subject_id is not None:
        query += " AND f.subject_id = ?"
        params.append(subject_id)
    if due_only:
        query += " AND f.due_date <= ?"
        params.append(today_s)
    query += " ORDER BY f.due_date ASC, f.id DESC"
    with get_conn() as conn:
        return [dict(r) for r in conn.execute(query, params).fetchall()]


@router.post("/flashcards/generate")
def api_generate_flashcards(payload: FlashcardGenPayload) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return generate_flashcards(
                conn,
                subject_id=payload.subject_id,
                topic_id=payload.topic_id,
                topic_query=payload.topic_query,
                count=payload.count,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except LLMUnavailableError as exc:
            raise HTTPException(status_code=503, detail=str(exc))


@router.post("/flashcards/{card_id}/review")
def api_review_flashcard(card_id: int, payload: FlashcardReviewPayload) -> dict[str, Any]:
    with get_conn() as conn:
        try:
            return apply_sm2_review(conn, card_id, payload.quality)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc))


@router.get("/weak-topics")
def api_weak_topics(subject_id: int | None = Query(default=None)) -> dict[str, Any]:
    with get_conn() as conn:
        return build_weak_topic_report(conn, subject_id=subject_id)
