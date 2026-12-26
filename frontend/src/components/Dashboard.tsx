import React from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Play,
  RefreshCw,
  FolderOpen,
  XCircle,
  PauseCircle,
} from "lucide-react";
import type { BlockStatus, DashboardData, StudyBlock } from "../types";

interface DashboardProps {
  data: DashboardData;
  onStartBlockTimer: (block: StudyBlock) => Promise<void>;
  onUpdateBlockStatus: (block: StudyBlock, status: BlockStatus) => Promise<void>;
  onReplan: () => Promise<void>;
  onNavigate: (tab: string, subjectId?: number) => void;
  replanning: boolean;
}

const STATUS_PILL: Record<BlockStatus, { cls: string; label: string }> = {
  planned: { cls: "pill-muted", label: "Planned" },
  in_progress: { cls: "pill-info", label: "In Progress" },
  completed: { cls: "pill-success", label: "Done" },
  partial: { cls: "pill-warning", label: "Partial" },
  missed: { cls: "pill-danger", label: "Missed" },
  skipped: { cls: "pill-muted", label: "Skipped" },
};

export const Dashboard: React.FC<DashboardProps> = ({
  data,
  onStartBlockTimer,
  onUpdateBlockStatus,
  onReplan,
  onNavigate,
  replanning,
}) => {
  const nearestExam = data.subjects.find((s) => (s.days_left ?? -1) >= 0);

  return (
    <div className="stack" style={{ gap: 20 }}>
      {data.missing_materials.length > 0 && (
        <div className="banner banner-warning">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <strong>Missing study materials for {data.missing_materials.length} subject(s):</strong>{" "}
            {data.missing_materials.join(", ")}. Place files inside{" "}
            <code className="mono">./materials/&lt;subject&gt;/</code> and scan — ExamPilot never invents syllabus topics.
          </div>
          <button className="btn btn-sm" onClick={() => onNavigate("materials")}>
            <FolderOpen size={14} /> Open Materials
          </button>
        </div>
      )}

      {data.latest_replan?.overload?.overloaded && (
        <div className="banner banner-danger">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <strong>Schedule overload detected:</strong>{" "}
            {data.latest_replan.overload.unplaced_blocks} block(s) (
            {data.latest_replan.overload.deficit_hours}h) no longer fit before exams.
            Open Planner to view deprioritisation suggestions.
          </div>
          <button className="btn btn-sm btn-danger" onClick={() => onNavigate("planner")}>
            Inspect Plan
          </button>
        </div>
      )}

      <div className="row between">
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            Exam Countdowns{" "}
            {nearestExam && (
              <span className="pill pill-accent" style={{ marginLeft: 8 }}>
                Next: {nearestExam.short_name} in {nearestExam.days_left}d
              </span>
            )}
          </h3>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Daily target: <strong>{data.sleep_window.daily_study_hours}h/day</strong> (50m study / 10m break) · Sleep protected:{" "}
            <span className="mono">
              {data.sleep_window.start}–{data.sleep_window.end}
            </span>
          </p>
        </div>
        <div className="row">
          {data.overdue_missed_count > 0 && (
            <span className="pill pill-warning">
              {data.overdue_missed_count} missed/partial block(s)
            </span>
          )}
          <button className="btn btn-primary" onClick={onReplan} disabled={replanning}>
            <RefreshCw size={14} /> {replanning ? "Replanning…" : "Adaptive Replan"}
          </button>
        </div>
      </div>

      <div className="grid-countdown">
        {data.subjects.map((subj) => {
          const days = subj.days_left ?? 0;
          const prog = subj.progress;
          const pct = prog?.progress_pct ?? 0;
          const urgency =
            days < 0 ? "Past" : days === 0 ? "TODAY" : `${days}d`;
          return (
            <div
              key={subj.id}
              className="subject-tile"
              style={{ ["--tile-color" as string]: subj.color }}
              onClick={() => onNavigate("materials", subj.id)}
            >
              <div className="row between" style={{ alignItems: "flex-start", flexWrap: "nowrap", gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: subj.color }}>
                    {subj.short_name}
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 2, lineHeight: 1.3 }}>
                    {subj.name}
                  </div>
                </div>
                <div className="days-badge mono" style={{ flexShrink: 0, color: days <= 3 && days >= 0 ? "var(--danger)" : "var(--text)" }}>
                  {urgency}
                </div>
              </div>
              <div className="row between small muted">
                <span className="mono">{subj.exam_date}</span>
                <span>{pct}% topics</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%`, background: subj.color }} />
              </div>
              <div className="row between small dim">
                <span>
                  {prog?.counts.mastered ?? 0}/{prog?.total_topics ?? 0} mastered
                </span>
                <span>
                  {prog?.avg_quiz_accuracy !== null && prog?.avg_quiz_accuracy !== undefined
                    ? `Quiz: ${prog.avg_quiz_accuracy}%`
                    : "Quiz: —"}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <Calendar size={16} />
              {data.showing_upcoming_day
                ? `Upcoming Schedule (${data.schedule_display_date})`
                : `Today's Study Blocks (${data.today})`}
            </h3>
            <button className="btn btn-sm" onClick={() => onNavigate("planner")}>
              Full Timetable
            </button>
          </div>
          {data.showing_upcoming_day && (
            <div className="banner banner-info" style={{ marginBottom: 12 }}>
              <Clock size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                No blocks scheduled for today ({data.today}). Showing your next scheduled day (
                <strong>{data.schedule_display_date}</strong>) from your starting timetable.
              </span>
            </div>
          )}
          <div className="stack-sm">
            {data.today_blocks.map((blk) => {
              const st = STATUS_PILL[blk.status];
              return (
                <div
                  key={blk.id}
                  className={`block-item ${blk.status}`}
                  style={{ borderLeftColor: blk.subject_color ?? "var(--accent)" }}
                >
                  <div style={{ minWidth: 200, flex: 1 }}>
                    <div className="row" style={{ gap: 6, marginBottom: 3 }}>
                      <span className="mono small" style={{ fontWeight: 600 }}>
                        {blk.start_time}–{blk.end_time}
                      </span>
                      <span className={`pill ${st.cls}`}>{st.label}</span>
                      {blk.block_type !== "study" && (
                        <span className="pill pill-info">{blk.block_type.replace("_", " ")}</span>
                      )}
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 500 }}>{blk.title}</div>
                    {blk.reason && (
                      <div className="small dim" style={{ marginTop: 2 }}>
                        {blk.reason}
                      </div>
                    )}
                  </div>
                  {blk.block_type !== "exam_rest" && (
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => onStartBlockTimer(blk)}
                        title="Start timer for this block"
                      >
                        <Play size={12} /> Timer
                      </button>
                      <button
                        className="btn btn-sm btn-success"
                        onClick={() => onUpdateBlockStatus(blk, "completed")}
                        title="Mark completed"
                      >
                        <CheckCircle2 size={12} />
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => onUpdateBlockStatus(blk, "partial")}
                        title="Mark cut short (partial)"
                      >
                        <PauseCircle size={12} />
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => onUpdateBlockStatus(blk, "missed")}
                        title="Mark missed (replan will redistribute)"
                      >
                        <XCircle size={12} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {data.today_blocks.length === 0 && (
              <p className="muted small">No study blocks yet. Open Planner to generate or add blocks.</p>
            )}
          </div>
        </div>

        <div className="stack" style={{ gap: 16 }}>
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Progress per Subject</h3>
              <button className="btn btn-sm" onClick={() => onNavigate("materials")}>
                Edit Topics
              </button>
            </div>
            <div className="stack">
              {data.subjects.map((s) => {
                const p = s.progress!;
                return (
                  <div key={s.id} className="stack-sm">
                    <div className="row between small">
                      <span style={{ fontWeight: 600 }}>{s.name}</span>
                      <span className="mono muted">
                        {p.counts.mastered}M · {p.counts.studied}S · {p.counts.studying}… · {p.counts.not_started}N
                      </span>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${p.progress_pct}%`, background: s.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="small dim" style={{ marginTop: 12, marginBottom: 0 }}>
              M = Mastered (requires ≥80% quiz), S = Studied, … = Studying, N = Not started.
            </p>
          </div>

          {data.latest_replan && (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Latest Adaptive Replan</h3>
                <span className="small dim mono">{data.latest_replan.created_at}</span>
              </div>
              <p className="small" style={{ margin: "0 0 10px" }}>
                {data.latest_replan.summary}
              </p>
              {data.latest_replan.changes.slice(0, 4).map((c, idx) => (
                <div key={idx} className="small muted" style={{ padding: "4px 0", borderTop: "1px solid var(--border)" }}>
                  <strong>{c.subject}</strong>: {c.from_date} → <span className="mono">{c.to_date} {c.start_time}</span> — {c.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
