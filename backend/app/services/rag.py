from __future__ import annotations

import hashlib
import math
import re
import sqlite3
from typing import Any

import numpy as np

from .llm import OllamaProvider

LOCAL_HASH_DIM = 384
MIN_RELEVANCE_SCORE = 0.14

_STOPWORDS = {
    "the", "and", "for", "that", "this", "with", "from", "are", "was", "were", "have", "has",
    "had", "not", "but", "what", "which", "who", "when", "where", "why", "how", "can", "will",
    "into", "about", "using", "used", "also", "then", "than", "such", "more", "some", "each",
    "only", "its", "their", "there", "these", "those", "been", "being", "does", "did", "done",
    "very", "much", "many", "between", "over", "under", "after", "before", "while", "during",
    "through", "because", "would", "could", "should", "may", "might", "must", "shall", "is",
    "in", "on", "at", "to", "of", "by", "as", "an", "or", "if", "it", "be", "we", "you", "they",
    "one", "two", "all", "any", "per", "via",
}

_TOKEN_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_+#*\-]*")
_CITATION_RE = re.compile(r"\[([^\[\]]+?)\s+p\.?\s*(\d+)\]", re.IGNORECASE)


def tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(text) if len(t) >= 2 and t.lower() not in _STOPWORDS]


def _local_hash_embedding(text: str, dim: int = LOCAL_HASH_DIM) -> np.ndarray:
    """Deterministic offline embedding vector (feature-hashing of unigrams & bigrams).

    Used ONLY when Ollama `nomic-embed-text` is not running yet, so local RAG
    retrieval works completely offline with zero downloads. Explicitly tagged as
    `local-hash-384` in the DB and UI.
    """
    vec = np.zeros(dim, dtype=np.float32)
    toks = tokenize(text)
    if not toks:
        return vec
    features = list(toks)
    for i in range(len(toks) - 1):
        features.append(f"{toks[i]}_{toks[i+1]}")
    for feat in features:
        h = int.from_bytes(hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest(), "little")
        idx = h % dim
        sign = 1.0 if ((h >> 32) & 1) == 0 else -1.0
        vec[idx] += sign
    norm = float(np.linalg.norm(vec))
    if norm > 0:
        vec /= norm
    return vec


def embed_texts_local(
    texts: list[str],
    ollama_embed_model: str | None = None,
) -> tuple[list[np.ndarray], str]:
    """Always uses local embeddings: prefers Ollama `nomic-embed-text`, else offline local-hash-384."""
    if not texts:
        return [], "none"
    ollama = OllamaProvider(embed_model=ollama_embed_model)
    batch_size = 32
    all_vecs: list[np.ndarray] = []
    used_ollama = False
    if ollama.is_available():
        ok = True
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            res = ollama.embed(batch)
            if res is None:
                ok = False
                break
            for v in res:
                arr = np.asarray(v, dtype=np.float32)
                n = float(np.linalg.norm(arr))
                if n > 0:
                    arr /= n
                all_vecs.append(arr)
        if ok and len(all_vecs) == len(texts):
            used_ollama = True
            return all_vecs, f"ollama:{ollama.embed_model}"

    # Fallback: deterministic offline hashing vectors
    return [_local_hash_embedding(t) for t in texts], "local-hash-384"


