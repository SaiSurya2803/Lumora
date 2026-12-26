"""Download study materials from Google Drive folder into ./materials/ using `gdrive` CLI.

Throttles API calls and retries on 403/429 rateLimitExceeded errors.
Skips temp files (~WRL*, ~$*) and editor folders (.vscode).
Resumes cleanly by skipping files that already exist with matching size.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

GDRIVE_BIN = shutil.which("gdrive") or "gdrive"
ROOT_FOLDER_ID = "12f1Izg4VHKA1z1mbEfj7AHbRCHNmkU8u"
DEST_ROOT = Path(__file__).resolve().parents[1] / "materials"

SKIP_NAMES = {".vscode", ".DS_Store", "Thumbs.db"}
GOOGLE_DOC_EXPORTS = {
    "application/vnd.google-apps.document": (".docx", "docx"),
    "application/vnd.google-apps.presentation": (".pptx", "pptx"),
    "application/vnd.google-apps.spreadsheet": (".xlsx", "xlsx"),
}


def run_gdrive(args: list[str], retries: int = 8) -> subprocess.CompletedProcess[str]:
    delay = 2.0
    for attempt in range(1, retries + 1):
        res = subprocess.run(
            [GDRIVE_BIN, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if res.returncode == 0:
            return res
        combined = (res.stdout or "") + "\n" + (res.stderr or "")
        if "rateLimitExceeded" in combined or "RATE_LIMIT_EXCEEDED" in combined or "429" in combined or "Quota exceeded" in combined:
            wait = min(delay, 25.0)
            print(f"  [rate-limit] attempt {attempt}/{retries}, sleeping {wait:.1f}s...", flush=True)
            time.sleep(wait)
            delay *= 1.6
            continue
        return res
    return res


def list_folder(folder_id: str) -> list[dict]:
    time.sleep(0.25)
    res = run_gdrive(["readonly", "ls", folder_id, "--max", "200", "--json"])
    if res.returncode != 0:
        print(f"  [ERROR] ls {folder_id}: {res.stderr.strip() or res.stdout.strip()}", flush=True)
        return []
    data = json.loads(res.stdout)
    if isinstance(data, dict):
        return data.get("files") or data.get("items") or []
    return data if isinstance(data, list) else []


def should_skip(name: str) -> bool:
    if name in SKIP_NAMES:
        return True
    if name.startswith("~WRL") or name.startswith("~$") or name.endswith(".tmp"):
        return True
    return False


def download_tree(folder_id: str, local_dir: Path, stats: dict[str, int]) -> None:
    local_dir.mkdir(parents=True, exist_ok=True)
    items = list_folder(folder_id)
    for item in items:
        item_id = item.get("id")
        name = item.get("name", "").strip()
        mime = item.get("mimeType", "")
        size_raw = item.get("size")
        try:
            expected_size = int(size_raw) if size_raw is not None else 0
        except (ValueError, TypeError):
            expected_size = 0

        if not item_id or not name or should_skip(name):
            stats["skipped"] += 1
            continue

        # Sanitize Windows-illegal filename chars
        safe_name = name
        for ch in '<>:"/\\|?*':
            safe_name = safe_name.replace(ch, "_")

        if mime == "application/vnd.google-apps.folder":
            print(f"[DIR] {local_dir.relative_to(DEST_ROOT.parent) / safe_name}", flush=True)
            download_tree(item_id, local_dir / safe_name, stats)
            continue

        if mime in GOOGLE_DOC_EXPORTS:
            ext, fmt = GOOGLE_DOC_EXPORTS[mime]
            out_path = local_dir / (safe_name if safe_name.lower().endswith(ext) else safe_name + ext)
            if out_path.exists() and out_path.stat().st_size > 0:
                stats["existing"] += 1
                continue
            time.sleep(0.25)
            res = run_gdrive(["readonly", "export", item_id, str(out_path), "--format", fmt])
            if res.returncode == 0:
                print(f"  [EXPORTED] {out_path.relative_to(DEST_ROOT)}", flush=True)
                stats["downloaded"] += 1
            else:
                print(f"  [FAIL] export {name}: {res.stderr.strip() or res.stdout.strip()}", flush=True)
                stats["failed"] += 1
            continue

        out_path = local_dir / safe_name
        if out_path.exists() and expected_size > 0 and out_path.stat().st_size == expected_size:
            stats["existing"] += 1
            continue
        if out_path.exists() and expected_size == 0 and out_path.stat().st_size > 0:
            stats["existing"] += 1
            continue

        time.sleep(0.2)
        res = run_gdrive(["readonly", "download", item_id, "--out", str(out_path)])
        if res.returncode == 0:
            print(f"  [OK] {out_path.relative_to(DEST_ROOT)} ({expected_size} B)", flush=True)
            stats["downloaded"] += 1
        else:
            print(f"  [FAIL] download {name}: {res.stderr.strip() or res.stdout.strip()}", flush=True)
            stats["failed"] += 1


def main() -> int:
    DEST_ROOT.mkdir(parents=True, exist_ok=True)
    stats = {"downloaded": 0, "existing": 0, "skipped": 0, "failed": 0}
    print(f"Downloading Drive folder {ROOT_FOLDER_ID} -> {DEST_ROOT}", flush=True)
    download_tree(ROOT_FOLDER_ID, DEST_ROOT, stats)
    print(f"DONE: {json.dumps(stats)}", flush=True)
    return 0 if stats["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
