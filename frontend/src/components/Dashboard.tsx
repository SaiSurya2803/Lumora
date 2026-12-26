import React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  FolderOpen,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import type { BlockStatus, DashboardData, StudyBlock } from "../types";
import { StarterWelcome, StickyPad } from "./StarterKit";

interface DashboardProps {
  data: DashboardData;
  totalMaterials: number;
  loadingStarter: boolean;
  onLoadStarter: () => Promise<void>;
  onStartBlockTimer: (block: StudyBlock) => Promise<void>;
  onUpdateBlockStatus: (block: StudyBlock, status: BlockStatus) => Promise<void>;
  onReplan: () => Promise<void>;
  onNavigate: (tab: string, subjectId?: number) => void;
  replanning: boolean;
}

const STATUS_DOT: Record<BlockStatus, string> = {
  planned: "var(--text-dim)",
  in_progress: "var(--info)",
  completed: "var(--success)",
  partial: "var(--warning)",
  missed: "var(--danger)",
  skipped: "var(--text-dim)",
};

function formatShortStamp(isoDate: string): string {
  const dt = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  return dt.toLocaleDateString("en-US", { month: "short", day: "2-digit" }).toUpperCase();
}

export const Dashboard: React.FC<DashboardProps> = ({
  data,
  totalMaterials,
  loadingStarter,
  onLoadStarter,
  onStartBlockTimer,
  onUpdateBlockStatus,
  onReplan,
  onNavigate,
  replanning,
}) => {
  const nearestExam = data.subjects.find((s) => (s.days_left ?? -1) >= 0) ?? data.subjects[0];
  const totalTopicsAll = data.subjects.reduce((a, s) => a + (s.progress?.total_topics ?? 0), 0);
  const masteredAll = data.subjects.reduce((a, s) => a + (s.progress?.counts.mastered ?? 0), 0);
  const nextUpBlock = data.today_blocks.find(
    (b) => b.block_type !== "exam_rest" && b.status !== "completed"
  );

  return (
    <div className="stack" style={{ gap: 22 }}>
      {/* Open Classroom Board Masthead */}
      <div className="hero-open">
        <div>
          <span className="hero-eyebrow">
            <span className="status-dot amber" />
            CSE Sem 5 · {data.sleep_window.daily_study_hours}h/day · Sleep {data.sleep_window.start}–{data.sleep_window.end}
          </span>
          <h1 className="hero-headline">
            {nearestExam ? (
              <>
                {nearestExam.name}
                <br />
                in{" "}
                <span className="hero-accent-wrap">
                  {nearestExam.days_left} days
                  <svg
                    viewBox="0 0 220 14"
                    fill="none"
                    preserveAspectRatio="none"
                    style={{
                      position: "absolute",
                      left: -2,
                      right: -2,
                      bottom: -4,
                      width: "calc(100% + 4px)",
                      height: 11,
                    }}
                  >
                    <path
                      d="M3 9.5C45 3 115 2.5 217 8.5"
                      stroke="currentColor"
                      strokeWidth="3.6"
                      strokeLinecap="round"
                      opacity="0.72"
                    />
                  </svg>
                </span>
                .
              </>
            ) : (
              <>Today&apos;s classroom board.</>
            )}
          </h1>
          <p className="hero-sub">
            {totalTopicsAll > 0
              ? `${masteredAll} of ${totalTopicsAll} topics mastered (≥80% quiz unlocks Mastered).`
              : "50-minute chalk sprints & 10-minute breaks — calm, adaptive, and ready before you upload Drive."}
          </p>
        </div>

        <div className="row" style={{ gap: 9 }}>
          {data.overdue_missed_count > 0 && (
            <span className="pill pill-warning">{data.overdue_missed_count} missed/partial</span>
          )}
          <button className="btn" onClick={onReplan} disabled={replanning}>
            <RefreshCw size={13} /> {replanning ? "Replanning…" : "Replan"}
          </button>
          {nextUpBlock && (
            <button className="btn btn-primary" onClick={() => onStartBlockTimer(nextUpBlock)}>
              <Play size={13} style={{ marginLeft: 1 }} /> Start 50m Focus
            </button>
          )}
        </div>
      </div>

      {/* Welcoming Starter Board before Drive upload — no noisy yellow warning wall */}
      {totalMaterials === 0 ? (
        <StarterWelcome
          missingCount={data.missing_materials.length}
          hasTopics={totalTopicsAll > 0}
          loadingStarter={loadingStarter}
          onLoadStarter={onLoadStarter}
          onNavigate={(t) => onNavigate(t)}
        />
      ) : data.missing_materials.length > 0 ? (
        <div className="banner banner-info">
          <AlertTriangle size={16} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1 }}>
            <strong>Notes not uploaded yet for {data.missing_materials.length} subject(s):</strong>{" "}
            {data.missing_materials.join(", ")}.
          </span>
          <button className="btn btn-sm" onClick={() => onNavigate("materials")}>
            <FolderOpen size={13} /> Open Notes
          </button>
        </div>
      ) : null}

      {data.latest_replan?.overload?.overloaded && (
        <div className="banner banner-danger">
          <AlertTriangle size={16} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1 }}>
            <strong>Overload alert:</strong> {data.latest_replan.overload.unplaced_blocks} block(s) (
            {data.latest_replan.overload.deficit_hours}h) no longer fit before exams.
          </span>
          <button className="btn btn-sm btn-danger" onClick={() => onNavigate("planner")}>
            Inspect Schedule
          </button>
        </div>
      )}

      {/* Taped Index-Card Exam Pinboard */}
      <div>
        <div className="row between" style={{ marginBottom: 14, padding: "0 2px" }}>
          <span className="section-label">Exam pinboard · {data.subjects.length} subjects</span>
          <button className="btn btn-sm btn-ghost" onClick={() => onNavigate("settings")}>
            Edit dates <ArrowRight size={12} />
          </button>
        </div>

        <div className="ticket-deck">
          {data.subjects.map((subj, idx) => {
            const days = subj.days_left ?? 0;
            const pct = subj.progress?.progress_pct ?? 0;
            return (
              <button
                key={subj.id}
                className={`exam-ticket ${idx === 0 ? "next" : ""}`}
                onClick={() => onNavigate("materials", subj.id)}
              >
                <div className="ticket-stripe" style={{ background: subj.color }} />
                <div className="ticket-body">
                  <div className="ticket-code">
                    <span>{subj.short_name}</span>
                    {idx === 0 && <span className="pill pill-accent" style={{ height: 18, fontSize: 9.5, padding: "0 6px" }}>NEXT</span>}
                  </div>
                  <div className={`ticket-days ${days <= 3 && days >= 0 ? "urgent" : ""}`}>
                    {days < 0 ? "Past" : days === 0 ? "Today" : `${days}d`}
                  </div>
                  <div className="ticket-name">{subj.name}</div>
                </div>
                <div className="ticket-tear">
                  <span>{formatShortStamp(subj.exam_date)}</span>
                  <span>{Math.round(pct)}%</span>
                </div>
              </button>
            );
          })}

          <button className="ticket-add" onClick={() => onNavigate("materials")}>
            <Plus size={18} />
            <span>Add subject</span>
          </button>
        </div>
      </div>

      {/* Main Open-Desk Split: Notebook Agenda Queue + Subject Mastery */}
      <div className="grid-2">
        <div className="card card-flush">
          <div className="card-header">
            <h3 className="card-title">
              <Calendar size={17} color="var(--accent)" />
              {data.showing_upcoming_day
                ? `Upcoming agenda · ${data.schedule_display_date}`
                : `Today's agenda · ${data.today}`}
            </h3>
            <div className="row" style={{ gap: 6 }}>
              {data.showing_upcoming_day && (
                <span className="pill pill-info">
                  <Clock size={11} /> Next day
                </span>
              )}
              <button className="btn btn-sm btn-ghost" onClick={() => onNavigate("planner")}>
                Full schedule <ArrowRight size={12} />
              </button>
            </div>
          </div>

          <div className="queue-list">
            {data.today_blocks.map((blk) => (
              <div key={blk.id} className={`queue-row ${blk.status}`}>
                <div className="row" style={{ gap: 12, flex: 1, minWidth: 210, flexWrap: "nowrap" }}>
                  <span className="queue-time">
                    {blk.start_time}–{blk.end_time}
                  </span>
                  <span
                    title={blk.status}
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 99,
                      border: `2px solid ${STATUS_DOT[blk.status]}`,
                      background: blk.status === "completed" ? STATUS_DOT.completed : "transparent",
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {blk.title}
                    </div>
                    {blk.reason && (
                      <div className="small dim" style={{ fontSize: 11.5 }}>
                        {blk.reason}
                      </div>
                    )}
                  </div>
                </div>

                {blk.block_type !== "exam_rest" && (
                  <div className="queue-actions">
                    <button className="btn btn-icon btn-primary" onClick={() => onStartBlockTimer(blk)} title="Start timer">
                      <Play size={11} style={{ marginLeft: 1 }} />
                    </button>
                    <button className="btn btn-icon btn-success" onClick={() => onUpdateBlockStatus(blk, "completed")} title="Done">
                      <Check size={12} />
                    </button>
                    <button className="btn btn-icon" onClick={() => onUpdateBlockStatus(blk, "partial")} title="Partial">
                      <PauseCircle size={12} />
                    </button>
                    <button className="btn btn-icon btn-danger" onClick={() => onUpdateBlockStatus(blk, "missed")} title="Missed">
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {data.today_blocks.length === 0 && (
              <div style={{ padding: 24 }} className="small muted">
                No study blocks scheduled yet. Open Schedule to generate or add blocks.
              </div>
            )}
          </div>
        </div>

        <div className="stack" style={{ gap: 18 }}>
          <StickyPad />

          <div className="card card-flush">
            <div className="card-header">
              <h3 className="card-title">Subject mastery</h3>
              <button className="btn btn-sm btn-ghost" onClick={() => onNavigate("materials")}>
                Edit topics
              </button>
            </div>
            <div className="queue-list">
              {data.subjects.map((s) => {
                const p = s.progress!;
                const tot = Math.max(1, p.total_topics);
                return (
                  <div key={s.id} className="queue-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 7, padding: "12px 22px" }}>
                    <div className="row between">
                      <span className="row" style={{ gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: 99, background: s.color }} />
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{s.name}</span>
                      </span>
                      <span className="mono small dim" style={{ fontSize: 11 }}>
                        {p.counts.mastered}/{p.total_topics}
                      </span>
                    </div>
                    <div className="mastery-bar">
                      {p.total_topics > 0 && (
                        <>
                          <div style={{ width: `${(p.counts.mastered / tot) * 100}%`, background: "var(--success)" }} title="Mastered" />
                          <div style={{ width: `${(p.counts.studied / tot) * 100}%`, background: "var(--info)" }} title="Studied" />
                          <div style={{ width: `${(p.counts.studying / tot) * 100}%`, background: "var(--accent)" }} title="Studying" />
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="row small dim" style={{ padding: "11px 22px", borderTop: "1px dashed var(--border-strong)", gap: 14, fontSize: 11 }}>
              <span className="row" style={{ gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 99, background: "var(--success)" }} /> Mastered</span>
              <span className="row" style={{ gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 99, background: "var(--info)" }} /> Studied</span>
              <span className="row" style={{ gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 99, background: "var(--accent)" }} /> Studying</span>
            </div>
          </div>

          {data.latest_replan && (
            <div className="card">
              <div className="card-header" style={{ marginBottom: 8 }}>
                <h3 className="card-title">Latest replan</h3>
                <span className="mono small dim" style={{ fontSize: 10.5 }}>{data.latest_replan.created_at}</span>
              </div>
              <p className="small muted" style={{ margin: "0 0 8px" }}>
                {data.latest_replan.summary}
              </p>
              {data.latest_replan.changes.slice(0, 3).map((c, idx) => (
                <div key={idx} className="small dim" style={{ padding: "5px 0", borderTop: "1px dashed var(--border)", fontSize: 11.5 }}>
                  <strong style={{ color: "var(--text-secondary)" }}>{c.subject}</strong>: {c.from_date} →{" "}
                  <span className="mono">{c.to_date} {c.start_time}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