def chunk_text(text: str, chunk_size: int = 900, overlap: int = 150) -> list[str]:
    cleaned = re.sub(r"\r\n?", "\n", text).strip()
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]
    chunks: list[str] = []
    start = 0
    while start < len(cleaned):
        end = min(len(cleaned), start + chunk_size)
        if end < len(cleaned):
            # Try breaking at newline or sentence end
            nl = cleaned.rfind("\n", start + chunk_size // 2, end)
            sp = cleaned.rfind(". ", start + chunk_size // 2, end)
            cut = max(nl, sp)
            if cut > start:
                end = cut + 1
        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(cleaned):
            break
        start = max(end - overlap, start + 1)
    return chunks


def build_rag_index(
    conn: sqlite3.Connection,
    subject_id: int | None = None,
    ollama_embed_model: str | None = None,
) -> dict[str, Any]:
    """Build or rebuild local SQLite vector index for a subject (or all subjects)."""
    if subject_id is not None:
        pages = conn.execute(
            """
            SELECT mp.subject_id, mp.material_id, m.rel_path, mp.page_num, mp.text
            FROM material_pages mp
            JOIN materials m ON m.id = mp.material_id
            WHERE mp.subject_id = ? AND LENGTH(TRIM(mp.text)) >= 20
            ORDER BY mp.material_id, mp.page_num
            """,
            (subject_id,),
        ).fetchall()
        conn.execute("DELETE FROM rag_chunks WHERE subject_id = ?", (subject_id,))
    else:
        pages = conn.execute(
            """
            SELECT mp.subject_id, mp.material_id, m.rel_path, mp.page_num, mp.text
            FROM material_pages mp
            JOIN materials m ON m.id = mp.material_id
            WHERE LENGTH(TRIM(mp.text)) >= 20
            ORDER BY mp.subject_id, mp.material_id, mp.page_num
            """
        ).fetchall()
        conn.execute("DELETE FROM rag_chunks")

    pending: list[tuple[int, int, str, int, int, str]] = []
    for p in pages:
        for idx, ch in enumerate(chunk_text(p["text"])):
            pending.append((int(p["subject_id"]), int(p["material_id"]), p["rel_path"], int(p["page_num"]), idx, ch))

    if not pending:
        return {"chunks_indexed": 0, "embed_model": "none"}

    vecs, embed_model = embed_texts_local([item[5] for item in pending], ollama_embed_model=ollama_embed_model)
    conn.executemany(
        """
        INSERT INTO rag_chunks (subject_id, material_id, rel_path, page_num, chunk_idx, text, embed_model, embedding_blob)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (
                sid,
                mid,
                rel,
                pnum,
                cidx,
                txt,
                embed_model,
                vec.astype(np.float32).tobytes(),
            )
            for (sid, mid, rel, pnum, cidx, txt), vec in zip(pending, vecs)
        ],
    )
    return {"chunks_indexed": len(pending), "embed_model": embed_model}


def retrieve_chunks(
    conn: sqlite3.Connection,
    subject_id: int,
    query: str,
    top_k: int = 6,
    ollama_embed_model: str | None = None,
) -> tuple[list[dict[str, Any]], str]:
    rows = conn.execute(
        """
        SELECT id, rel_path, page_num, text, embed_model, embedding_blob
        FROM rag_chunks
        WHERE subject_id = ?
        """,
        (subject_id,),
    ).fetchall()

    # Auto-index if material_pages exist but rag_chunks haven't been built yet
    if not rows:
        has_pages = conn.execute(
            "SELECT COUNT(*) AS c FROM material_pages WHERE subject_id = ? AND LENGTH(TRIM(text)) >= 20",
            (subject_id,),
        ).fetchone()["c"]
        if int(has_pages) > 0:
            build_rag_index(conn, subject_id=subject_id, ollama_embed_model=ollama_embed_model)
            rows = conn.execute(
                "SELECT id, rel_path, page_num, text, embed_model, embedding_blob FROM rag_chunks WHERE subject_id = ?",
                (subject_id,),
            ).fetchall()
        if not rows:
            return [], "none"

    chunk_embed_model = rows[0]["embed_model"]
    use_ollama = chunk_embed_model.startswith("ollama:")
    q_vecs, q_model = (
        embed_texts_local([query], ollama_embed_model=chunk_embed_model.split(":", 1)[1])
        if use_ollama
        else ([_local_hash_embedding(query)], "local-hash-384")
    )
    q_vec = q_vecs[0] if q_vecs else _local_hash_embedding(query)
    if q_model != chunk_embed_model:
        # Dimension mismatch safety — score using local hash on the fly
        q_vec = _local_hash_embedding(query)
        use_on_the_fly_hash = True
    else:
        use_on_the_fly_hash = False

    q_toks = set(tokenize(query))
    scored: list[tuple[float, dict[str, Any]]] = []
    for r in rows:
        if use_on_the_fly_hash or not r["embedding_blob"]:
            v = _local_hash_embedding(r["text"])
        else:
            raw_blob = r["embedding_blob"]
            v = np.frombuffer(bytes(raw_blob), dtype=np.float32)
            if v.shape[0] != q_vec.shape[0]:
                v = _local_hash_embedding(r["text"])
        cos = float(np.dot(q_vec, v)) if v.shape == q_vec.shape else 0.0

        # Lexical overlap boost so exact CSE terms (e.g. LL(1), A*, BCNF, TCP) always surface
        c_toks = set(tokenize(r["text"]))
        lex = (len(q_toks & c_toks) / len(q_toks)) if q_toks else 0.0
        combined = 0.55 * max(0.0, cos) + 0.45 * lex
        fname = r["rel_path"].split("/")[-1]
        scored.append(
            (
                combined,
                {
                    "id": int(r["id"]),
                    "rel_path": r["rel_path"],
                    "filename": fname,
                    "page_num": int(r["page_num"]),
                    "text": r["text"],
                    "score": round(combined, 4),
                    "cos_score": round(cos, 4),
                    "lexical_score": round(lex, 4),
                },
            )
        )

    scored.sort(key=lambda x: x[0], reverse=True)
    top = [item for _, item in scored[:top_k]]
    return top, q_model


def format_context_block(chunks: list[dict[str, Any]]) -> str:
    blocks = []
    for i, c in enumerate(chunks, start=1):
        blocks.append(f"[SOURCE {i}] File: {c['filename']} | Page: {c['page_num']}\n{c['text']}")
    return "\n\n---\n\n".join(blocks)


def verify_claims_against_sources(answer_text: str, chunks: list[dict[str, Any]]) -> dict[str, Any]:
    """Check generated answer claims and citations against retrieved source text.

    Flags:
      1. Citations referencing filenames/pages that were NOT in the retrieved source set.
      2. Factual sentences whose content tokens have low lexical support (< 0.35) in retrieved text.
    """
    source_corpus_tokens: set[str] = set()
    valid_refs: set[tuple[str, int]] = set()
    valid_files: set[str] = set()
    for c in chunks:
        source_corpus_tokens.update(tokenize(c["text"]))
        fname = c["filename"].lower()
        valid_files.add(fname)
        valid_refs.add((fname, int(c["page_num"])))

    invalid_citations: list[str] = []
    for m in _CITATION_RE.finditer(answer_text):
        cited_file = m.group(1).strip().lower()
        cited_page = int(m.group(2))
        matched = any(
            (cited_file in vf or vf in cited_file) and vp == cited_page
            for vf, vp in valid_refs
        )
        if not matched:
            invalid_citations.append(m.group(0))

    # Split into sentences / bullet claims
    clean_body = _CITATION_RE.sub("", answer_text)
    raw_lines = [ln.strip(" -*•\t") for ln in re.split(r"(?<=[.!?])\s+|\n+", clean_body) if ln.strip()]
    supported = 0
    flagged: list[dict[str, Any]] = []
    for sent in raw_lines:
        # Skip short headings, refusals, or meta-lines
        low = sent.lower()
        if len(sent) < 30 or low.startswith(("note:", "source", "key takeaway", "your uploaded materials")):
            continue
        toks = set(tokenize(sent))
        if len(toks) < 4:
            continue
        overlap = len(toks & source_corpus_tokens) / len(toks)
        if overlap < 0.35:
            flagged.append(
                {
                    "claim": sent[:220],
                    "support_ratio": round(overlap, 2),
                    "reason": "Low token overlap with the retrieved source pages — verify against your notes.",
                }
            )
        else:
            supported += 1

    return {
        "supported_claims": supported,
        "flagged_claims": flagged,
        "invalid_citations": invalid_citations,
        "all_grounded": len(flagged) == 0 and len(invalid_citations) == 0,
        "source_count": len(chunks),
    }
