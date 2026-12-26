from __future__ import annotations

import os
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .db import get_conn, init_db
from .routers import analytics, core, tracking, tutor
from .seed import seed_defaults
from .services.planner import build_starting_timetable


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    with get_conn() as conn:
        seed_defaults(conn)
        cnt = conn.execute("SELECT COUNT(*) AS c FROM study_blocks").fetchone()["c"]
        if int(cnt) == 0:
            build_starting_timetable(conn, start_date_str="2026-12-27", preserve_completed=True)
    yield


app = FastAPI(title="Lumora API", version="0.1.0", lifespan=lifespan)

default_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
]
extra_origins = [
    o.strip().rstrip("/")
    for o in os.getenv("CORS_ORIGINS", "").split(",")
    if o.strip()
]
vercel_url = (os.getenv("VERCEL_URL") or "").strip()
if vercel_url:
    extra_origins.append(f"https://{vercel_url.removeprefix('https://').removeprefix('http://')}")
allow_origin_regex = os.getenv("CORS_ORIGIN_REGEX") or None

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(dict.fromkeys(default_origins + extra_origins)),
    allow_origin_regex=allow_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(core.router)
app.include_router(tutor.router)
app.include_router(tracking.router)
app.include_router(analytics.router)
