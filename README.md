<p align="center">
  <img src="frontend/public/lumora-logo.svg" alt="Lumora Logo" width="76" height="76" />
</p>

# Lumora (formerly ExamPilot) — Adaptive Exam Study Web App

**Lumora** is an adaptive study web app built for a CSE Semester 5 exam schedule (first exam **8 January 2027**). It runs offline-first on your laptop with **one command** (local SQLite + local `numpy` vectors) and switches seamlessly to **Neon Serverless Postgres (`pgvector`)** when you paste `DATABASE_URL` into `.env`.

## Cloud Database Setup (Neon Postgres — `lumora` project)

Neon gives up to 100 free Postgres projects (no 2-project limit like Supabase), built-in `pgvector`, and scales cleanly:

1. Go to https://neon.tech and create a free project named **`lumora`**.
2. Copy the connection string into `.env`:
   ```env
   DB_BACKEND=auto
   DATABASE_URL=postgresql://USER:PASS@ep-xxx.ap-south-1.aws.neon.tech/lumora?sslmode=require
   ```
3. Run the one-command schema + data migration from local SQLite:
   ```powershell
   .\.venv\Scripts\python.exe scripts\migrate_sqlite_to_neon.py
   ```
   *(The standalone DDL is also available in `migrations/neon_schema.sql`.)*
4. Restart the server — Settings will display **`Neon Postgres`** (the raw connection string is never sent to the frontend or logs). Remove `DATABASE_URL` or set `DB_BACKEND=sqlite` to work strictly offline.

## Quick Start (One Command)

On Windows, double-click **`start.bat`** or run:

```powershell
.\start.ps1
```

This creates `.venv` (if needed), installs dependencies, launches the FastAPI backend on `http://127.0.0.1:8000`, and starts the Vite frontend on **`http://localhost:5173`**.

> **Note on PowerShell execution policy:** If `npm` fails with `npm.ps1 cannot be loaded`, `start.ps1` already uses `npm.cmd` so it works out of the box.

## Seeded Exam Dates (Editable in Settings)

| Date | Subject | Folder under `./materials/` |
|---|---|---|
| 08-01-2027 | Software Engineering | `Software Engineering` |
| 12-01-2027 | Principles of Programming Languages | `Principles of Programming Languages` |
| 19-01-2027 | Essentials of Artificial Intelligence | `Artificial Intelligence` |
| 21-01-2027 | Compiler Design | `Compiler Design` |
| 23-01-2027 | Design & Analysis of Algorithms | `Design and Analysis of Algorithms` |
| 25-01-2027 | Professional Elective I | `Data Science` |
| 27-01-2027 | Computer Networks | `Computer Networks` |

## Study Materials (Upload, Any Google Drive Link, or `./materials/`)

Anyone can import study materials directly in the **Materials** tab:
- **Upload Files / ZIP:** Drag & drop or pick PDF, PPTX, DOCX, images (PNG/JPG/WEBP/BMP with OCR), TXT/MD/PY/C/PL, or `.zip` bundles (zip-slip path traversal protected) into an existing subject or a **brand-new subject** with its own exam date.
- **Paste Any Google Drive Link:** Supports folder links (`/drive/folders/...`) and single-file / Docs / Slides links (`/file/d/...`, `/document/d/...`). Uses your authenticated `gdrive` CLI when available, and standard public HTTPS for openly shared single files. Private/login-gated/CAPTCHA links are never bypassed — ExamPilot asks you to connect Drive or upload the files directly.
- **Analyse & Auto-Plan:** After import, ExamPilot extracts text/OCR, builds grounded topics (never inventing syllabus topics), rebuilds the local RAG vector index, and automatically schedules/replans 50/10 blocks outside sleep hours before each exam.

You can also place files directly under `./materials/<subject>/`. ExamPilot scans them recursively with:
- **PyMuPDF** for PDFs (page-level text, falling back to OCR for scanned pages with <40 characters)
- **python-pptx** for PPTX decks (slide-level text, tables, speaker notes)
- **python-docx** for DOCX files (paragraphs & tables chunked into logical pages)
- **rapidocr-onnxruntime** for JPG/PNG/WEBP/BMP images (no external Tesseract binary required)

ExamPilot **never invents syllabus topics**. It extracts topics strictly from syllabus files or actual filenames in the folder, flags subjects with missing files, and lets you edit/add/delete topics without overwriting your edits on re-scan.

## Default Preferences & Starting Timetable

- **Daily target:** 8 hours / day (8 × 50 min study + 10 min break blocks), editable in Settings
- **Sleep window:** `23:30–07:00` (never scheduled over, editable in Settings)
- **Starting timetable:**
  - 27–29 Dec: Compiler Design
  - 30 Dec–1 Jan: DAA
  - 2–3 Jan: Computer Networks
  - 4 Jan: Professional Elective I
  - 5–7 Jan: Software Engineering
  - 9–11 Jan: PPL
  - 13–15 Jan: AI
  - 16 Jan: CD revision · 17 Jan: DAA revision · 18 Jan: AI revision
  - 20, 22, 24, 26 Jan: Final revision for the next day's exam
  - Exam days: Rest block + light preview of the next subject

