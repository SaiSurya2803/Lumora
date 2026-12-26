from __future__ import annotations

import os
import re
import sqlite3
from pathlib import Path
from typing import Any

from ..config import config

SUPPORTED_EXTS = {
    ".pdf",
    ".pptx",
    ".docx",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".bmp",
    ".txt",
    ".md",
    ".py",
    ".c",
    ".pl",
}

SKIP_DIRS = {".vscode", "__pycache__", ".git", "node_modules"}

_OCR_ENGINE: Any = None
_OCR_TRIED = False


def _get_ocr_engine() -> Any:
    global _OCR_ENGINE, _OCR_TRIED
    if _OCR_TRIED:
        return _OCR_ENGINE
    _OCR_TRIED = True
    try:
        from rapidocr_onnxruntime import RapidOCR

        _OCR_ENGINE = RapidOCR()
    except Exception:
        _OCR_ENGINE = None
    return _OCR_ENGINE


def run_ocr_on_image_bytes(img_bytes: bytes) -> str:
    engine = _get_ocr_engine()
    if engine is None:
        return ""
    try:
        result, _ = engine(img_bytes)
        if not result:
            return ""
        lines = [item[1].strip() for item in result if len(item) >= 2 and item[1].strip()]
        return "\n".join(lines)
    except Exception:
        return ""


def _should_skip_file(path: Path) -> bool:
    name = path.name
    if name.startswith("~$") or name.startswith("~WRL") or name.startswith("."):
        return True
    if name.lower() in {"thumbs.db", "desktop.ini"}:
        return True
    if path.suffix.lower() == ".tmp":
        return True
    return False


def extract_pdf_pages(path: Path, enable_ocr: bool = True) -> list[tuple[int, str, bool]]:
    import fitz  # PyMuPDF

    pages: list[tuple[int, str, bool]] = []
    with fitz.open(str(path)) as doc:
        for i, page in enumerate(doc):
            txt = (page.get_text("text") or "").strip()
            ocr_used = False
            if enable_ocr and len(txt) < 40:
                # Try OCR for scanned pages
                try:
                    pix = page.get_pixmap(dpi=150)
                    ocr_txt = run_ocr_on_image_bytes(pix.tobytes("png"))
                    if ocr_txt and len(ocr_txt) > len(txt):
                        txt = ocr_txt
                        ocr_used = True
                except Exception:
                    pass
            pages.append((i + 1, txt, ocr_used))
    return pages


