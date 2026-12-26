-- Lumora — Neon Serverless Postgres Schema (Postgres 16 / 17+)
-- Safe to run against a brand-new Neon database named `lumora`.
-- Enable pgvector for semantic search over uploaded study materials:
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subjects (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    short_name TEXT NOT NULL,
    exam_date TEXT NOT NULL,
    folder_name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#6366f1',
    is_elective INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS topics (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'General',
    size_blocks DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    status TEXT NOT NULL DEFAULT 'not_started'
        CHECK (status IN ('not_started', 'studying', 'studied', 'mastered')),
    best_quiz_score DOUBLE PRECISION,
    priority INTEGER NOT NULL DEFAULT 2,
    source_file TEXT,
    source_page INTEGER,
    user_edited INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(subject_id, name)
);

CREATE TABLE IF NOT EXISTS materials (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    page_count INTEGER NOT NULL DEFAULT 0,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    mtime DOUBLE PRECISION NOT NULL DEFAULT 0,
    extracted_text_len INTEGER NOT NULL DEFAULT 0,
    ocr_used INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'indexed',
    error_message TEXT,
    indexed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS material_pages (
    id BIGSERIAL PRIMARY KEY,
    material_id BIGINT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL,
    text TEXT NOT NULL,
    ocr_used INTEGER NOT NULL DEFAULT 0,
    UNIQUE(material_id, page_num)
);

CREATE TABLE IF NOT EXISTS study_blocks (
    id BIGSERIAL PRIMARY KEY,
    plan_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    break_end_time TEXT NOT NULL,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    block_type TEXT NOT NULL DEFAULT 'study'
        CHECK (block_type IN ('study', 'revision', 'final_revision', 'exam_rest', 'light_preview')),
    title TEXT NOT NULL,
    planned_minutes INTEGER NOT NULL DEFAULT 50,
    actual_minutes DOUBLE PRECISION NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'in_progress', 'completed', 'partial', 'missed', 'skipped')),
    origin TEXT NOT NULL DEFAULT 'seed'
        CHECK (origin IN ('seed', 'replanned', 'manual')),
    reason TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS replan_logs (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    trigger TEXT NOT NULL,
    summary TEXT NOT NULL,
    changes_json TEXT NOT NULL DEFAULT '[]',
    overload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS timer_state (
    id BIGINT PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'pomodoro' CHECK (mode IN ('pomodoro', 'stopwatch')),
    phase TEXT NOT NULL DEFAULT 'study' CHECK (phase IN ('study', 'break')),
    is_running INTEGER NOT NULL DEFAULT 0,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    block_id BIGINT REFERENCES study_blocks(id) ON DELETE SET NULL,
    started_at_ms BIGINT,
    accumulated_ms BIGINT NOT NULL DEFAULT 0,
    target_duration_ms BIGINT NOT NULL DEFAULT 3000000,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS study_sessions (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    block_id BIGINT REFERENCES study_blocks(id) ON DELETE SET NULL,
    mode TEXT NOT NULL DEFAULT 'pomodoro',
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_minutes DOUBLE PRECISION NOT NULL,
    active_minutes DOUBLE PRECISION NOT NULL,
    hour_of_day INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    quiz_type TEXT NOT NULL DEFAULT 'quiz',
    score_pct DOUBLE PRECISION NOT NULL,
    correct_count INTEGER NOT NULL,
    total_count INTEGER NOT NULL,
    questions_json TEXT NOT NULL DEFAULT '[]',
    answers_json TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reminders (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    remind_at TEXT NOT NULL,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    fired INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS rag_chunks (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    material_id BIGINT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL,
    page_num INTEGER NOT NULL,
    chunk_idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    embed_model TEXT NOT NULL,
    embedding_blob BYTEA,
    embedding_vec vector(768),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tutor_messages (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    mode TEXT NOT NULL DEFAULT 'chat',
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    verification_json TEXT NOT NULL DEFAULT '{}',
    provider_used TEXT,
    fallback_used INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS flashcards (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    source_file TEXT,
    source_page INTEGER,
    ease_factor DOUBLE PRECISION NOT NULL DEFAULT 2.5,
    interval_days INTEGER NOT NULL DEFAULT 0,
    repetitions INTEGER NOT NULL DEFAULT 0,
    due_date TEXT NOT NULL,
    last_reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS video_logs (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    topic_id BIGINT REFERENCES topics(id) ON DELETE SET NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('local', 'youtube')),
    source_ref TEXT NOT NULL,
    title TEXT NOT NULL,
    duration_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
    segments_json TEXT NOT NULL DEFAULT '[]',
    unique_watched_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
    playback_speed DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    pause_count INTEGER NOT NULL DEFAULT 0,
    rewind_count INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS video_notes (
    id BIGSERIAL PRIMARY KEY,
    video_log_id BIGINT NOT NULL REFERENCES video_logs(id) ON DELETE CASCADE,
    timestamp_sec DOUBLE PRECISION NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reading_sessions (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    material_id BIGINT REFERENCES materials(id) ON DELETE SET NULL,
    total_pages INTEGER NOT NULL DEFAULT 0,
    pages_covered_json TEXT NOT NULL DEFAULT '[]',
    time_per_page_json TEXT NOT NULL DEFAULT '{}',
    active_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    idle_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    tab_switches INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS focus_estimates (
    id BIGSERIAL PRIMARY KEY,
    subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
    samples_total INTEGER NOT NULL DEFAULT 0,
    face_present_samples INTEGER NOT NULL DEFAULT 0,
    looking_away_samples INTEGER NOT NULL DEFAULT 0,
    eyes_closed_samples INTEGER NOT NULL DEFAULT 0,
    estimate_pct DOUBLE PRECISION,
    duration_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes on foreign keys and hot query columns
CREATE INDEX IF NOT EXISTS idx_study_blocks_date ON study_blocks(plan_date);
CREATE INDEX IF NOT EXISTS idx_study_blocks_subject ON study_blocks(subject_id);
CREATE INDEX IF NOT EXISTS idx_topics_subject ON topics(subject_id);
CREATE INDEX IF NOT EXISTS idx_material_pages_subject ON material_pages(subject_id);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_subject ON rag_chunks(subject_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_due ON flashcards(subject_id, due_date);
CREATE INDEX IF NOT EXISTS idx_tutor_messages_subject ON tutor_messages(subject_id);
CREATE INDEX IF NOT EXISTS idx_video_notes_video ON video_notes(video_log_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_subject ON quiz_attempts(subject_id);
CREATE INDEX IF NOT EXISTS idx_study_sessions_subject ON study_sessions(subject_id);
