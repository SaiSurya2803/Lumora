from __future__ import annotations

import logging
import os
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any

import httpx

from ..config import config

logger = logging.getLogger("exampilot.llm")


def _safe_http_error_detail(resp: httpx.Response, secret: str) -> str:
    detail = ""
    try:
        data = resp.json()
        err = data.get("error") if isinstance(data, dict) else None
        if isinstance(err, dict):
            detail = str(err.get("message") or "").strip()
        elif isinstance(err, str):
            detail = err.strip()
    except Exception:
        detail = ""
    if secret and secret in detail:
        detail = detail.replace(secret, "[redacted]")
    return detail[:220]


class LLMUnavailableError(RuntimeError):
    """Raised when no configured LLM backend is reachable."""


@dataclass
class LLMResult:
    text: str
    provider: str
    model: str
    fallback_used: bool = False
    fallback_reason: str | None = None


class LLMProvider(ABC):
    name: str
    model: str

    @abstractmethod
    def is_available(self) -> bool: ...

    @abstractmethod
    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        json_mode: bool = False,
    ) -> LLMResult: ...


class GeminiProvider(LLMProvider):
    """Online backend calling the Gemini REST API strictly from the backend.

    Security: sends GEMINI_API_KEY in the `x-goog-api-key` header (never in URL,
    query string, logs, or frontend responses).
    """

    name = "gemini"

    def __init__(self, api_key: str | None = None, model: str | None = None, timeout: float = 45.0):
        self._api_key = (api_key if api_key is not None else config.gemini_api_key).strip()
        self.model = (model or config.gemini_model).strip()
        self.timeout = timeout

    def is_available(self) -> bool:
        return bool(self._api_key)

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        json_mode: bool = False,
    ) -> LLMResult:
        if not self._api_key:
            raise LLMUnavailableError("GEMINI_API_KEY is not configured in .env.")

        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent"
        gen_cfg: dict[str, Any] = {"temperature": temperature}
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"

        body: dict[str, Any] = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": gen_cfg,
        }
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": self._api_key,
        }
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            # Never log headers/key — only exception class name
            logger.warning("Gemini request failed (%s)", type(exc).__name__)
            raise LLMUnavailableError(f"Gemini unreachable ({type(exc).__name__}).") from exc

        if resp.status_code != 200:
            detail = _safe_http_error_detail(resp, self._api_key)
            logger.warning("Gemini API returned HTTP %s", resp.status_code)
            suffix = f": {detail}" if detail else "."
            raise LLMUnavailableError(f"Gemini API error (HTTP {resp.status_code}){suffix}")

        data = resp.json()
        candidates = data.get("candidates") or []
        if not candidates:
            raise LLMUnavailableError("Gemini returned no candidates.")
        parts = (candidates[0].get("content") or {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts).strip()
        if not text:
            raise LLMUnavailableError("Gemini returned an empty response.")
        return LLMResult(text=text, provider=self.name, model=self.model)


class KimiProvider(LLMProvider):
    """Online backend calling Moonshot AI Kimi K3.1 Pro (or any OpenAI-compatible API).

    Note: Kimi K3.1 Pro (~2.8T MoE, ~1.56 TB MXFP4) cannot run on laptops offline;
    this provider connects strictly over HTTPS from the backend when configured in .env.
    """

    name = "kimi"

    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        timeout: float = 60.0,
    ):
        self._api_key = (api_key if api_key is not None else config.kimi_api_key).strip()
        self.base_url = (base_url or config.kimi_base_url).rstrip("/")
        self.model = (model or config.kimi_model).strip()
        self.timeout = timeout

    def is_available(self) -> bool:
        return bool(self._api_key)

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        json_mode: bool = False,
    ) -> LLMResult:
        if not self._api_key:
            raise LLMUnavailableError("KIMI_API_KEY (or MOONSHOT_API_KEY) is not configured in .env.")

        url = f"{self.base_url}/chat/completions"
        body: dict[str, Any] = {
            "model": self.model,
            "temperature": temperature,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._api_key}",
        }
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            logger.warning("Kimi request failed (%s)", type(exc).__name__)
            raise LLMUnavailableError(f"Kimi API unreachable ({type(exc).__name__}).") from exc

        if resp.status_code != 200:
            detail = _safe_http_error_detail(resp, self._api_key)
            logger.warning("Kimi API returned HTTP %s", resp.status_code)
            suffix = f": {detail}" if detail else "."
            raise LLMUnavailableError(f"Kimi API error (HTTP {resp.status_code}){suffix}")

        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            raise LLMUnavailableError("Kimi API returned no choices.")
        text = ((choices[0].get("message") or {}).get("content") or "").strip()
        if not text:
            raise LLMUnavailableError("Kimi API returned an empty response.")
        return LLMResult(text=text, provider=self.name, model=self.model)