def extract_pptx_pages(path: Path) -> list[tuple[int, str, bool]]:
    from pptx import Presentation

    prs = Presentation(str(path))
    pages: list[tuple[int, str, bool]] = []
    for idx, slide in enumerate(prs.slides, start=1):
        chunks: list[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                t = shape.text_frame.text.strip()
                if t:
                    chunks.append(t)
            if shape.has_table:
                for row in shape.table.rows:
                    row_txt = " | ".join(c.text.strip() for c in row.cells if c.text.strip())
                    if row_txt:
                        chunks.append(row_txt)
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            nt = slide.notes_slide.notes_text_frame.text.strip()
            if nt:
                chunks.append(f"[Speaker Notes] {nt}")
        pages.append((idx, "\n".join(chunks), False))
    return pages


def extract_docx_pages(path: Path) -> list[tuple[int, str, bool]]:
    from docx import Document

    doc = Document(str(path))
    blocks: list[str] = []
    for p in doc.paragraphs:
        t = p.text.strip()
        if t:
            blocks.append(t)
    for tbl in doc.tables:
        for row in tbl.rows:
            row_txt = " | ".join(c.text.strip() for c in row.cells if c.text.strip())
            if row_txt:
                blocks.append(row_txt)

    # Group into logical pages (~2200 chars each) so citations have meaningful page numbers
    pages: list[tuple[int, str, bool]] = []
    buf: list[str] = []
    buf_len = 0
    page_num = 1
    for blk in blocks:
        if buf and buf_len + len(blk) > 2200:
            pages.append((page_num, "\n".join(buf), False))
            page_num += 1
            buf = [blk]
            buf_len = len(blk)
        else:
            buf.append(blk)
            buf_len += len(blk)
    if buf:
        pages.append((page_num, "\n".join(buf), False))
    if not pages:
        pages.append((1, "", False))
    return pages


def extract_image_page(path: Path, enable_ocr: bool = True) -> list[tuple[int, str, bool]]:
    if not enable_ocr:
        return [(1, "", False)]
    data = path.read_bytes()
    txt = run_ocr_on_image_bytes(data)
    return [(1, txt, bool(txt))]


def extract_text_page(path: Path) -> list[tuple[int, str, bool]]:
    txt = path.read_text(encoding="utf-8", errors="replace").strip()
    return [(1, txt, False)]


def extract_file(path: Path, enable_ocr: bool = True) -> list[tuple[int, str, bool]]:
    ext = path.suffix.lower()
    if ext == ".pdf":
        return extract_pdf_pages(path, enable_ocr=enable_ocr)
    if ext == ".pptx":
        return extract_pptx_pages(path)
    if ext == ".docx":
        return extract_docx_pages(path)
    if ext in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
        return extract_image_page(path, enable_ocr=enable_ocr)
    return extract_text_page(path)


_UNIT_RE = re.compile(
    r"^\s*(?:UNIT|MODULE|CHAPTER)\s*[-–:]?\s*([IVX\d]+)\s*[-–:.]?\s*(.*)$",
    re.IGNORECASE,
)


def _clean_topic_title(raw: str) -> str:
    s = re.sub(r"\s+", " ", raw).strip(" -–:•\t.,;")
    return s[:160]


def _extract_topics_from_syllabus_text(
    pages: list[tuple[int, str, bool]],
    source_file: str,
) -> list[dict[str, Any]]:
    """Parse real syllabus text strictly from the document — never invent topics."""
    extracted: list[dict[str, Any]] = []
    seen: set[str] = set()
    current_unit = "General"

    for page_num, text, _ in pages:
        for raw_line in text.splitlines():
            line = re.sub(r"\s+", " ", raw_line).strip()
            if not line or len(line) < 4:
                continue
            m = _UNIT_RE.match(line)
            if m:
                unit_id = m.group(1).upper()
                rest = _clean_topic_title(m.group(2))
                current_unit = f"Unit {unit_id}"
                if rest and len(rest) >= 4:
                    # Split unit header title if concise, or keep before colon/semicolon
                    head = re.split(r"[;:]", rest)[0].strip()
                    title = _clean_topic_title(f"{current_unit}: {head}" if head else line)
                    if title.lower() not in seen and len(title) >= 6:
                        seen.add(title.lower())
                        extracted.append(
                            {
                                "name": title,
                                "unit": current_unit,
                                "source_file": source_file,
                                "source_page": page_num,
                                "size_blocks": 2.0,
                            }
                        )
                continue

            # Ignore boilerplate lines
            low = line.lower()
            if any(
                skip in low
                for skip in (
                    "course objective",
                    "course outcome",
                    "text book",
                    "reference book",
                    "semester",
                    "credits",
                    "hours",
                    "prerequisite",
                    "department of",
                )
            ):
                continue

            # Extract colon/comma topic chunks only if we're inside a recognized Unit section
            if current_unit != "General" and (":" in line or "," in line or ";" in line) and len(line) >= 18:
                parts = re.split(r"[:;]", line, maxsplit=1)
                candidate = _clean_topic_title(parts[0])
                if 5 <= len(candidate) <= 95 and not candidate.isdigit():
                    # Avoid duplicate generic labels
                    if candidate.lower() not in seen and not candidate.lower().startswith("co"):
                        seen.add(candidate.lower())
                        extracted.append(
                            {
                                "name": candidate,
                                "unit": current_unit,
                                "source_file": source_file,
                                "source_page": page_num,
                                "size_blocks": 1.0,
                            }
                        )
                        if len(extracted) >= 40:
                            return extracted
    return extracted


def _extract_topics_from_filenames(
    materials_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Fallback grounded ONLY in actual filenames/folders present in ./materials/<subject>/."""
    extracted: list[dict[str, Any]] = []
    seen: set[str] = set()
    for m in materials_rows:
        rel = m["rel_path"]
        fname = Path(m["filename"]).stem
        # Skip raw WhatsApp image names as syllabus topics (they're still indexed for OCR/QA!)
        if fname.lower().startswith("whatsapp image"):
            continue
        # Detect unit from folder path or filename
        unit = "General"
        um = re.search(r"unit[\s\-_]*([ivx\d]+)", rel, re.IGNORECASE)
        if um:
            unit = f"Unit {um.group(1).upper()}"
        elif "lab" in rel.lower():
            unit = "Lab"
        elif "paper" in rel.lower() or "qp" in rel.lower() or "pyq" in rel.lower():
            unit = "Previous Papers"
        elif "imp" in rel.lower() or "question bank" in rel.lower():
            unit = "Question Bank"

        title = _clean_topic_title(re.sub(r"[_\-]+", " ", fname))
        if len(title) < 3 or title.lower() in seen:
            continue
        seen.add(title.lower())
        extracted.append(
            {
                "name": title,
                "unit": unit,
                "source_file": rel,
                "source_page": 1,
                "size_blocks": 1.0 if m["page_count"] < 15 else min(3.0, round(m["page_count"] / 20.0, 1)),
            }
        )
    return extracted[:40]


def scan_subject_materials(
    conn: sqlite3.Connection,
    subject_id: int,
    enable_ocr: bool = True,
) -> dict[str, Any]:
    subj = conn.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    if subj is None:
        raise KeyError(f"Subject {subject_id} not found")

    folder = config.materials_dir / subj["folder_name"]
    if not folder.exists() or not folder.is_dir():
        return {
            "subject_id": subject_id,
            "subject_name": subj["name"],
            "folder": str(folder),
            "has_files": False,
            "message": f"No folder found at ./materials/{subj['folder_name']}/. Add files and re-scan — no topics were invented.",
            "files_indexed": 0,
            "files_skipped": 0,
            "files_errored": 0,
            "topics_added": 0,
        }

    found_files: list[Path] = []
    skipped = 0
    for root, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fname in files:
            fpath = Path(root) / fname
            if _should_skip_file(fpath) or fpath.suffix.lower() not in SUPPORTED_EXTS:
                skipped += 1
                continue
            found_files.append(fpath)

    if not found_files:
        return {
            "subject_id": subject_id,
            "subject_name": subj["name"],
            "folder": str(folder),
            "has_files": False,
            "message": f"Folder ./materials/{subj['folder_name']}/ exists but has no supported files yet. No topics were invented.",
            "files_indexed": 0,
            "files_skipped": skipped,
            "files_errored": 0,
            "topics_added": 0,
        }

    indexed = 0
    errored = 0
    syllabus_topics: list[dict[str, Any]] = []
    indexed_records: list[dict[str, Any]] = []
    seen_rel_paths: set[str] = set()

    materials_root_resolved = config.materials_dir.resolve()
    for fpath in sorted(found_files):
        rel_path = fpath.resolve().relative_to(materials_root_resolved).as_posix()
        seen_rel_paths.add(rel_path)
        st = fpath.stat()

        existing = conn.execute(
            "SELECT id, mtime, size_bytes, status, page_count FROM materials WHERE rel_path = ?",
            (rel_path,),
        ).fetchone()
        if (
            existing is not None
            and abs(float(existing["mtime"]) - st.st_mtime) < 1.0
            and int(existing["size_bytes"]) == st.st_size
            and existing["status"] == "indexed"
        ):
            indexed_records.append(
                {
                    "rel_path": rel_path,
                    "filename": fpath.name,
                    "page_count": int(existing["page_count"]),
                }
            )
            if "syllabus" in fpath.name.lower():
                pages_db = conn.execute(
                    "SELECT page_num, text, ocr_used FROM material_pages WHERE material_id = ? ORDER BY page_num",
                    (existing["id"],),
                ).fetchall()
                syllabus_topics.extend(
                    _extract_topics_from_syllabus_text(
                        [(int(r["page_num"]), r["text"], bool(r["ocr_used"])) for r in pages_db],
                        rel_path,
                    )
                )
            indexed += 1
            continue

        try:
            pages = extract_file(fpath, enable_ocr=enable_ocr)
            total_len = sum(len(t) for _, t, _ in pages)
            ocr_used = 1 if any(o for _, _, o in pages) else 0
            status = "indexed" if total_len > 0 else "empty"
            empty_msg: str | None = None
            if status == "empty":
                if enable_ocr and _get_ocr_engine() is None:
                    empty_msg = (
                        "No selectable text found. OCR is unavailable on cloud deployment — "
                        "use a text-based PDF/PPTX/DOCX or run locally via start.ps1."
                    )
                else:
                    empty_msg = "No extractable text found in this file."

            conn.execute(
                """
                INSERT INTO materials
                    (subject_id, rel_path, filename, file_type, page_count, size_bytes, mtime,
                     extracted_text_len, ocr_used, status, error_message, indexed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ON CONFLICT(rel_path) DO UPDATE SET
                    page_count = excluded.page_count,
                    size_bytes = excluded.size_bytes,
                    mtime = excluded.mtime,
                    extracted_text_len = excluded.extracted_text_len,
                    ocr_used = excluded.ocr_used,
                    status = excluded.status,
                    error_message = excluded.error_message,
                    indexed_at = datetime('now')
                """,
                (
                    subject_id,
                    rel_path,
                    fpath.name,
                    fpath.suffix.lower().lstrip("."),
                    len(pages),
                    st.st_size,
                    st.st_mtime,
                    total_len,
                    ocr_used,
                    status,
                    empty_msg,
                ),
            )
            mat_row = conn.execute("SELECT id FROM materials WHERE rel_path = ?", (rel_path,)).fetchone()
            mat_id = int(mat_row["id"])
            conn.execute("DELETE FROM material_pages WHERE material_id = ?", (mat_id,))
            conn.executemany(
                """
                INSERT INTO material_pages (material_id, subject_id, page_num, text, ocr_used)
                VALUES (?, ?, ?, ?, ?)
                """,
                [(mat_id, subject_id, pnum, txt, 1 if used else 0) for pnum, txt, used in pages],
            )
            indexed_records.append(
                {"rel_path": rel_path, "filename": fpath.name, "page_count": len(pages)}
            )
            if "syllabus" in fpath.name.lower():
                syllabus_topics.extend(_extract_topics_from_syllabus_text(pages, rel_path))
            indexed += 1
        except Exception as exc:
            errored += 1
            conn.execute(
                """
                INSERT INTO materials
                    (subject_id, rel_path, filename, file_type, page_count, size_bytes, mtime,
                     extracted_text_len, ocr_used, status, error_message, indexed_at)
                VALUES (?, ?, ?, ?, 0, ?, ?, 0, 0, 'error', ?, datetime('now'))
                ON CONFLICT(rel_path) DO UPDATE SET
                    status = 'error',
                    error_message = excluded.error_message,
                    indexed_at = datetime('now')
                """,
                (
                    subject_id,
                    rel_path,
                    fpath.name,
                    fpath.suffix.lower().lstrip("."),
                    st.st_size,
                    st.st_mtime,
                    str(exc)[:300],
                ),
            )

    # Remove stale material rows for files deleted from local disk.
    # Skip on Vercel serverless because `/tmp/materials` is ephemeral and cold-starts empty,
    # so pruning would wipe previously indexed Neon Postgres materials, pages, and RAG chunks.
    if not os.getenv("VERCEL"):
        existing_all = conn.execute(
            "SELECT id, rel_path FROM materials WHERE subject_id = ?", (subject_id,)
        ).fetchall()
        for row in existing_all:
            if row["rel_path"] not in seen_rel_paths:
                conn.execute("DELETE FROM materials WHERE id = ?", (row["id"],))

    # Build grounded topic list: prefer parsed syllabus topics, else actual material file names
    # Never overwrite user-edited topics!
    candidates = syllabus_topics if syllabus_topics else _extract_topics_from_filenames(indexed_records)
    topics_added = 0
    for c in candidates:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO topics
                (subject_id, name, unit, size_blocks, status, source_file, source_page, user_edited)
            VALUES (?, ?, ?, ?, 'not_started', ?, ?, 0)
            """,
            (
                subject_id,
                c["name"],
                c["unit"],
                c["size_blocks"],
                c["source_file"],
                c["source_page"],
            ),
        )
        if cur.rowcount > 0:
            topics_added += 1

    return {
        "subject_id": subject_id,
        "subject_name": subj["name"],
        "folder": str(folder),
        "has_files": True,
        "message": f"Indexed {indexed} file(s), added {topics_added} topic(s) strictly from your materials.",
        "files_indexed": indexed,
        "files_skipped": skipped,
        "files_errored": errored,
        "topics_added": topics_added,
        "ocr_available": _get_ocr_engine() is not None,
    }


def scan_all_materials(conn: sqlite3.Connection, enable_ocr: bool = True) -> dict[str, Any]:
    subjects = conn.execute("SELECT id, name, folder_name FROM subjects ORDER BY exam_date ASC").fetchall()
    results = []
    missing_subjects = []
    for s in subjects:
        r = scan_subject_materials(conn, int(s["id"]), enable_ocr=enable_ocr)
        results.append(r)
        if not r["has_files"]:
            missing_subjects.append(s["name"])
    return {
        "results": results,
        "missing_subjects": missing_subjects,
        "ocr_available": _get_ocr_engine() is not None,
    }
