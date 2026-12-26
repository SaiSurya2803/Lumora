from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest
from docx import Document

from app.db import get_conn, init_db
from app.seed import seed_defaults
from app.services.importer import (
    analyze_and_plan_subject,
    ensure_subject,
    parse_drive_url,
    parse_embedded_folder_entries,
    save_uploaded_file_or_zip,
)
from app.services.planner import overlaps_sleep, parse_hhmm


def test_parse_embedded_folder_entries():
    sample_html = (
        '<a href="https://drive.google.com/drive/folders/1WPyMiv2r7Pcl_eZ3oAhyRHjlppuCfdqG">'
        '<div class="flip-entry-title">Unit-1</div></a>'
        '<a href="https://drive.google.com/file/d/1aQRTaFaocqNGfAdXA9d89pNl-665StS_/view?usp=drive_web">'
        '<div class="flip-entry-title">SE &amp; Agile Syllabus.pdf</div></a>'
        '<a href="https://docs.google.com/document/d/1DocId1234567890/edit">'
        '<div class="flip-entry-title">Notes Doc</div></a>'
    )
    entries = parse_embedded_folder_entries(sample_html)
    assert len(entries) == 3
    assert entries[0]["kind"] == "folder" and entries[0]["name"] == "Unit-1"
    assert entries[1]["kind"] == "file" and entries[1]["name"] == "SE & Agile Syllabus.pdf"
    assert entries[2]["kind"] == "document" and entries[2]["name"] == "Notes Doc"


def test_parse_drive_url_variants_and_rejection():
    assert parse_drive_url("https://drive.google.com/drive/folders/12f1Izg4VHKA1z1mbEfj7AHbRCHNmkU8u") == (
        "folder",
        "12f1Izg4VHKA1z1mbEfj7AHbRCHNmkU8u",
    )
    assert parse_drive_url("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing") == (
        "file",
        "1AbCdEfGhIjKlMnOpQr",
    )
    assert parse_drive_url("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQr") == (
        "file",
        "1AbCdEfGhIjKlMnOpQr",
    )
    assert parse_drive_url("https://docs.google.com/document/d/1DocId123456789/edit") == (
        "file",
        "1DocId123456789",
    )
    with pytest.raises(ValueError, match="Google Drive"):
        parse_drive_url("https://example.com/file.pdf")
    with pytest.raises(ValueError, match="https"):
        parse_drive_url("javascript:alert(1)")


def test_zip_slip_traversal_blocked(tmp_path: Path, monkeypatch):
    mat_dir = tmp_path / "materials"
    mat_dir.mkdir()
    monkeypatch.setenv("EXAM_PILOT_MATERIALS", str(mat_dir))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../../evil.txt", "pwned")
    with pytest.raises(ValueError, match="Unsafe path"):
        save_uploaded_file_or_zip(mat_dir / "Test" / "Uploads", "bad.zip", buf.getvalue())


def test_upload_new_subject_analyzes_indexes_and_plans_before_exam(tmp_path: Path, monkeypatch):
    mat_dir = tmp_path / "materials"
    mat_dir.mkdir()
    monkeypatch.setenv("EXAM_PILOT_MATERIALS", str(mat_dir))

    db_file = tmp_path / "imp.db"
    init_db(db_file)
    with get_conn(db_file) as conn:
        seed_defaults(conn)
        subj = ensure_subject(
            conn,
            new_subject_name="Operating Systems",
            new_short_name="OS",
            new_exam_date="2027-01-15",
        )
        # Create a real DOCX syllabus inside a ZIP upload
        doc_buf = io.BytesIO()
        doc = Document()
        doc.add_paragraph("UNIT I: Process Scheduling and Synchronization")
        doc.add_paragraph("Deadlocks: Banker algorithm, resource allocation graph, prevention")
        doc.add_paragraph("UNIT II: Memory Management")
        doc.add_paragraph("Virtual Memory: paging, TLB, page replacement algorithms")
        doc.save(doc_buf)

        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w") as zf:
            zf.writestr("OS Syllabus.docx", doc_buf.getvalue())
            zf.writestr("notes.txt", "CPU Scheduling uses FCFS, SJF, Round Robin, and Priority scheduling.")
            zf.writestr("ignored.exe", "binary")

        saved, skipped = save_uploaded_file_or_zip(
            mat_dir / subj["folder_name"] / "Uploads", "os_bundle.zip", zbuf.getvalue()
        )
        assert len(saved) == 2
        assert "ignored.exe" in skipped

        res = analyze_and_plan_subject(
            conn, int(subj["id"]), enable_ocr=False, auto_plan=True, from_date="2026-12-27"
        )
        assert res["scan"]["files_indexed"] == 2
        assert res["scan"]["topics_added"] >= 2
        assert res["rag_index"]["chunks_indexed"] >= 1
        assert res["replan"] is not None

        # Verify newly extracted OS topics were actually scheduled before 2027-01-15 and outside sleep!
        os_blocks = conn.execute(
            "SELECT plan_date, start_time, break_end_time FROM study_blocks WHERE subject_id = ?",
            (subj["id"],),
        ).fetchall()
        assert len(os_blocks) >= 2
        ss, se = parse_hhmm("23:30"), parse_hhmm("07:00")
        for b in os_blocks:
            assert b["plan_date"] < "2027-01-15"
            assert not overlaps_sleep(parse_hhmm(b["start_time"]), parse_hhmm(b["break_end_time"]), ss, se)
