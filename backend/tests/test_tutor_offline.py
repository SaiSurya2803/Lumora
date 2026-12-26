from __future__ import annotations

from pathlib import Path

from app.db import get_conn, init_db, set_setting
from app.seed import seed_defaults
from app.services.hardware import recommend_ollama_model
from app.services.llm import LLMProvider, LLMResult, LLMUnavailableError, generate_with_routing
from app.services.rag import build_rag_index, verify_claims_against_sources
from app.services.tutor import apply_sm2_review, run_grounded_tutor_query


class _OfflineGeminiStub(LLMProvider):
    name = "gemini"
    model = "gemini-3.8-flash"

    def is_available(self) -> bool:
        return True

    def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.2, json_mode: bool = False) -> LLMResult:
        raise LLMUnavailableError("Gemini unreachable (ConnectError).")


class _LocalOllamaStub(LLMProvider):
    name = "ollama"
    model = "gemma4:e4b"

    def is_available(self) -> bool:
        return True

    def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.2, json_mode: bool = False) -> LLMResult:
        return LLMResult(
            text=(
                "An LL(1) parser is a top-down predictive parser that reads input Left-to-right and produces a "
                "Leftmost derivation using 1 lookahead token [CD Unit 2.pdf p.4]. "
                "It requires FIRST and FOLLOW sets to build the predictive parsing table [CD Unit 2.pdf p.4]. "
                "Also quantum entanglement compiles faster on Mars [FakeFile.pdf p.99]."
            ),
            provider=self.name,
            model=self.model,
        )


def test_hardware_recommendations_use_verified_tags():
    light = recommend_ollama_model(8.0, [{"name": "Intel Iris Xe", "vram_gb": 1.0, "dedicated": False}])
    assert light["recommended_chat_model"] == "qwen3.5:4b"
    assert light["recommended_embed_model"] == "nomic-embed-text"

    modest = recommend_ollama_model(13.8, [{"name": "AMD Radeon 610M", "vram_gb": 2.0, "dedicated": False}])
    assert modest["recommended_chat_model"] == "qwen3.5:9b"
    assert modest["alternative_chat_model"] == "gemma4:e4b"
    assert modest["fast_chat_model"] == "qwen3.5:4b"
    assert modest["recommended_embed_model"] == "nomic-embed-text"

    strong = recommend_ollama_model(32.0, [{"name": "NVIDIA RTX 4080", "vram_gb": 16.0, "dedicated": True}])
    assert strong["recommended_chat_model"] == "gemma4:12b"


def test_auto_fallback_to_ollama_when_network_disabled():
    res = generate_with_routing(
        mode="auto",
        system_prompt="sys",
        user_prompt="usr",
        gemini_provider=_OfflineGeminiStub(),
        ollama_provider=_LocalOllamaStub(),
    )
    assert res.provider == "ollama"
    assert res.model == "gemma4:e4b"
    assert res.fallback_used is True
    assert "ConnectError" in (res.fallback_reason or "")


def test_kimi_mode_falls_back_to_ollama_when_offline():
    class _OfflineKimiStub(LLMProvider):
        name = "kimi"
        model = "kimi-k3.1-pro"

        def is_available(self) -> bool:
            return True

        def generate(self, system_prompt: str, user_prompt: str, temperature: float = 0.2, json_mode: bool = False) -> LLMResult:
            raise LLMUnavailableError("Kimi API unreachable (ConnectError).")

    res = generate_with_routing(
        mode="kimi",
        system_prompt="sys",
        user_prompt="usr",
        kimi_provider=_OfflineKimiStub(),
        ollama_provider=_LocalOllamaStub(),
    )
    assert res.provider == "ollama"
    assert res.fallback_used is True
    assert "Kimi API unreachable" in (res.fallback_reason or "")


def test_rag_offline_retrieval_citation_and_unsupported_claim_flagging(tmp_path: Path):
    db_file = tmp_path / "rag.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
        set_setting(conn, "llm_provider", "auto")
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'cd'").fetchone()["id"]
        cur = conn.execute(
            """
            INSERT INTO materials (subject_id, rel_path, filename, file_type, page_count, status)
            VALUES (?, 'Compiler Design/CD Unit 2.pdf', 'CD Unit 2.pdf', 'pdf', 10, 'indexed')
            """,
            (subj_id,),
        )
        mat_id = int(cur.lastrowid)
        conn.execute(
            """
            INSERT INTO material_pages (material_id, subject_id, page_num, text, ocr_used)
            VALUES (?, ?, 4, ?, 0)
            """,
            (
                mat_id,
                subj_id,
                "An LL(1) parser is a top-down predictive parser that scans input Left-to-right and constructs "
                "a Leftmost derivation using 1 lookahead token. Constructing the predictive parsing table "
                "requires computing FIRST and FOLLOW sets for every non-terminal.",
            ),
        )
        idx_res = build_rag_index(conn, subject_id=subj_id)
        assert idx_res["chunks_indexed"] >= 1

        # 1. Covered question -> automatic fallback to Ollama, cites p.4, flags unsupported Mars claim & fake citation!
        ans = run_grounded_tutor_query(
            conn,
            subject_id=subj_id,
            query="How does LL(1) predictive parsing work with FIRST and FOLLOW sets?",
            mode="chat",
            gemini_provider=_OfflineGeminiStub(),
            ollama_provider=_LocalOllamaStub(),
        )
        assert ans["not_covered"] is False
        assert ans["fallback_used"] is True
        assert ans["verification"]["supported_claims"] >= 1
        assert len(ans["verification"]["invalid_citations"]) == 1
        assert "FakeFile.pdf" in ans["verification"]["invalid_citations"][0]
        assert len(ans["verification"]["flagged_claims"]) >= 1

        # 2. Uncovered question -> honest refusal instead of hallucinating!
        uncovered = run_grounded_tutor_query(
            conn,
            subject_id=subj_id,
            query="Explain Mediterranean sourdough baking temperatures and yeast hydration ratios",
            mode="chat",
            gemini_provider=_OfflineGeminiStub(),
            ollama_provider=_LocalOllamaStub(),
        )
        assert uncovered["not_covered"] is True
        assert "do not cover" in uncovered["answer"].lower()


def test_sm2_flashcard_spacing(tmp_path: Path):
    db_file = tmp_path / "sm2.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'daa'").fetchone()["id"]
        cur = conn.execute(
            "INSERT INTO flashcards (subject_id, front, back, due_date) VALUES (?, 'Q', 'A', '2026-12-26')",
            (subj_id,),
        )
        cid = int(cur.lastrowid)
        c1 = apply_sm2_review(conn, cid, quality=4, today_str="2026-12-26")
        assert c1["interval_days"] == 1
        assert c1["due_date"] == "2026-12-27"
        c2 = apply_sm2_review(conn, cid, quality=4, today_str="2026-12-27")
        assert c2["interval_days"] == 6
        assert c2["due_date"] == "2027-01-02"
        # Lapse resets repetitions to 0 and interval to 1
        c3 = apply_sm2_review(conn, cid, quality=1, today_str="2027-01-02")
        assert c3["repetitions"] == 0
        assert c3["interval_days"] == 1
