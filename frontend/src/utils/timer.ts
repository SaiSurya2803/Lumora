import type { TimerState } from "../types";

export function computeDisplayMs(timer: TimerState | null, nowClientMs: number, clockOffsetMs: number): number {
  if (!timer) return 0;
  const nowServer = nowClientMs + clockOffsetMs;
  const elapsed = timer.is_running && timer.started_at_ms !== null
    ? Math.max(0, timer.accumulated_ms + Math.max(0, nowServer - timer.started_at_ms))
    : Math.max(0, timer.accumulated_ms);

  if (timer.mode === "pomodoro") {
    return Math.max(0, timer.target_duration_ms - elapsed);
  }
  return elapsed;
}

export function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const TIMER_CACHE_KEY = "exampilot_timer_snapshot_v1";

export function cacheTimerSnapshot(t: TimerState): void {
  try {
    localStorage.setItem(TIMER_CACHE_KEY, JSON.stringify(t));
  } catch {
    // ignore storage quota errors
  }
}

export function readTimerSnapshot(): TimerState | null {
  try {
    const raw = localStorage.getItem(TIMER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as TimerState) : null;
  } catch {
    return null;
  }
}
