import React from "react";
import { Play, Pause, RotateCcw, CheckCircle2, Coffee, BookOpen } from "lucide-react";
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

  React.useEffect(() => {
    if (compact || !timer) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        onAction({ action: timer.is_running ? "pause" : "start" });
      } else if (e.key.toLowerCase() === "r") {
        onAction({ action: "reset" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact, timer, onAction]);

  if (!timer) return null;

  const activeSubject = subjects.find((s) => s.id === timer.subject_id) ?? null;
  const filteredTopics = timer.subject_id
    ? topics.filter((t) => t.subject_id === timer.subject_id)
    : topics;

  if (compact) {
    return (
      <div className="timer-pill-bar">
        <span
          className={`status-dot ${timer.phase === "break" ? "" : "amber"} ${timer.is_running ? "pulse" : ""}`}
        />
        <span
          className="mono"
          style={{ fontWeight: 600, fontSize: 12.5, minWidth: 44, cursor: "pointer", letterSpacing: "-0.02em" }}
          onClick={onOpenFull}
          title="Open Focus Timer"
        >
          {formatMs(displayMs)}
        </span>
        {activeSubject && (
          <span
            className="small dim"
            style={{ cursor: "pointer", maxWidth: 68, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            onClick={onOpenFull}
          >
            {activeSubject.short_name}
          </span>
        )}
        <button
          className="btn btn-icon btn-primary"
          style={{ width: 22, height: 22, borderRadius: 99 }}
          onClick={() => onAction({ action: timer.is_running ? "pause" : "start" })}
          title={timer.is_running ? "Pause timer" : "Start timer"}
        >
          {timer.is_running ? <Pause size={10} /> : <Play size={10} style={{ marginLeft: 1 }} />}
        </button>
      </div>
    );
  }

  const progress =
    timer.mode === "pomodoro" && timer.target_duration_ms > 0
      ? Math.max(0, Math.min(1, (timer.target_duration_ms - displayMs) / timer.target_duration_ms))
      : timer.is_running
      ? 0.35
      : 0;

  const size = 304;
  const stroke = 7;
  const r = (size - stroke * 2) / 2 - 14;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - progress);
  const strokeColor =
    timer.phase === "break"
      ? "var(--success)"
      : timer.is_finished
      ? "var(--warning)"
      : activeSubject?.color ?? "var(--accent)";

  const ticks = Array.from({ length: 60 }, (_, i) => i);

  return (
    <div className="timer-studio">
      <div className="segmented" style={{ width: 290 }}>
        <button
          className={timer.mode === "pomodoro" ? "active" : ""}
          onClick={() => onAction({ action: "switch_mode", mode: "pomodoro" })}
        >
          Pomodoro (50/10)
        </button>
        <button
          className={timer.mode === "stopwatch" ? "active" : ""}
          onClick={() => onAction({ action: "switch_mode", mode: "stopwatch" })}
        >
          Stopwatch
        </button>
      </div>

      {timer.mode === "pomodoro" && (
        <div className="row" style={{ gap: 6 }}>
          <button
            className={`btn btn-sm ${timer.phase === "study" ? "btn-accent" : "btn-ghost"}`}
            onClick={() => onAction({ action: "switch_phase", phase: "study" })}
          >
            <BookOpen size={13} /> Focus Block
          </button>
          <button
            className={`btn btn-sm ${timer.phase === "break" ? "btn-success" : "btn-ghost"}`}
            onClick={() => onAction({ action: "switch_phase", phase: "break" })}
          >
            <Coffee size={13} /> Recovery Break
          </button>
        </div>
      )}

      {/* Precision SVG Dial */}
      <div className="dial-wrap">
        <svg width={size} height={size} style={{ position: "absolute", inset: 0, transform: "rotate(-90deg)" }}>
          {ticks.map((t) => {
            const major = t % 5 === 0;
            const angle = (t / 60) * 2 * Math.PI;
            const rOuter = size / 2 - 4;
            const rInner = major ? rOuter - 7 : rOuter - 3.5;
            const x1 = size / 2 + Math.cos(angle) * rInner;
            const y1 = size / 2 + Math.sin(angle) * rInner;
            const x2 = size / 2 + Math.cos(angle) * rOuter;
            const y2 = size / 2 + Math.sin(angle) * rOuter;
            return (
              <line
                key={t}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={major ? "var(--border-strong)" : "var(--border)"}
                strokeWidth={major ? 1.5 : 1}
              />
            );
          })}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--surface-3)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={strokeColor}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ transition: "stroke-dashoffset 0.5s linear, stroke 0.25s ease" }}
          />
        </svg>

        <div className="dial-center">
          <span className="section-label">
            {timer.is_running
              ? timer.phase === "break"
                ? "Resting"
                : "In Session"
              : timer.is_finished
              ? "Complete"
              : "Ready"}
          </span>
          <div className="timer-display-lg mono">{formatMs(displayMs)}</div>
          <span className="small muted">
            {activeSubject ? activeSubject.short_name : "Unassigned"}
          </span>
        </div>
      </div>

      {timer.is_finished && (
        <div className="banner banner-warning" style={{ width: "100%" }}>
          <span>
            {timer.phase === "study"
              ? "Study block finished — log this session and take a 10-minute break."
              : "Break finished — switch back to your next study block."}
          </span>
        </div>
      )}

      <div className="row" style={{ gap: 8 }}>
        <button
          className="btn btn-primary"
          style={{ height: 38, padding: "0 20px" }}
          onClick={() => onAction({ action: timer.is_running ? "pause" : "start" })}
        >
          {timer.is_running ? (
            <>
              <Pause size={15} /> Pause
            </>
          ) : (
            <>
              <Play size={15} /> Start
            </>
          )}
        </button>
        <button className="btn" style={{ height: 38 }} onClick={() => onAction({ action: "reset" })}>
          <RotateCcw size={14} /> Reset
        </button>
        <button
          className="btn btn-success"
          style={{ height: 38 }}
          onClick={async () => {
            await onAction({ action: "complete_and_log", notes });
            setNotes("");
          }}
        >
          <CheckCircle2 size={14} /> Finish &amp; Log Session
        </button>
        {timer.block_id !== null && (
          <button
            className="btn"
            style={{ height: 38 }}
            onClick={async () => {
              await onAction({
                action: "complete_and_log",
                notes,
                mark_block_status: "partial",
              });
              setNotes("");
            }}
          >
            Cut Short
          </button>
        )}
      </div>

      <div className="card" style={{ width: "100%", padding: 16 }}>
        <div className="grid-equal-2" style={{ marginBottom: 12 }}>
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
        <div className="field">
          <label>Session notes</label>
          <input
            className="input"
            placeholder="Capture a quick takeaway or blocker…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </div>

      <div className="row small dim" style={{ gap: 14 }}>
        <span className="row" style={{ gap: 5 }}><span className="kbd">Space</span> start / pause</span>
        <span className="row" style={{ gap: 5 }}><span className="kbd">R</span> reset</span>
        <span>Persisted in database across reloads</span>
      </div>
    </div>
  );
};
