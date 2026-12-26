from __future__ import annotations

import json
import re
import shutil
import sqlite3
import subprocess
import time
import zipfile
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx

from ..config import config
from ..db import get_all_settings
from .materials import SUPPORTED_EXTS, scan_subject_materials
from .planner import replan_schedule
from .rag import build_rag_index

_DRIVE_FOLDER_RE = re.compile(r"/folders/([a-zA-Z0-9_-]{10,})")
_DRIVE_FILE_RE = re.compile(r"/file/d/([a-zA-Z0-9_-]{10,})")
_DRIVE_DOC_RE = re.compile(r"/(?:document|presentation|spreadsheets)/d/([a-zA-Z0-9_-]{10,})")

GOOGLE_DOC_EXPORTS = {
    "application/vnd.google-apps.document": (".docx", "docx"),
    "application/vnd.google-apps.presentation": (".pptx", "pptx"),
    "application/vnd.google-apps.spreadsheet": (".xlsx", "xlsx"),
}


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.strip().lower()).strip("-")
    return s[:40] or "subject"


def sanitize_filename(name: str) -> str:
    base = Path(name).name.strip()
    for ch in '<>:"/\\|?*':
        base = base.replace(ch, "_")
    base = base.strip(". ")
    if not base:
        raise ValueError("Invalid filename.")
    return base[:180]


def sanitize_folder_name(name: str) -> str:
    cleaned = name.strip()
    for ch in '<>:"/\\|?*':
        cleaned = cleaned.replace(ch, "_")
    cleaned = cleaned.replace("..", "").strip(". /\\")
    if not cleaned:
        raise ValueError("Invalid folder name.")
    return cleaned[:100]


def ensure_subject(
    conn: sqlite3.Connection,
    subject_id: int | None = None,
    new_subject_name: str | None = None,
    new_short_name: str | None = None,
    new_exam_date: str | None = None,
) -> sqlite3.Row:
    if subject_id is not None:
        row = conn.execute("SELECT * FROM subjects WHERE id = ?", (subject_id,)).fetchone()
        if row is None:
            raise KeyError(f"Subject {subject_id} not found.")
        return row

    if not new_subject_name or not new_subject_name.strip():
        raise ValueError("Select an existing subject or provide a new subject name.")

    name = new_subject_name.strip()
    short = (new_short_name or "".join(w[0] for w in name.split()[:3]) or name[:6]).upper()[:12]
    exam_d = (new_exam_date or "").strip()
    if not exam_d:
        raise ValueError("Provide an exam date (YYYY-MM-DD) for the new subject.")
    date.fromisoformat(exam_d)

    folder_name = sanitize_folder_name(name)
    base_slug = slugify(name)
    slug = base_slug
    idx = 2
    while conn.execute("SELECT 1 FROM subjects WHERE slug = ?", (slug,)).fetchone():
        slug = f"{base_slug}-{idx}"
        idx += 1

    colors = ["#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15", "#2dd4bf", "#818cf8"]
    cnt = int(conn.execute("SELECT COUNT(*) AS c FROM subjects").fetchone()["c"])
    color = colors[cnt % len(colors)]

    cur = conn.execute(
        """
        INSERT INTO subjects (slug, name, short_name, exam_date, folder_name, color, is_elective)
        VALUES (?, ?, ?, ?, ?, ?, 0)
        """,
        (slug, name, short, exam_d, folder_name, color),
    )
    return conn.execute("SELECT * FROM subjects WHERE id = ?", (int(cur.lastrowid),)).fetchone()


def save_uploaded_file_or_zip(
    dest_dir: Path,
    original_name: str,
    raw_bytes: bytes,
    max_file_bytes: int = 100 * 1024 * 1024,
) -> tuple[list[str], list[str]]:
    """Save a single uploaded file or safely extract supported files from a ZIP.

    Protects against zip-slip path traversal (`..` or absolute paths inside archives).
    Returns (saved_rel_paths, skipped_names).
    """
    if len(raw_bytes) > max_file_bytes:
        raise ValueError(f"File '{original_name}' exceeds {max_file_bytes // (1024 * 1024)} MB limit.")

    safe_name = sanitize_filename(original_name)
    dest_dir.mkdir(parents=True, exist_ok=True)
    saved: list[str] = []
    skipped: list[str] = []
    ext = Path(safe_name).suffix.lower()

    if ext == ".zip":
        import io

        root_resolved = dest_dir.resolve()
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                member_path = Path(info.filename)
                if member_path.is_absolute() or ".." in member_path.parts:
                    raise ValueError(f"Unsafe path inside ZIP archive blocked: {info.filename}")
                if member_path.name.startswith(".") or member_path.name.startswith("~$") or member_path.name.startswith("~WRL"):
                    skipped.append(info.filename)
                    continue
                if member_path.suffix.lower() not in SUPPORTED_EXTS:
                    skipped.append(info.filename)
                    continue
                target = (root_resolved / member_path).resolve()
                try:
                    target.relative_to(root_resolved)
                except ValueError:
                    raise ValueError(f"Unsafe path inside ZIP archive blocked: {info.filename}")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(zf.read(info))
                saved.append(target.relative_to(config.materials_dir).as_posix())
        return saved, skipped

    if ext not in SUPPORTED_EXTS:
        skipped.append(original_name)
        return saved, skipped

    target = (dest_dir / safe_name).resolve()
    target.relative_to(dest_dir.resolve())
    target.write_bytes(raw_bytes)
    saved.append(target.relative_to(config.materials_dir).as_posix())
    return saved, skipped


