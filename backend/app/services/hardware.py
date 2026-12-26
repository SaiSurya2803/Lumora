from __future__ import annotations

import os
import platform
import shutil
import subprocess
import time
from typing import Any

import httpx
import psutil

from ..config import config

_STATIC_HW_CACHE: tuple[float, float, list[dict[str, Any]]] | None = None


def _get_static_hw() -> tuple[float, list[dict[str, Any]]]:
    global _STATIC_HW_CACHE
    now = time.monotonic()
    if _STATIC_HW_CACHE and (now - _STATIC_HW_CACHE[0]) < 60.0:
        return _STATIC_HW_CACHE[1], _STATIC_HW_CACHE[2]
    vm = psutil.virtual_memory()
    ram_gb = round(vm.total / (1024**3), 1)
    gpus = _detect_gpus()
    _STATIC_HW_CACHE = (now, ram_gb, gpus)
    return ram_gb, gpus


def _detect_gpus() -> list[dict[str, Any]]:
    gpus: list[dict[str, Any]] = []
    # Try nvidia-smi first for accurate dedicated VRAM
    if shutil.which("nvidia-smi"):
        try:
            res = subprocess.run(
                [
                    "nvidia-smi",
                    "--query-gpu=name,memory.total",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=4,
            )
            if res.returncode == 0:
                for line in res.stdout.strip().splitlines():
                    parts = [p.strip() for p in line.split(",")]
                    if len(parts) >= 2:
                        vram_gb = round(float(parts[1]) / 1024.0, 1)
                        gpus.append({"name": parts[0], "vram_gb": vram_gb, "dedicated": True})
                if gpus:
                    return gpus
        except Exception:
            pass

    if platform.system() == "Windows":
        try:
            res = subprocess.run(
                [
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    "Get-CimInstance Win32_VideoController | ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }",
                ],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if res.returncode == 0:
                for line in res.stdout.strip().splitlines():
                    if "|" not in line:
                        continue
                    name, ram_raw = line.split("|", 1)
                    name = name.strip()
                    try:
                        vram_gb = round(int(ram_raw.strip() or "0") / (1024**3), 1)
                    except ValueError:
                        vram_gb = 0.0
                    low = name.lower()
                    is_dedicated = any(
                        k in low for k in ("rtx", "gtx", "rx ", "arc ", "quadro", "radeon pro")
                    ) and vram_gb >= 4.0
                    gpus.append({"name": name, "vram_gb": vram_gb, "dedicated": is_dedicated})
        except Exception:
            pass
    return gpus


def recommend_ollama_model(ram_gb: float, gpus: list[dict[str, Any]]) -> dict[str, Any]:
    """Recommend verified Ollama library tags based on real RAM and GPU.

    Verified tags (late 2026):
      - qwen3.5:4b (~3.3-4.0 GB Q4, ~5-6 GB RAM)   -> best universal pick for 8 GB laptops
      - qwen3.5:9b (~6.6-7.6 GB Q4, ~8-10 GB RAM)  -> top reasoning/coding pick for 12-16 GB laptops
      - gemma4:e4b (~5.0-5.4 GB Q4, ~6-8 GB RAM)   -> lighter multimodal pick (text+image+audio)
      - gemma4:12b (~8-12+ GB Q4, ~12-16 GB RAM)   -> strongest laptop pick with 8+ GB dedicated GPU / 20+ GB RAM
    Embedding model verified in Ollama library:
      - nomic-embed-text (~274 MB, 768 dims, 8K context)
    """
    has_strong_gpu = any(g.get("dedicated") and float(g.get("vram_gb", 0)) >= 8.0 for g in gpus)
    if (ram_gb >= 20.0 and has_strong_gpu) or ram_gb >= 30.0:
        return {
            "recommended_chat_model": "gemma4:12b",
            "alternative_chat_model": "qwen3.5:9b",
            "fast_chat_model": "qwen3.5:4b",
            "recommended_embed_model": "nomic-embed-text",
            "recommended_num_ctx": 16384,
            "tier": "strong",
            "reason": (
                f"Detected {ram_gb:.1f} GB RAM with {'dedicated GPU (8+ GB VRAM)' if has_strong_gpu else 'high memory'}. "
                "`gemma4:12b` gives top local reasoning; `qwen3.5:9b` is also great and lighter."
            ),
        }
    if ram_gb < 11.0:
        return {
            "recommended_chat_model": "qwen3.5:4b",
            "alternative_chat_model": "gemma4:e4b",
            "fast_chat_model": "qwen3.5:4b",
            "recommended_embed_model": "nomic-embed-text",
            "recommended_num_ctx": 4096,
            "tier": "light",
            "reason": (
                f"Detected {ram_gb:.1f} GB RAM. `qwen3.5:4b` (~3.3–4.0 GB Q4) fits comfortably on 8 GB laptops "
                "without heavy memory swapping."
            ),
        }
    return {
        "recommended_chat_model": "qwen3.5:9b",
        "alternative_chat_model": "gemma4:e4b",
        "fast_chat_model": "qwen3.5:4b",
        "recommended_embed_model": "nomic-embed-text",
        "recommended_num_ctx": 8192,
        "tier": "modest",
        "reason": (
            f"Detected {ram_gb:.1f} GB RAM without a dedicated 8+ GB GPU. "
            "`qwen3.5:9b` (~6.6–7.6 GB Q4, capped at 8K context) is the strongest local reasoning pick for 12–16 GB laptops. "
            "Use `qwen3.5:4b` or `gemma4:e4b` if you want faster CPU speed or extra RAM headroom."
        ),
    }


def check_ollama_status(base_url: str | None = None) -> dict[str, Any]:
    url = (base_url or config.ollama_base_url).rstrip("/")
    if os.getenv("VERCEL"):
        # Avoid pointless 2s localhost probe on serverless cloud containers.
        return {
            "base_url": url,
            "cli_installed": False,
            "running": False,
            "pulled_models": [],
        }
    installed = shutil.which("ollama") is not None
    running = False
    pulled_models: list[str] = []
    try:
        with httpx.Client(timeout=2.0) as client:
            resp = client.get(f"{url}/api/tags")
            if resp.status_code == 200:
                running = True
                data = resp.json()
                pulled_models = [m.get("name", "") for m in data.get("models", []) if m.get("name")]
    except Exception:
        running = False
    return {
        "base_url": url,
        "cli_installed": installed,
        "running": running,
        "pulled_models": pulled_models,
    }


def inspect_system_hardware() -> dict[str, Any]:
    vm = psutil.virtual_memory()
    ram_gb, gpus = _get_static_hw()
    available_ram_gb = round(vm.available / (1024**3), 1)
    rec = recommend_ollama_model(ram_gb, gpus)
    ollama = check_ollama_status()
    return {
        "os": f"{platform.system()} {platform.release()}",
        "ram_gb": ram_gb,
        "available_ram_gb": available_ram_gb,
        "cpu_cores": psutil.cpu_count(logical=True) or 0,
        "gpus": gpus,
        "recommendation": rec,
        "ollama": ollama,
        "gemini_configured": bool(config.gemini_api_key),
        "gemini_model": config.gemini_model,
        "kimi_configured": bool(config.kimi_api_key),
        "kimi_model": config.kimi_model,
    }
