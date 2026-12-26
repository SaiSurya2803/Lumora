import React from "react";
import { Play, Pause, RotateCcw, CheckCircle2, Timer as TimerIcon, Coffee, BookOpen } from "lucide-react";
import type { Subject, TimerMode, TimerPhase, TimerState, Topic } from "../types";
import { formatMs } from "../utils/timer";

interface TimerWidgetProps {
  timer: TimerState | null;
  displayMs: number;
  subjects: Subject[];
  topics: Topic[];
  compact?: boolean;
  onAction: (payload: {
    action: "start" | "pause" | "reset" | "switch_mode" | "switch_phase" | "link" | "complete_and_log";
    mode?: TimerMode;
    phase?: TimerPhase;
    subject_id?: number | null;
    topic_id?: number | null;
    block_id?: number | null;
    notes?: string;
    mark_block_status?: "completed" | "partial";
  }) => Promise<void>;
  onOpenFull?: () => void;
}

export const TimerWidget: React.FC<TimerWidgetProps> = ({
  timer,
  displayMs,
  subjects,
  topics,
  compact = false,
  onAction,
  onOpenFull,
}) => {
  const [notes, setNotes] = React.useState("");

  if (!timer) return null;

  const activeSubject = subjects.find((s) => s.id === timer.subject_id) ?? null;
  const filteredTopics = timer.subject_id
    ? topics.filter((t) => t.subject_id === timer.subject_id)
    : topics;

  if (compact) {
    return (
      <div className="timer-pill-bar">
        <span
          className={`pill ${timer.phase === "break" ? "pill-success" : "pill-accent"}`}
          style={{ cursor: "pointer" }}
          onClick={onOpenFull}
          title="Open Timer"
        >
          {timer.phase === "break" ? <Coffee size={12} /> : <BookOpen size={12} />}
          {timer.mode === "pomodoro" ? (timer.phase === "break" ? "Break" : "Focus") : "Stopwatch"}
        </span>
        <span
          className="mono"
          style={{ fontWeight: 600, fontSize: 14, minWidth: 56, cursor: "pointer" }}
          onClick={onOpenFull}
        >
          {formatMs(displayMs)}
        </span>
        {activeSubject && (
          <span className="small muted" style={{ maxWidth: 90, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {activeSubject.short_name}
          </span>
        )}
        <button
          className="btn btn-sm btn-primary"
          onClick={() => onAction({ action: timer.is_running ? "pause" : "start" })}
          title={timer.is_running ? "Pause timer" : "Start timer"}
        >
          {timer.is_running ? <Pause size={13} /> : <Play size={13} />}
        </button>
      </div>
    );
  }

  const elapsedPct =
    timer.mode === "pomodoro" && timer.target_duration_ms > 0
      ? Math.min(100, Math.round(((timer.target_duration_ms - displayMs) / timer.target_duration_ms) * 100))
      : 0;

  return (
    <div className="card" style={{ maxWidth: 720, margin: "0 auto", width: "100%" }}>
      <div className="card-header">
        <h3 className="card-title">
          <TimerIcon size={18} />
          Study Timer
        </h3>
        <div className="row">
          <button
            className={`btn btn-sm ${timer.mode === "pomodoro" ? "btn-primary" : ""}`}
            onClick={() => onAction({ action: "switch_mode", mode: "pomodoro" })}
          >
            Pomodoro (50/10)
          </button>
          <button
            className={`btn btn-sm ${timer.mode === "stopwatch" ? "btn-primary" : ""}`}
            onClick={() => onAction({ action: "switch_mode", mode: "stopwatch" })}
          >
            Stopwatch
          </button>
        </div>
      </div>

      {timer.mode === "pomodoro" && (
        <div className="row" style={{ justifyContent: "center", marginBottom: 14 }}>
          <button
            className={`btn btn-sm ${timer.phase === "study" ? "btn-primary" : ""}`}
            onClick={() => onAction({ action: "switch_phase", phase: "study" })}
          >
            <BookOpen size={14} /> Study Block
          </button>
          <button
            className={`btn btn-sm ${timer.phase === "break" ? "btn-success" : ""}`}
            onClick={() => onAction({ action: "switch_phase", phase: "break" })}
          >
            <Coffee size={14} /> Break
          </button>
        </div>
      )}

      <div
        className="timer-display-lg mono"
        style={{
          color: timer.phase === "break" ? "var(--success)" : timer.is_finished ? "var(--warning)" : "var(--text)",
          margin: "12px 0",
        }}
      >
        {formatMs(displayMs)}
      </div>

      {timer.mode === "pomodoro" && (
        <div className="progress-track" style={{ height: 9, marginBottom: 18 }}>
          <div
            className="progress-fill"
            style={{
              width: `${elapsedPct}%`,
              background: timer.phase === "break" ? "var(--success)" : "var(--accent)",
            }}
          />
        </div>
      )}

      {timer.is_finished && (
        <div className="banner banner-warning" style={{ marginBottom: 16 }}>
          <span>
            {timer.phase === "study"
              ? "Study block finished! Log this session and take a 10-minute break."
              : "Break finished! Switch back to your next study block."}
          </span>
        </div>
      )}

      <div className="grid-equal-2" style={{ marginBottom: 16 }}>
        <div className="field">
          <label>Subject</label>
          <select
            className="select"
            value={timer.subject_id ?? ""}
            onChange={(e) => {
              const sid = e.target.value ? Number(e.target.value) : null;
              onAction({ action: "link", subject_id: sid, topic_id: null, block_id: timer.block_id });
            }}
          >
            <option value="">Select subject…</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.short_name} — {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Topic (optional)</label>
          <select
            className="select"
            value={timer.topic_id ?? ""}
            onChange={(e) => {
              const tid = e.target.value ? Number(e.target.value) : null;
              onAction({ action: "link", subject_id: timer.subject_id, topic_id: tid, block_id: timer.block_id });
            }}
          >
            <option value="">No specific topic</option>
            {filteredTopics.map((t) => (
              <option key={t.id} value={t.id}>
                [{t.unit}] {t.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field" style={{ marginBottom: 16 }}>
        <label>Session notes (saved when you log the session)</label>
        <input
          className="input"
          placeholder="What did you cover or get stuck on?"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      <div className="row" style={{ justifyContent: "center" }}>
        <button
          className="btn btn-primary"
          onClick={() => onAction({ action: timer.is_running ? "pause" : "start" })}
        >
          {timer.is_running ? (
            <>
              <Pause size={16} /> Pause
            </>
          ) : (
            <>
              <Play size={16} /> Start
            </>
          )}
        </button>
        <button className="btn" onClick={() => onAction({ action: "reset" })}>
          <RotateCcw size={16} /> Reset
        </button>
        <button
          className="btn btn-success"
          onClick={async () => {
            await onAction({ action: "complete_and_log", notes });
            setNotes("");
          }}
        >
          <CheckCircle2 size={16} /> Finish &amp; Log Session
        </button>
        {timer.block_id !== null && (
          <button
            className="btn"
            onClick={async () => {
              await onAction({
                action: "complete_and_log",
                notes,
                mark_block_status: "partial",
              });
              setNotes("");
            }}
          >
            Cut Short (Partial)
          </button>
        )}
      </div>

      <p className="small dim" style={{ textAlign: "center", marginTop: 16, marginBottom: 0 }}>
        Timer state is persisted in SQLite on the backend and survives page refreshes &amp; browser restarts.
      </p>
    </div>
  );
};