class OllamaProvider(LLMProvider):
    """Offline local backend calling Ollama REST API on localhost."""

    name = "ollama"

    def __init__(
        self,
        base_url: str | None = None,
        model: str | None = None,
        embed_model: str | None = None,
        num_ctx: int | None = None,
        timeout: float = 120.0,
    ):
        self.base_url = (base_url or config.ollama_base_url).rstrip("/")
        self.model = (model or config.ollama_model).strip()
        self.embed_model = (embed_model or config.ollama_embed_model).strip()
        self.num_ctx = num_ctx if num_ctx is not None else config.ollama_num_ctx
        self.timeout = timeout

    def is_available(self) -> bool:
        if os.getenv("VERCEL"):
            return False
        try:
            with httpx.Client(timeout=1.5) as client:
                resp = client.get(f"{self.base_url}/api/tags")
                return resp.status_code == 200
        except Exception:
            return False

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.2,
        json_mode: bool = False,
    ) -> LLMResult:
        if os.getenv("VERCEL"):
            raise LLMUnavailableError(
                "Local Ollama is not available on cloud deployments. Use Gemini / Kimi online, or run Lumora locally via start.ps1."
            )
        url = f"{self.base_url}/api/chat"
        body: dict[str, Any] = {
            "model": self.model,
            "stream": False,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "options": {"temperature": temperature, "num_ctx": self.num_ctx},
        }
        if json_mode:
            body["format"] = "json"
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(url, json=body)
        except httpx.HTTPError as exc:
            raise LLMUnavailableError(
                f"Ollama is not reachable at {self.base_url}. Install Ollama and run `ollama pull {self.model}`."
            ) from exc

        if resp.status_code != 200:
            raise LLMUnavailableError(
                f"Ollama returned HTTP {resp.status_code}. Verify `{self.model}` is pulled (`ollama pull {self.model}`)."
            )

        data = resp.json()
        text = ((data.get("message") or {}).get("content") or "").strip()
        if not text:
            raise LLMUnavailableError("Ollama returned an empty response.")
        return LLMResult(text=text, provider=self.name, model=self.model)

    def embed(self, texts: list[str]) -> list[list[float]] | None:
        if not texts:
            return []
        url = f"{self.base_url}/api/embed"
        try:
            with httpx.Client(timeout=30.0) as client:
                resp = client.post(url, json={"model": self.embed_model, "input": texts})
                if resp.status_code == 200:
                    embs = resp.json().get("embeddings")
                    if isinstance(embs, list) and len(embs) == len(texts):
                        return embs
        except Exception:
            return None
        return None


def generate_with_routing(
    mode: str,
    system_prompt: str,
    user_prompt: str,
    ollama_model: str | None = None,
    ollama_embed_model: str | None = None,
    temperature: float = 0.2,
    json_mode: bool = False,
    gemini_provider: LLMProvider | None = None,
    kimi_provider: LLMProvider | None = None,
    ollama_provider: LLMProvider | None = None,
) -> LLMResult:
    """Route generation across Gemini, Kimi K3.1 Pro (online), and Ollama (offline) with auto fallback.

    mode:
      - 'ollama': strictly local, never touches internet
      - 'kimi': prefers Kimi K3.1 Pro API; falls back to Ollama if offline/unreachable
      - 'gemini': prefers Gemini API; falls back to Ollama if offline/unreachable
      - 'auto': tries Gemini (if set), then Kimi K3.1 Pro (if set), else falls back to local Ollama
    """
    gemini = gemini_provider or GeminiProvider()
    kimi = kimi_provider or KimiProvider()
    ollama = ollama_provider or OllamaProvider(model=ollama_model, embed_model=ollama_embed_model)

    mode_norm = (mode or "auto").lower()
    if mode_norm == "ollama":
        return ollama.generate(system_prompt, user_prompt, temperature=temperature, json_mode=json_mode)

    attempts: list[str] = []
    candidates: list[LLMProvider]
    if mode_norm == "kimi":
        candidates = [kimi]
    elif mode_norm == "gemini":
        candidates = [gemini]
    else:
        candidates = [gemini, kimi]

    for prov in candidates:
        if prov.is_available():
            try:
                return prov.generate(system_prompt, user_prompt, temperature=temperature, json_mode=json_mode)
            except LLMUnavailableError as exc:
                attempts.append(str(exc))
        else:
            attempts.append(f"{prov.name.upper()} API key not configured in .env")

    fallback_reason = "; ".join(attempts)

    # Automatic fallback to local Ollama
    try:
        res = ollama.generate(system_prompt, user_prompt, temperature=temperature, json_mode=json_mode)
        res.fallback_used = True
        res.fallback_reason = f"{fallback_reason}; automatically fell back to local Ollama ({ollama.model})."
        return res
    except LLMUnavailableError as local_exc:
        raise LLMUnavailableError(
            f"Online backend(s) unavailable ({fallback_reason}) AND local Ollama unavailable ({local_exc}). "
            "Configure GEMINI_API_KEY / KIMI_API_KEY in .env or install Ollama and pull `qwen3.5:9b` (or `qwen3.5:4b` for 8 GB RAM)."
        ) from local_exc
