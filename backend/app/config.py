from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(REPO_ROOT / ".env", override=False)


def _resolve_path(env_val: str | None, default_rel: str) -> Path:
    raw = env_val or default_rel
    p = Path(raw)
    if not p.is_absolute():
        p = (REPO_ROOT / p).resolve()
    return p


class AppConfig:
    repo_root: Path = REPO_ROOT

    @property
    def db_path(self) -> Path:
        env_val = os.getenv("LUMORA_DB") or os.getenv("EXAM_PILOT_DB")
        if env_val:
            return _resolve_path(env_val, "data/exampilot.db")
        if os.getenv("VERCEL"):
            return Path("/tmp/lumora.db")
        return _resolve_path(None, "data/exampilot.db")

    @property
    def database_url(self) -> str:
        # Neon Postgres connection string — backend only, never logged or returned to UI.
        return (os.getenv("DATABASE_URL") or "").strip()

    @property
    def db_backend(self) -> str:
        raw = (os.getenv("DB_BACKEND") or "auto").strip().lower()
        if raw in {"postgres", "neon"}:
            return "postgres"
        if raw == "sqlite":
            return "sqlite"
        return "postgres" if self.database_url.startswith(("postgres://", "postgresql://")) else "sqlite"

    @property
    def materials_dir(self) -> Path:
        env_val = os.getenv("LUMORA_MATERIALS") or os.getenv("EXAM_PILOT_MATERIALS")
        if env_val:
            return _resolve_path(env_val, "materials")
        if os.getenv("VERCEL"):
            return Path("/tmp/materials")
        return _resolve_path(None, "materials")

    @property
    def gemini_api_key(self) -> str:
        # Backend-only. Never serialize this into API responses or logs.
        return os.getenv("GEMINI_API_KEY", "").strip()

    @property
    def gemini_model(self) -> str:
        return os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip() or "gemini-3.8-flash"

    @property
    def kimi_api_key(self) -> str:
        # Backend-only. Reads KIMI_API_KEY or MOONSHOT_API_KEY. Never exposed to frontend/logs.
        return (os.getenv("KIMI_API_KEY") or os.getenv("MOONSHOT_API_KEY") or "").strip()

    @property
    def kimi_base_url(self) -> str:
        return (os.getenv("KIMI_BASE_URL") or "https://api.moonshot.ai/v1").rstrip("/")

    @property
    def kimi_model(self) -> str:
        return (os.getenv("KIMI_MODEL") or "kimi-k3.1-pro").strip() or "kimi-k3.1-pro"

    @property
    def ollama_base_url(self) -> str:
        return os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")

    @property
    def ollama_model(self) -> str:
        return os.getenv("OLLAMA_MODEL", "qwen3.5:9b").strip() or "qwen3.5:9b"

    @property
    def ollama_num_ctx(self) -> int:
        try:
            return max(2048, min(65536, int(os.getenv("OLLAMA_NUM_CTX", "8192"))))
        except ValueError:
            return 8192

    @property
    def ollama_embed_model(self) -> str:
        return os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text").strip() or "nomic-embed-text"

    @property
    def default_llm_provider(self) -> str:
        val = os.getenv("LLM_PROVIDER", "auto").strip().lower()
        return val if val in {"auto", "gemini", "kimi", "ollama"} else "auto"


config = AppConfig()
