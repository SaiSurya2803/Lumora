from __future__ import annotations

from pathlib import Path

from docx import Document
from pptx import Presentation

from app.config import config
from app.db import get_conn, init_db
from app.seed import seed_defaults
from app.services.materials import scan_subject_materials


def test_empty_subject_folder_invents_no_topics(tmp_path: Path, monkeypatch):
    mat_dir = tmp_path / "materials"
    mat_dir.mkdir()
    monkeypatch.setenv("EXAM_PILOT_MATERIALS", str(mat_dir))

    db_file = tmp_path / "mat.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'se'").fetchone()["id"]
        res = scan_subject_materials(conn, subj_id, enable_ocr=False)
        assert res["has_files"] is False
        assert res["topics_added"] == 0
        cnt = conn.execute("SELECT COUNT(*) AS c FROM topics WHERE subject_id = ?", (subj_id,)).fetchone()["c"]
        assert int(cnt) == 0


def test_docx_syllabus_and_pptx_extract_grounded_topics(tmp_path: Path, monkeypatch):
    mat_dir = tmp_path / "materials"
    cd_dir = mat_dir / "Compiler Design"
    cd_dir.mkdir(parents=True)
    monkeypatch.setenv("EXAM_PILOT_MATERIALS", str(mat_dir))

    # Create a real DOCX syllabus file
    doc = Document()
    doc.add_paragraph("UNIT I: Lexical Analysis and Finite Automata")
    doc.add_paragraph("Regular Expressions: conversion from regex to NFA and DFA minimization")
    doc.add_paragraph("UNIT II: Syntax Analysis")
    doc.add_paragraph("LL(1) Parsing: FIRST and FOLLOW sets, predictive parsing table")
    doc.save(str(cd_dir / "CD Syllabus.docx"))

    # Create a real PPTX deck
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[0])
    slide.shapes.title.text = "Three Address Code Generation"
    prs.save(str(cd_dir / "Unit-3 TAC.pptx"))

    db_file = tmp_path / "mat2.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
        subj_id = conn.execute("SELECT id FROM subjects WHERE slug = 'cd'").fetchone()["id"]
        res = scan_subject_materials(conn, subj_id, enable_ocr=False)
        assert res["has_files"] is True
        assert res["files_indexed"] == 2
        assert res["topics_added"] >= 2

        topics = [dict(r) for r in conn.execute("SELECT * FROM topics WHERE subject_id = ?", (subj_id,)).fetchall()]
        names = " ".join(t["name"] for t in topics)
        assert "Lexical Analysis" in names
        assert all(t["source_file"] is not None for t in topics)
        # Ensure user edits survive re-scan
        conn.execute("UPDATE topics SET name = 'Custom Renamed Topic', user_edited = 1 WHERE id = ?", (topics[0]["id"],))
        scan_subject_materials(conn, subj_id, enable_ocr=False)
        still_there = conn.execute("SELECT name FROM topics WHERE id = ?", (topics[0]["id"],)).fetchone()["name"]
        assert still_there == "Custom Renamed Topic"
