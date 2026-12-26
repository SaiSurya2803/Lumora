from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, timedelta
from typing import Any

from ..config import config
from ..db import get_all_settings
from .llm import LLMProvider, LLMUnavailableError, generate_with_routing
from .rag import (
    MIN_RELEVANCE_SCORE,
    format_context_block,
    retrieve_chunks,
    verify_claims_against_sources,
)

STRICT_GROUNDING_SYSTEM = (
    "You are ExamPilot, an accurate CSE exam tutor. Answer ONLY using the provided [SOURCE] excerpts "
    "from the student's uploaded study materials. Cite EVERY factual claim inline using the exact format "
    "[filename p.N] (for example, [CD Unit 1.pdf p.3]). If the sources do not cover the question or lack "
    "enough detail, explicitly say: 'Your uploaded materials do not cover this.' Never invent formulas, "
    "definitions, syllabus topics, or citations."
)


def _extract_json_block(text: str) -> Any:
    raw = text.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        m = re.search(r"(\{.*\}|\[.*\])", raw, re.DOTALL)
        if m:
            try:
                return json.loads(m.group(1))
            except json.JSONDecodeError as inner_exc:
                raise ValueError("Model returned malformed JSON. Try again or switch model.") from inner_exc
        raise ValueError("Model did not return valid JSON. Try again or switch model.") from exc


def _safe_page_num(val: Any, default: int) -> int:
    if val is None:
        return default
    if isinstance(val, int):
        return max(1, val)
    m = re.search(r"\d+", str(val))
    return max(1, int(m.group(0))) if m else default


def _llm_prefs(conn: sqlite3.Connection) -> tuple[str, str, str]:
    s = get_all_settings(conn)
    return (
        str(s.get("llm_provider", "auto")),
        str(s.get("ollama_model", config.ollama_model)),
        str(s.get("ollama_embed_model", config.ollama_embed_model)),
    )


def _not_covered_response(subj_name: str, mode: str, reason: str) -> dict[str, Any]:
    msg = f"Your uploaded materials for **{subj_name}** do not cover this yet. ({reason})"
    return {
        "answer": msg,
        "citations": [],
        "verification": {
            "supported_claims": 0,
            "flagged_claims": [],
            "invalid_citations": [],
            "all_grounded": True,
            "source_count": 0,
        },
        "provider": "grounded-guard",
        "model": "none",
        "fallback_used": False,
        "fallback_reason": None,
        "not_covered": True,
        "mode": mode,
    }


def _persist_chat_pair(
    conn: sqlite3.Connection,
    subject_id: int,
    query: str,
    result: dict[str, Any],
) -> None:
    conn.execute(
        "INSERT INTO tutor_messages (subject_id, role, mode, content) VALUES (?, 'user', 'chat', ?)",
        (subject_id, query),
    )
    conn.execute(
        """
        INSERT INTO tutor_messages
            (subject_id, role, mode, content, citations_json, verification_json, provider_used, fallback_used)
        VALUES (?, 'assistant', 'chat', ?, ?, ?, ?, ?)
        """,
        (
            subject_id,
            result["answer"],
            json.dumps(result.get("citations", [])),
            json.dumps(result.get("verification", {})),
            f"{result['provider']}:{result['model']}",
            1 if result.get("fallback_used") else 0,
        ),
    )


