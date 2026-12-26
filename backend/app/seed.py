from __future__ import annotations

import sqlite3
from typing import Any

from .config import config
from .db import get_setting, set_setting

SEED_SUBJECTS: list[dict[str, Any]] = [
    {
        "slug": "se",
        "name": "Software Engineering",
        "short_name": "SE",
        "exam_date": "2027-01-08",
        "folder_name": "Software Engineering",
        "color": "#38bdf8",
        "is_elective": 0,
    },
    {
        "slug": "ppl",
        "name": "Principles of Programming Languages",
        "short_name": "PPL",
        "exam_date": "2027-01-12",
        "folder_name": "Principles of Programming Languages",
        "color": "#a78bfa",
        "is_elective": 0,
    },
    {
        "slug": "ai",
        "name": "Essentials of Artificial Intelligence",
        "short_name": "AI",
        "exam_date": "2027-01-19",
        "folder_name": "Artificial Intelligence",
        "color": "#34d399",
        "is_elective": 0,
    },
    {
        "slug": "cd",
        "name": "Compiler Design",
        "short_name": "CD",
        "exam_date": "2027-01-21",
        "folder_name": "Compiler Design",
        "color": "#fb923c",
        "is_elective": 0,
    },
    {
        "slug": "daa",
        "name": "Design & Analysis of Algorithms",
        "short_name": "DAA",
        "exam_date": "2027-01-23",
        "folder_name": "Design and Analysis of Algorithms",
        "color": "#f472b6",
        "is_elective": 0,
    },
    {
        "slug": "pe1",
        "name": "Professional Elective I",
        "short_name": "PE-I (DS)",
        "exam_date": "2027-01-25",
        "folder_name": "Data Science",
        "color": "#facc15",
        "is_elective": 1,
    },
    {
        "slug": "cn",
        "name": "Computer Networks",
        "short_name": "CN",
        "exam_date": "2027-01-27",
        "folder_name": "Computer Networks",
        "color": "#2dd4bf",
        "is_elective": 0,
    },
]

DEFAULT_SETTINGS: dict[str, Any] = {
    "daily_study_hours": 8,
    "block_study_min": 50,
    "block_break_min": 10,
    "day_start": "09:00",
    "sleep_start": "23:30",
    "sleep_end": "07:00",
    "notifications_enabled": True,
    "dark_mode": True,
    "llm_provider": config.default_llm_provider,
    "ollama_model": config.ollama_model,
    "ollama_embed_model": config.ollama_embed_model,
}


def seed_defaults(conn: sqlite3.Connection) -> None:
    for key, val in DEFAULT_SETTINGS.items():
        if get_setting(conn, key) is None:
            set_setting(conn, key, val)

    for subj in SEED_SUBJECTS:
        conn.execute(
            """
            INSERT OR IGNORE INTO subjects (slug, name, short_name, exam_date, folder_name, color, is_elective)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                subj["slug"],
                subj["name"],
                subj["short_name"],
                subj["exam_date"],
                subj["folder_name"],
                subj["color"],
                subj["is_elective"],
            ),
        )
