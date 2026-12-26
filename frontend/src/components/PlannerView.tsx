import React from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import type { BlockStatus, ReplanLog, StudyBlock, Subject } from "../types";

interface PlannerViewProps {
  blocks: StudyBlock[];
  replanLogs: ReplanLog[];
  subjects: Subject[];
  sleepWindow: { start: string; end: string; daily_study_hours: number };
  onStartBlockTimer: (block: StudyBlock) => Promise<void>;
  onUpdateBlockStatus: (block: StudyBlock, status: BlockStatus) => Promise<void>;
  onReplan: (fromDate?: string) => Promise<void>;
  onResetStarting: () => Promise<void>;
  onCreateBlock: (payload: {
    plan_date: string;
    start_time: string;
    end_time: string;
    subject_id: number | null;
    title: string;
    planned_minutes: number;
  }) => Promise<void>;
  replanning: boolean;
}

export const PlannerView: React.FC<PlannerViewProps> = ({
  blocks,
  replanLogs,
  subjects,
  sleepWindow,
  onStartBlockTimer,
  onUpdateBlockStatus,
  onReplan,
  onResetStarting,
  onCreateBlock,
  replanning,
}) => {
  const uniqueDates = React.useMemo(() => {
    const s = new Set(blocks.map((b) => b.plan_date));
    return Array.from(s).sort();
  }, [blocks]);

  const [selectedDate, setSelectedDate] = React.useState<string>(() => uniqueDates[0] ?? "2026-12-27");
  const [newStart, setNewStart] = React.useState("18:00");
  const [newEnd, setNewEnd] = React.useState("18:50");
  const [newSubjId, setNewSubjId] = React.useState<string>(String(subjects[0]?.id ?? ""));
  const [newTitle, setNewTitle] = React.useState("");

  React.useEffect(() => {
    if (uniqueDates.length > 0 && !uniqueDates.includes(selectedDate)) {
      setSelectedDate(uniqueDates[0]);
    }
  }, [uniqueDates, selectedDate]);

  const dayBlocks = blocks.filter((b) => b.plan_date === selectedDate);
  const examOnSelectedDay = subjects.find((s) => s.exam_date === selectedDate);
  const latestLog = replanLogs[0] ?? null;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Calendar size={17} /> Adaptive Timetable (50m study / 10m break)
            </h3>
            <p className="small muted" style={{ margin: "3px 0 0" }}>
              Sleep strictly blocked:{" "}
              <span className="mono">
                {sleepWindow.start}–{sleepWindow.end}
              </span>{" "}
              · Daily target: {sleepWindow.daily_study_hours}h/day
            </p>
          </div>
          <div className="row">
            <button
              className="btn btn-primary"
              onClick={() => onReplan(selectedDate)}
              disabled={replanning}
            >
              <RefreshCw size={14} /> {replanning ? "Replanning…" : "Adaptive Replan from Selected Day"}
            </button>
            <button className="btn" onClick={onResetStarting}>
              <RotateCcw size={14} /> Reset Starting Plan
            </button>
          </div>
        </div>

        <div className="date-strip">
          {uniqueDates.map((d) => {
            const isExam = subjects.some((s) => s.exam_date === d);
            const hasMissed = blocks.some(
              (b) => b.plan_date === d && (b.status === "missed" || b.status === "partial")
            );
            const active = d === selectedDate;
            const wd = new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
            return (
              <button
                key={d}
                className={`date-chip ${active ? "active" : ""} ${isExam ? "exam" : ""}`}
                onClick={() => setSelectedDate(d)}
                title={d}
              >
                <span className="weekday">{wd}</span>
                <span className="daynum">{d.slice(8)}</span>
                <span style={{ fontSize: 9, opacity: 0.65 }}>{d.slice(5, 7)}</span>
                {(isExam || hasMissed) && (
                  <span
                    style={{
                      position: "absolute",
                      top: 5,
                      right: 5,
                      width: 5,
                      height: 5,
                      borderRadius: 99,
                      background: isExam ? "var(--danger)" : "var(--warning)",
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {latestLog?.overload?.overloaded && (
        <div className="banner banner-danger">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div className="stack-sm" style={{ flex: 1 }}>
            <strong>Overload Warning — Work No Longer Fits Before Exams</strong>
            <span>
              {latestLog.overload.unplaced_blocks} block(s) ({latestLog.overload.deficit_hours}h) could not fit:
              {" "}
              {Object.entries(latestLog.overload.deficit_by_subject)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ")}
            </span>
            {latestLog.overload.suggestions.length > 0 && (
              <div style={{ marginTop: 6 }}>
                <strong className="small">Suggested to deprioritise:</strong>
                <ul style={{ margin: "4px 0 0 18px", padding: 0 }} className="small">
                  {latestLog.overload.suggestions.map((sg, i) => (
                    <li key={i}>
                      <strong>{sg.subject}</strong> — {sg.title}: {sg.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              {selectedDate}{" "}
              {examOnSelectedDay && (
                <span className="pill pill-danger">EXAM: {examOnSelectedDay.name}</span>
              )}
            </h3>
            <span className="small muted">{dayBlocks.length} block(s)</span>
          </div>

          <div className="stack-sm">
            {dayBlocks.map((blk) => (
              <div
                key={blk.id}
                className={`block-item ${blk.status}`}
                style={{ borderLeftColor: blk.subject_color ?? "var(--accent)" }}
              >
                <div style={{ flex: 1, minWidth: 190 }}>
                  <div className="row" style={{ gap: 6, marginBottom: 3 }}>
                    <span className="mono small" style={{ fontWeight: 600 }}>
                      {blk.start_time}–{blk.end_time}
                    </span>
                    <span className="small dim mono">break → {blk.break_end_time}</span>
                    <span className={`pill ${blk.status === "completed" ? "pill-success" : blk.status === "missed" ? "pill-danger" : blk.status === "partial" ? "pill-warning" : "pill-muted"}`}>
                      {blk.status}
                    </span>
                    <span className="pill pill-accent">{blk.block_type.replace("_", " ")}</span>
                  </div>
                  <div style={{ fontWeight: 500, fontSize: 13.5 }}>{blk.title}</div>
                  {blk.reason && (
                    <div className="small dim" style={{ marginTop: 2 }}>
                      {blk.reason}
                    </div>
                  )}
                </div>
                {blk.block_type !== "exam_rest" && (
                  <div className="row" style={{ gap: 5 }}>
                    <button className="btn btn-sm btn-primary" onClick={() => onStartBlockTimer(blk)}>
                      <Play size={12} />
                    </button>
                    <button className="btn btn-sm btn-success" onClick={() => onUpdateBlockStatus(blk, "completed")} title="Completed">
                      <CheckCircle2 size={12} />
                    </button>
                    <button className="btn btn-sm" onClick={() => onUpdateBlockStatus(blk, "partial")} title="Partial / cut short">
                      <PauseCircle size={12} />
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => onUpdateBlockStatus(blk, "missed")} title="Missed">
                      <XCircle size={12} />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {dayBlocks.length === 0 && (
              <p className="small muted">No blocks on this date.</p>
            )}
          </div>

          <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "16px 0" }} />
          <h4 style={{ margin: "0 0 10px", fontSize: 13 }}>Add Manual Study Block on {selectedDate}</h4>
          <div className="row">
            <input className="input mono" type="time" value={newStart} onChange={(e) => setNewStart(e.target.value)} />
            <input className="input mono" type="time" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} />
            <select className="select" value={newSubjId} onChange={(e) => setNewSubjId(e.target.value)}>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.short_name}
                </option>
              ))}
            </select>
            <input
              className="input"
              style={{ flex: 1, minWidth: 150 }}
              placeholder="Block title (e.g., Revise LL(1) parsing)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              onClick={async () => {
                if (!newTitle.trim()) return;
                await onCreateBlock({
                  plan_date: selectedDate,
                  start_time: newStart,
                  end_time: newEnd,
                  subject_id: newSubjId ? Number(newSubjId) : null,
                  title: newTitle.trim(),
                  planned_minutes: 50,
                });
                setNewTitle("");
              }}
            >
              <Plus size={14} /> Add
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Replan Change Log</h3>
            <span className="small muted">{replanLogs.length} event(s)</span>
          </div>
          <div className="stack">
            {replanLogs.map((log) => (
              <div
                key={log.id}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--bg-elev)",
                  border: "1px solid var(--border)",
                }}
              >
                <div className="row between small muted" style={{ marginBottom: 6 }}>
                  <span className="pill pill-info">{log.trigger}</span>
                  <span className="mono">{log.created_at}</span>
                </div>
                <div className="small" style={{ marginBottom: 8 }}>{log.summary}</div>
                {log.changes.slice(0, 8).map((c, idx) => (
                  <div key={idx} className="small dim" style={{ padding: "3px 0" }}>
                    <strong style={{ color: "var(--text-muted)" }}>{c.subject}</strong>: {c.from_date} →{" "}
                    <span className="mono">{c.to_date} {c.start_time}</span> ({c.reason})
                  </div>
                ))}
                {log.changes.length > 8 && (
                  <div className="small dim">…and {log.changes.length - 8} more adjustment(s).</div>
                )}
              </div>
            ))}
            {replanLogs.length === 0 && (
              <p className="small muted">
                Mark any session as <strong>Missed</strong> or <strong>Partial</strong>, then click{" "}
                <strong>Adaptive Replan</strong> to see what shifted and why.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