def run_grounded_tutor_query(
    conn: sqlite3.Connection,
    subject_id: int,
    query: str,
    mode: str = "chat",
    marks: int | None = None,
    gemini_provider: LLMProvider | None = None,
    ollama_provider: LLMProvider | None = None,
) -> dict[str, Any]:
    subj = conn.execute("SELECT id, name, short_name FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    if not subj:
        raise KeyError(f"Subject {subject_id} not found")

    prov_mode, ollama_model, embed_model = _llm_prefs(conn)
    chunks, embed_used = retrieve_chunks(
        conn, subject_id=subject_id, query=query, top_k=6, ollama_embed_model=embed_model
    )

    if not chunks:
        res = _not_covered_response(
            subj["name"],
            mode,
            "No indexed text found in ./materials/ for this subject. Add files and scan first.",
        )
        if mode == "chat":
            _persist_chat_pair(conn, subject_id, query, res)
        return res

    best_score = max(c["score"] for c in chunks)
    if best_score < MIN_RELEVANCE_SCORE:
        res = _not_covered_response(
            subj["name"],
            mode,
            f"Best retrieved chunk relevance ({best_score:.2f}) was below threshold — refusing to invent an answer.",
        )
        if mode == "chat":
            _persist_chat_pair(conn, subject_id, query, res)
        return res

    context = format_context_block(chunks)
    if mode == "explain_simply":
        task_instr = (
            "Explain this concept simply for a 5th-semester CSE student revising before exams. "
            "Use short plain-English sentences, one tiny concrete intuition strictly from the sources if present, "
            "and a 1-line Key Takeaway. Cite [filename p.N] on every claim."
        )
    elif mode == "exam_answer":
        m = marks or 5
        if m == 2:
            task_instr = "Write a crisp 2-mark university exam answer (3-4 sentences max) strictly from the sources with [filename p.N] citations."
        elif m == 10:
            task_instr = (
                "Write a structured 10-mark university exam answer (Definition, Core Architecture/Working/Algorithm, "
                "Step-by-step example or properties from the sources, Advantages/Limitations, Summary) strictly from the sources with [filename p.N] citations."
            )
        else:
            task_instr = (
                "Write a structured 5-mark university exam answer (Definition + 4-6 bullet points + brief example if present in sources) "
                "strictly from the sources with [filename p.N] citations."
            )
    elif mode == "formula_sheet":
        task_instr = (
            "Extract a concise Formula, Key Definitions & Algorithm Sheet strictly from the provided excerpts. "
            "Group clearly by topic. Include time/space complexity or pseudocode ONLY if stated in the sources. "
            "Cite [filename p.N] on every item."
        )
    else:
        task_instr = "Answer the student's question accurately using ONLY the provided excerpts, citing [filename p.N]."

    user_prompt = f"Subject: {subj['name']}\nTask: {task_instr}\nQuestion/Topic: {query}\n\n{context}"
    llm_res = generate_with_routing(
        mode=prov_mode,
        system_prompt=STRICT_GROUNDING_SYSTEM,
        user_prompt=user_prompt,
        ollama_model=ollama_model,
        ollama_embed_model=embed_model,
        temperature=0.2,
        gemini_provider=gemini_provider,
        ollama_provider=ollama_provider,
    )

    verification = verify_claims_against_sources(llm_res.text, chunks)
    citations = [
        {"filename": c["filename"], "rel_path": c["rel_path"], "page_num": c["page_num"], "score": c["score"]}
        for c in chunks
    ]

    if mode == "chat":
        conn.execute(
            "INSERT INTO tutor_messages (subject_id, role, mode, content) VALUES (?, 'user', ?, ?)",
            (subject_id, mode, query),
        )
        conn.execute(
            """
            INSERT INTO tutor_messages
                (subject_id, role, mode, content, citations_json, verification_json, provider_used, fallback_used)
            VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?)
            """,
            (
                subject_id,
                mode,
                llm_res.text,
                json.dumps(citations),
                json.dumps(verification),
                f"{llm_res.provider}:{llm_res.model}",
                1 if llm_res.fallback_used else 0,
            ),
        )

    return {
        "answer": llm_res.text,
        "citations": citations,
        "verification": verification,
        "provider": llm_res.provider,
        "model": llm_res.model,
        "embed_model": embed_used,
        "fallback_used": llm_res.fallback_used,
        "fallback_reason": llm_res.fallback_reason,
        "not_covered": False,
        "mode": mode,
    }


def generate_quiz(
    conn: sqlite3.Connection,
    subject_id: int,
    topic_query: str = "core concepts",
    num_questions: int = 5,
    gemini_provider: LLMProvider | None = None,
    ollama_provider: LLMProvider | None = None,
) -> dict[str, Any]:
    subj = conn.execute("SELECT id, name FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    if not subj:
        raise KeyError("Subject not found")
    prov_mode, ollama_model, embed_model = _llm_prefs(conn)
    chunks, embed_used = retrieve_chunks(
        conn, subject_id=subject_id, query=topic_query, top_k=6, ollama_embed_model=embed_model
    )
    if not chunks:
        raise ValueError(f"No indexed materials found for {subj['name']}. Add files and scan first.")

    context = format_context_block(chunks)
    prompt = (
        f"Create exactly {num_questions} multiple-choice exam questions for {subj['name']} "
        f"strictly from the [SOURCE] excerpts below. Return ONLY valid JSON matching:\n"
        '{"questions": [{"question": "...", "options": ["A", "B", "C", "D"], "correct_index": 0, '
        '"explanation": "...", "citation": "filename p.N"}]}\n\n'
        + context
    )
    res = generate_with_routing(
        mode=prov_mode,
        system_prompt=STRICT_GROUNDING_SYSTEM,
        user_prompt=prompt,
        ollama_model=ollama_model,
        ollama_embed_model=embed_model,
        temperature=0.3,
        json_mode=True,
        gemini_provider=gemini_provider,
        ollama_provider=ollama_provider,
    )
    parsed = _extract_json_block(res.text)
    questions = parsed.get("questions") if isinstance(parsed, dict) else parsed
    if not isinstance(questions, list) or not questions:
        raise ValueError("Model did not return valid quiz JSON.")

    return {
        "questions": questions[:num_questions],
        "citations": [
            {"filename": c["filename"], "page_num": c["page_num"], "rel_path": c["rel_path"]}
            for c in chunks
        ],
        "provider": res.provider,
        "model": res.model,
        "embed_model": embed_used,
        "fallback_used": res.fallback_used,
        "fallback_reason": res.fallback_reason,
    }


def generate_mock_test(
    conn: sqlite3.Connection,
    subject_id: int,
    gemini_provider: LLMProvider | None = None,
    ollama_provider: LLMProvider | None = None,
) -> dict[str, Any]:
    subj = conn.execute("SELECT id, name FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    if not subj:
        raise KeyError("Subject not found")
    prov_mode, ollama_model, embed_model = _llm_prefs(conn)
    chunks, _ = retrieve_chunks(
        conn,
        subject_id=subject_id,
        query="important exam questions unit syllabus definitions algorithms",
        top_k=8,
        ollama_embed_model=embed_model,
    )
    if not chunks:
        raise ValueError(f"No indexed materials found for {subj['name']}.")

    context = format_context_block(chunks)
    prompt = (
        f"Build a realistic CSE Semester 5 mock test paper for {subj['name']} strictly grounded in the sources. "
        "Include:\n"
        "- Part A: 3 short questions (2 marks each)\n"
        "- Part B: 2 medium questions (5 marks each)\n"
        "- Part C: 1 long question (10 marks)\n"
        "Return ONLY valid JSON:\n"
        '{"title": "...", "total_marks": 26, "sections": [{"part": "Part A (2 marks each)", '
        '"questions": [{"q": "...", "marks": 2, "model_answer_outline": "...", "citation": "filename p.N"}]}]}\n\n'
        + context
    )
    res = generate_with_routing(
        mode=prov_mode,
        system_prompt=STRICT_GROUNDING_SYSTEM,
        user_prompt=prompt,
        ollama_model=ollama_model,
        ollama_embed_model=embed_model,
        temperature=0.3,
        json_mode=True,
        gemini_provider=gemini_provider,
        ollama_provider=ollama_provider,
    )
    paper = _extract_json_block(res.text)
    return {
        "paper": paper,
        "provider": res.provider,
        "model": res.model,
        "fallback_used": res.fallback_used,
        "fallback_reason": res.fallback_reason,
    }


def generate_flashcards(
    conn: sqlite3.Connection,
    subject_id: int,
    topic_id: int | None = None,
    topic_query: str = "key definitions formulas concepts",
    count: int = 5,
    gemini_provider: LLMProvider | None = None,
    ollama_provider: LLMProvider | None = None,
) -> dict[str, Any]:
    subj = conn.execute("SELECT id, name FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    if not subj:
        raise KeyError("Subject not found")
    prov_mode, ollama_model, embed_model = _llm_prefs(conn)
    chunks, _ = retrieve_chunks(
        conn, subject_id=subject_id, query=topic_query, top_k=6, ollama_embed_model=embed_model
    )
    if not chunks:
        raise ValueError(f"No indexed materials found for {subj['name']}.")

    context = format_context_block(chunks)
    prompt = (
        f"Generate {count} concise active-recall flashcards strictly from the [SOURCE] excerpts for {subj['name']}. "
        'Return ONLY JSON: {"cards": [{"front": "...", "back": "...", "filename": "...", "page_num": 1}]}\n\n'
        + context
    )
    res = generate_with_routing(
        mode=prov_mode,
        system_prompt=STRICT_GROUNDING_SYSTEM,
        user_prompt=prompt,
        ollama_model=ollama_model,
        ollama_embed_model=embed_model,
        temperature=0.3,
        json_mode=True,
        gemini_provider=gemini_provider,
        ollama_provider=ollama_provider,
    )
    parsed = _extract_json_block(res.text)
    cards = parsed.get("cards") if isinstance(parsed, dict) else parsed
    today_s = date.today().isoformat()
    created: list[dict[str, Any]] = []
    if isinstance(cards, list):
        for c in cards[:count]:
            front = str(c.get("front", "")).strip()
            back = str(c.get("back", "")).strip()
            if not front or not back:
                continue
            cur = conn.execute(
                """
                INSERT INTO flashcards (subject_id, topic_id, front, back, source_file, source_page, due_date)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    subject_id,
                    topic_id,
                    front,
                    back,
                    str(c.get("filename") or chunks[0]["filename"]),
                    _safe_page_num(c.get("page_num"), int(chunks[0]["page_num"])),
                    today_s,
                ),
            )
            row = conn.execute("SELECT * FROM flashcards WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            created.append(dict(row))
    return {
        "created": created,
        "provider": res.provider,
        "model": res.model,
        "fallback_used": res.fallback_used,
        "fallback_reason": res.fallback_reason,
    }


def apply_sm2_review(
    conn: sqlite3.Connection,
    card_id: int,
    quality: int,
    today_str: str | None = None,
) -> dict[str, Any]:
    """Standard SM-2 spaced repetition algorithm (quality: 1=Again, 3=Hard, 4=Good, 5=Easy)."""
    card = conn.execute("SELECT * FROM flashcards WHERE id = ?", (card_id,)).fetchone()
    if card is None:
        raise KeyError("Flashcard not found")

    q = max(0, min(5, int(quality)))
    ef = float(card["ease_factor"])
    reps = int(card["repetitions"])
    interval = int(card["interval_days"])

    if q < 3:
        reps = 0
        interval = 1
    else:
        if reps == 0:
            interval = 1
        elif reps == 1:
            interval = 3 if q == 3 else 6
        else:
            mult = 1.2 if q == 3 else ef
            interval = max(1, round(interval * mult))
        reps += 1

    ef = max(1.3, round(ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)), 3))
    base_dt = date.fromisoformat(today_str) if today_str else date.today()
    due = (base_dt + timedelta(days=interval)).isoformat()

    conn.execute(
        """
        UPDATE flashcards
        SET ease_factor = ?, interval_days = ?, repetitions = ?, due_date = ?, last_reviewed_at = datetime('now')
        WHERE id = ?
        """,
        (ef, interval, reps, due, card_id),
    )
    updated = conn.execute("SELECT * FROM flashcards WHERE id = ?", (card_id,)).fetchone()
    return dict(updated)


def build_weak_topic_report(conn: sqlite3.Connection, subject_id: int | None = None) -> dict[str, Any]:
    """Measured weak-topic report (no fabricated metrics!)."""
    params: list[Any] = []
    where = ""
    if subject_id is not None:
        where = "WHERE t.subject_id = ?"
        params.append(subject_id)

    rows = conn.execute(
        f"""
        SELECT t.*, s.short_name AS subject_short, s.name AS subject_name, s.exam_date,
               (SELECT COUNT(*) FROM study_blocks b WHERE b.topic_id = t.id AND b.status IN ('missed', 'partial')) AS missed_blocks
        FROM topics t
        JOIN subjects s ON s.id = t.subject_id
        {where}
        ORDER BY s.exam_date ASC
        """,
        params,
    ).fetchall()

    items: list[dict[str, Any]] = []
    for r in rows:
        reasons: list[str] = []
        severity = 0
        score = r["best_quiz_score"]
        if score is not None and float(score) < 50:
            reasons.append(f"Low quiz score ({float(score):.0f}%)")
            severity += 4
        elif score is not None and float(score) < 80:
            reasons.append(f"Below mastery threshold ({float(score):.0f}%, needs ≥80%)")
            severity += 2
        if int(r["missed_blocks"] or 0) > 0:
            reasons.append(f"{int(r['missed_blocks'])} missed/partial study block(s)")
            severity += 2
        if r["status"] == "not_started":
            reasons.append("Not started yet")
            severity += 1
        if severity > 0:
            items.append(
                {
                    "topic_id": r["id"],
                    "subject_id": r["subject_id"],
                    "subject_short": r["subject_short"],
                    "subject_name": r["subject_name"],
                    "exam_date": r["exam_date"],
                    "unit": r["unit"],
                    "name": r["name"],
                    "status": r["status"],
                    "best_quiz_score": float(score) if score is not None else None,
                    "missed_blocks": int(r["missed_blocks"] or 0),
                    "severity": severity,
                    "reasons": reasons,
                }
            )
    items.sort(key=lambda x: (-x["severity"], x["exam_date"]))
    return {"weak_topics": items, "count": len(items)}