## Online AI Tutor Backends (Gemini & Optional Kimi K3.1 Pro)

1. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Add **Gemini** and/or **Kimi K3.1 Pro** API keys in `.env`:
   ```env
   GEMINI_API_KEY=your_key_here
   GEMINI_MODEL=gemini-3.8-flash

   # Optional online Kimi K3.1 Pro (Moonshot AI / OpenAI-compatible API)
   KIMI_API_KEY=your_key_here
   KIMI_BASE_URL=https://api.moonshot.ai/v1
   KIMI_MODEL=kimi-k3.1-pro
   ```
3. **Security:** All API keys are read **only by the FastAPI backend** and sent via HTTP headers (`x-goog-api-key` or `Authorization: Bearer`). They are never placed in URLs, frontend bundles, logs, or API responses. `.env` is listed in `.gitignore`.

## Offline AI Tutor Setup (Ollama — Best Verified Laptop Models)

> **Why not offline Kimi K3.1 Pro?** Kimi K3.1 Pro is a ~2.8T-parameter MoE (~1.56 TB native MXFP4 weights requiring ~1.7–1.8 TB VRAM across multi-node server GPUs). It cannot run offline on laptops. Use it via API online above, and use the best laptop-class open-weight models below for free offline study.

ExamPilot inspects your laptop's RAM and GPU (`GET /api/tutor/hardware`) and recommends verified Ollama library tags (default `OLLAMA_NUM_CTX=8192` so KV cache stays within RAM):
- **8 GB RAM laptops (universal light pick):** `qwen3.5:4b` (~3.3–4.0 GB Q4)
- **12–16 GB RAM laptops (e.g., 13.8 GB RAM + AMD Radeon 610M):** **`qwen3.5:9b`** (~6.6–7.6 GB Q4, best text/reasoning/coding) — lighter/faster alternatives: `qwen3.5:4b` or `gemma4:e4b` (~5.0–5.4 GB, native audio/image/text)
- **Stronger laptops/desktops (20+ GB RAM + dedicated 8+ GB VRAM):** `gemma4:12b`
- **Local embeddings:** `nomic-embed-text` (~274 MB, 768 dims)

Install Ollama from https://ollama.com/download, then pull the models:

```powershell
ollama pull qwen3.5:9b          # or qwen3.5:4b for 8 GB laptops / gemma4:e4b for lighter multimodal
ollama pull nomic-embed-text
```

In **Auto** mode (default), ExamPilot tries Gemini, then Kimi K3.1 Pro (if keys are set and reachable), and **automatically falls back to local Ollama** if there is no internet or an API fails. You can also force strictly offline local mode (`Ollama`) in the AI Tutor or Settings UI.

> **Before Ollama is installed:** Local retrieval still works fully offline using deterministic `local-hash-384` vectors inside SQLite (clearly labeled in the UI). Once `nomic-embed-text` is pulled, click **Rebuild Index** to upgrade to semantic neural embeddings.

## Readiness Score Formula (Analytics)

When at least one quiz has been recorded for a subject:

```text
Readiness = 0.40 × Progress% + 0.35 × QuizAccuracy% + 0.15 × Mastered% + 0.10 × Adherence%
```

When zero quizzes have been taken for a subject, `QuizAccuracy%` and `Readiness` are **withheld** (`—` / `Needs ≥1 quiz`) rather than inventing placeholder percentages.

## Running Automated Tests

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest -v
```

Tests cover:
- Overnight sleep boundary protection & starting timetable/exam-day rules
- Missed/partial session adaptive replanning, reasons, and overload deprioritisation
- Timer persistence across refresh & session logging
- Mastery gating (`mastered` strictly requires ≥80% quiz score) and no fabricated accuracy
- Grounded material scanning (empty folder invents 0 topics; user edits survive re-scan)
- Hardware model recommendation tags, network-disabled automatic fallback to Ollama, citation verification, unsupported-claim flagging, and SM-2 flashcard scheduling
- Video watched-segment merging (scrubbing gaps are not counted as watched)

## Known Limitations

- **Claim verification is lexical:** The unsupported-claim checker flags sentences with low token overlap against retrieved chunks and catches unmatched `[file p.N]` citations. Paraphrases using synonyms may occasionally be flagged for manual check, and it is not a formal truth prover.
- **MediaPipe webcam focus model loading:** The optional webcam focus estimate is **off by default**, stores/uploads **zero video**, and uses `@mediapipe/tasks-vision` in-browser. The first time you enable it, the browser downloads MediaPipe WASM + the `face_landmarker.task` model from CDN unless already cached. Lighting, glasses, camera angle, and looking down at paper notes affect results. **It estimates rough presence/gaze only and does NOT measure understanding.**
- **OCR speed on large scanned PDFs:** `rapidocr-onnxruntime` runs on CPU for scanned PDF pages and images; initial indexing of large folders can take a few minutes.
- **Offline LLM availability:** If neither `GEMINI_API_KEY` nor a running local Ollama instance with `gemma4:e4b` is available, grounded-guard refusals still work for uncovered topics, while LLM generation returns a clear HTTP 503 setup message rather than inventing answers.
- **YouTube IFrame tracking offline:** Local video files work 100% offline; YouTube embeds require internet access.
