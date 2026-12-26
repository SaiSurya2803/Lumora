import { handleLocalApi, handleLocalUpload } from "./localEngine";

export const API_BASE = (
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL || ""
).replace(/\/+$/, "");

let _modePromise: Promise<"backend" | "standalone"> | null = null;

async function detectMode(): Promise<"backend" | "standalone"> {
  if (API_BASE) return "backend";
  // Probe same-origin `/api/health` on every host so Vercel Services (`/api/(.*)` -> `backend`)
  // and local Vite dev proxy both connect directly to FastAPI, falling back to browser standalone
  // only when no backend responds with JSON.
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch("/api/health", { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (res.ok) {
      const ctype = res.headers.get("content-type") || "";
      if (ctype.includes("application/json")) return "backend";
    }
  } catch {
    // Backend unavailable — fall back cleanly to browser standalone mode
  }
  return "standalone";
}

export function getApiMode(): Promise<"backend" | "standalone"> {
  if (!_modePromise) _modePromise = detectMode();
  return _modePromise;
}

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const mode = await getApiMode();
  if (mode === "standalone") {
    return handleLocalApi<T>(path, init);
  }
  const res = await fetch(apiUrl(path), {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || data.message || JSON.stringify(data);
    } catch {
      const txt = await res.text();
      if (txt) detail = txt;
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export async function apiUploadFiles(formData: FormData): Promise<unknown> {
  const mode = await getApiMode();
  if (mode === "standalone") {
    return handleLocalUpload(formData);
  }
  const res = await fetch(apiUrl("/api/materials/upload"), { method: "POST", body: formData });
  if (!res.ok) {
    if (res.status === 413) {
      throw new Error(
        "Upload exceeds the 4.5 MB cloud request limit. Paste a public Google Drive link instead (supports up to 12 MB/file), or upload larger files locally."
      );
    }
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || data.message || JSON.stringify(data);
    } catch {
      const txt = await res.text();
      if (txt) detail = txt.slice(0, 240);
    }
    throw new Error(detail);
  }
  return res.json();
}