def parse_drive_url(url: str) -> tuple[str, str]:
    """Parse a Google Drive URL into ('folder' | 'file', item_id)."""
    raw = url.strip()
    if not raw:
        raise ValueError("Paste a Google Drive folder or file link.")
    parsed = urlparse(raw)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("URL must start with https:// or http://.")
    host = (parsed.hostname or "").lower()
    if host not in {"drive.google.com", "docs.google.com"}:
        raise ValueError("Only Google Drive / Google Docs links (drive.google.com, docs.google.com) are supported.")

    m_folder = _DRIVE_FOLDER_RE.search(parsed.path)
    if m_folder:
        return "folder", m_folder.group(1)
    m_file = _DRIVE_FILE_RE.search(parsed.path) or _DRIVE_DOC_RE.search(parsed.path)
    if m_file:
        return "file", m_file.group(1)
    qs = parse_qs(parsed.query)
    if "id" in qs and qs["id"] and len(qs["id"][0]) >= 10:
        return "file", qs["id"][0]

    raise ValueError("Could not extract a Google Drive file or folder ID from that link.")


def _run_gdrive(args: list[str], retries: int = 4) -> subprocess.CompletedProcess[str] | None:
    bin_path = shutil.which("gdrive")
    if not bin_path:
        return None
    delay = 1.5
    res: subprocess.CompletedProcess[str] | None = None
    for _ in range(retries):
        res = subprocess.run(
            [bin_path, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        if res.returncode == 0:
            return res
        comb = (res.stdout or "") + (res.stderr or "")
        if any(k in comb for k in ("rateLimitExceeded", "RATE_LIMIT_EXCEEDED", "Quota exceeded", "429")):
            time.sleep(min(delay, 10.0))
            delay *= 1.6
            continue
        return res
    return res


def _download_drive_via_cli(kind: str, item_id: str, dest_dir: Path, max_files: int = 120) -> dict[str, Any]:
    """Download using authenticated `gdrive` CLI when available."""
    downloaded: list[str] = []
    skipped: list[str] = []
    failed: list[str] = []

    def _download_one_file(fid: str, name: str, mime: str, out_dir: Path) -> None:
        if len(downloaded) >= max_files:
            skipped.append(name)
            return
        safe_name = sanitize_filename(name)
        if safe_name.startswith(("~$", "~WRL", ".")):
            skipped.append(name)
            return
        out_dir.mkdir(parents=True, exist_ok=True)
        if mime in GOOGLE_DOC_EXPORTS:
            ext, fmt = GOOGLE_DOC_EXPORTS[mime]
            out_path = out_dir / (safe_name if safe_name.lower().endswith(ext) else safe_name + ext)
            r = _run_gdrive(["readonly", "export", fid, str(out_path), "--format", fmt])
        else:
            ext = Path(safe_name).suffix.lower()
            if ext and ext not in SUPPORTED_EXTS:
                skipped.append(name)
                return
            out_path = out_dir / safe_name
            r = _run_gdrive(["readonly", "download", fid, "--out", str(out_path)])
        if r is not None and r.returncode == 0 and out_path.exists():
            downloaded.append(out_path.relative_to(config.materials_dir).as_posix())
        else:
            failed.append(name)

    if kind == "file":
        info_res = _run_gdrive(["readonly", "info", item_id, "--json"])
        if info_res is None:
            return {"available": False}
        if info_res.returncode != 0:
            err = (info_res.stderr or info_res.stdout).strip()
            return {"available": True, "ok": False, "error": err}
        info = json.loads(info_res.stdout)
        _download_one_file(item_id, info.get("name", f"drive_{item_id}.pdf"), info.get("mimeType", ""), dest_dir)
        return {"available": True, "ok": len(downloaded) > 0, "downloaded": downloaded, "skipped": skipped, "failed": failed}

    # Recursive folder download
    def _walk(fid: str, cur_dir: Path, depth: int = 0) -> tuple[bool, str]:
        if depth > 4 or len(downloaded) >= max_files:
            return True, ""
        ls_res = _run_gdrive(["readonly", "ls", fid, "--max", "200", "--json"])
        if ls_res is None:
            return False, "gdrive unavailable"
        if ls_res.returncode != 0:
            return False, (ls_res.stderr or ls_res.stdout).strip()
        data = json.loads(ls_res.stdout)
        items = data.get("files") or data.get("items") or (data if isinstance(data, list) else [])
        for it in items:
            iid = it.get("id")
            iname = it.get("name", "")
            imime = it.get("mimeType", "")
            if not iid or not iname:
                continue
            if imime == "application/vnd.google-apps.folder":
                _walk(iid, cur_dir / sanitize_folder_name(iname), depth + 1)
            else:
                _download_one_file(iid, iname, imime, cur_dir)
        return True, ""

    ok, err = _walk(item_id, dest_dir)
    if not ok and not downloaded:
        return {"available": True, "ok": False, "error": err}
    return {"available": True, "ok": len(downloaded) > 0, "downloaded": downloaded, "skipped": skipped, "failed": failed}


def _download_public_drive_file(file_id: str, dest_dir: Path) -> dict[str, Any]:
    """Download an openly shared single Google Drive file via standard public HTTPS URL.

    Never bypasses logins, permissions, or anti-bot gates: if an HTML login/CAPTCHA/error
    page is returned, stops and tells the user to upload the file directly.
    """
    url = f"https://drive.google.com/uc?export=download&id={file_id}"
    try:
        with httpx.Client(follow_redirects=True, timeout=45.0) as client:
            resp = client.get(url)
    except httpx.HTTPError as exc:
        raise ValueError(f"Could not reach Google Drive ({type(exc).__name__}). Check your internet or upload the file directly.") from exc

    if resp.status_code != 200:
        raise ValueError(
            f"Google Drive returned HTTP {resp.status_code}. Make sure the file is shared as 'Anyone with the link' or upload it directly."
        )

    ctype = resp.headers.get("content-type", "").lower()
    if "text/html" in ctype:
        body_low = resp.text[:4000].lower()
        if any(k in body_low for k in ("accounts.google.com", "sign in", "request access", "captcha", "verify you are human")):
            raise ValueError(
                "This Google Drive link requires sign-in, permission, or verification. ExamPilot will not bypass access controls — please download the file and upload it directly."
            )
        raise ValueError(
            "Google Drive returned a web confirmation page instead of a direct file download (common for large files). Please download the file and upload it directly."
        )

    # Extract filename from Content-Disposition if provided
    cd = resp.headers.get("content-disposition", "")
    m = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)"?', cd, re.IGNORECASE)
    fname = sanitize_filename(m.group(1)) if m else f"drive_{file_id}.pdf"
    saved, skipped = save_uploaded_file_or_zip(dest_dir, fname, resp.content)
    return {"downloaded": saved, "skipped": skipped, "failed": []}


def download_drive_link(kind: str, item_id: str, dest_dir: Path) -> dict[str, Any]:
    """Import a Drive file or folder via `gdrive` CLI first, else standard public HTTPS for single files."""
    cli_res = _download_drive_via_cli(kind, item_id, dest_dir)
    if cli_res.get("available") and cli_res.get("ok"):
        return cli_res

    if kind == "file":
        return _download_public_drive_file(item_id, dest_dir)

    cli_err = cli_res.get("error", "") if cli_res.get("available") else "No authenticated Google Drive CLI is configured on this machine."
    raise ValueError(
        f"Could not access this Google Drive folder ({cli_err}). "
        "To import an external folder, connect Google Drive or download the folder as a ZIP and upload it directly using the File / ZIP Upload option."
    )


def analyze_and_plan_subject(
    conn: sqlite3.Connection,
    subject_id: int,
    enable_ocr: bool = True,
    auto_plan: bool = True,
    from_date: str | None = None,
) -> dict[str, Any]:
    """Full pipeline: extract pages (with OCR) -> grounded topics -> rebuild RAG index -> adaptive replan."""
    scan_res = scan_subject_materials(conn, subject_id, enable_ocr=enable_ocr)
    embed_model = str(get_all_settings(conn).get("ollama_embed_model", "nomic-embed-text"))
    rag_res = build_rag_index(conn, subject_id=subject_id, ollama_embed_model=embed_model)

    stats_row = conn.execute(
        """
        SELECT COUNT(*) AS files, COALESCE(SUM(page_count), 0) AS pages,
               COALESCE(SUM(ocr_used), 0) AS ocr_files,
               COALESCE(SUM(extracted_text_len), 0) AS text_chars
        FROM materials
        WHERE subject_id = ?
        """,
        (subject_id,),
    ).fetchone()

    replan_res = None
    if auto_plan:
        start_d = from_date or max("2026-12-27", date.today().isoformat())
        replan_res = replan_schedule(conn, from_date_str=start_d, trigger="material_import")

    return {
        "scan": scan_res,
        "rag_index": rag_res,
        "totals": {
            "files": int(stats_row["files"] or 0),
            "pages": int(stats_row["pages"] or 0),
            "ocr_files": int(stats_row["ocr_files"] or 0),
            "text_chars": int(stats_row["text_chars"] or 0),
        },
        "replan": replan_res,
    }
