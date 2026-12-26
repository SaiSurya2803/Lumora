import React from "react";
import { BarChart3, Clock, AlertTriangle, TrendingUp, Award } from "lucide-react";
import { apiFetch } from "../api";

interface AnalyticsData {
  total_study_hours: number;
  total_sessions: number;
  planned_hours_total: number;
  actual_hours_total: number;
  overall_quiz_accuracy: number | null;
  total_quiz_attempts: number;
  best_time_of_day: string | null;
  time_of_day_breakdown: Array<{ bucket: string; hours: number; sessions: number }>;
  daily_study_hours: Array<{ day: string; hours: number }>;
  planned_vs_actual: Array<{
    subject_id: number;
    subject_short: string;
    subject_name: string;
    color: string;
    planned_hours: number;
    actual_hours: number;
    blocks_completed: number;
    blocks_total: number;
    blocks_missed: number;
  }>;
  quiz_trend: Array<{
    id: number;
    created_at: string;
    score_pct: number;
    correct_count: number;
    total_count: number;
    subject_short: string;
    topic_name: string | null;
  }>;
  weak_topics: Array<{
    topic_id: number;
    subject_short: string;
    exam_date: string;
    name: string;
    best_quiz_score: number | null;
    reasons: string[];
  }>;
  readiness_formula: string;
  readiness_per_subject: Array<{
    subject_id: number;
    subject_short: string;
    subject_name: string;
    exam_date: string;
    color: string;
    score: number | null;
    quiz_count: number;
    components: {
      progress_pct: number;
      quiz_accuracy_pct: number | null;
      mastered_pct: number;
      adherence_pct: number;
    };
    note: string | null;
  }>;
  media_summary: {
    videos_logged: number;
    unique_video_minutes: number;
    reading_sessions: number;
    reading_active_minutes: number;
    reading_tab_switches: number;
    focus_estimate_sessions: number;
    focus_estimate_avg_pct: number | null;
  };
}

export const AnalyticsView: React.FC = () => {
  const [data, setData] = React.useState<AnalyticsData | null>(null);
  const [error, setError] = React.useState<string>("");

  React.useEffect(() => {
    apiFetch<AnalyticsData>("/api/analytics/overview")
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load analytics"));
  }, []);

  if (error) return <div className="banner banner-danger">{error}</div>;
  if (!data) return <div className="card muted small">Loading measured analytics…</div>;

  const maxPlanned = Math.max(1, ...data.planned_vs_actual.map((x) => Math.max(x.planned_hours, x.actual_hours)));

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="page-hero">
        <div>
          <span className="section-label">Measured Insights · No fabricated metrics</span>
          <h1 className="hero-headline" style={{ marginTop: 6 }}>
            Study analytics &amp; <em>readiness.</em>
          </h1>
        </div>
      </div>

      <div className="grid-kpi">
        <div className="kpi-cell">
          <div className="section-label">Logged Study Hours</div>
          <div className="mono" style={{ fontSize: 28, fontWeight: 600, marginTop: 6, letterSpacing: "-0.04em" }}>
            {data.total_study_hours}h
          </div>
          <div className="small dim">{data.total_sessions} session(s)</div>
        </div>
        <div className="kpi-cell">
          <div className="section-label">Planned vs Actual</div>
          <div className="mono" style={{ fontSize: 24, fontWeight: 600, marginTop: 8, letterSpacing: "-0.03em" }}>
            {data.actual_hours_total}h / {data.planned_hours_total}h
          </div>
          <div className="small dim">across non-rest blocks</div>
        </div>
        <div className="kpi-cell">
          <div className="section-label">Quiz Accuracy</div>
          <div className="mono" style={{ fontSize: 28, fontWeight: 600, marginTop: 6, letterSpacing: "-0.04em" }}>
            {data.overall_quiz_accuracy !== null ? `${data.overall_quiz_accuracy}%` : "—"}
          </div>
          <div className="small dim">
            {data.total_quiz_attempts > 0
              ? `${data.total_quiz_attempts} attempt(s)`
              : "No quizzes taken yet"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="section-label">Best Time of Day</div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 10, letterSpacing: "-0.02em" }}>
            {data.best_time_of_day ?? "Not measured yet"}
          </div>
          <div className="small dim">based on logged sessions</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Award size={17} /> Readiness Score per Subject
            </h3>
            <p className="small muted mono" style={{ margin: "4px 0 0" }}>
              Formula: {data.readiness_formula}
            </p>
          </div>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Subject</th>
                <th>Exam</th>
                <th>Progress (40%)</th>
                <th>Quiz Acc (35%)</th>
                <th>Mastered (15%)</th>
                <th>Adherence (10%)</th>
                <th>Readiness</th>
              </tr>
            </thead>
            <tbody>
              {data.readiness_per_subject.map((s) => (
                <tr key={s.subject_id}>
                  <td>
                    <span className="pill" style={{ background: `${s.color}22`, color: s.color, marginRight: 6 }}>
                      {s.subject_short}
                    </span>
                    {s.subject_name}
                  </td>
                  <td className="mono small" style={{ whiteSpace: "nowrap" }}>{s.exam_date}</td>
                  <td className="mono">{s.components.progress_pct}%</td>
                  <td className="mono">
                    {s.components.quiz_accuracy_pct !== null ? `${s.components.quiz_accuracy_pct}%` : "—"}
                  </td>
                  <td className="mono">{s.components.mastered_pct}%</td>
                  <td className="mono">{s.components.adherence_pct}%</td>
                  <td className="mono" style={{ whiteSpace: "nowrap" }}>
                    {s.score !== null ? (
                      <span className={`pill ${s.score >= 75 ? "pill-success" : s.score >= 45 ? "pill-warning" : "pill-danger"}`}>
                        {s.score}
                      </span>
                    ) : (
                      <span className="pill pill-muted" title={s.note ?? ""}>Needs ≥1 quiz</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid-equal-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <BarChart3 size={16} /> Planned vs Actual Hours by Subject
            </h3>
          </div>
          <div className="stack">
            {data.planned_vs_actual.map((item) => (
              <div key={item.subject_id} className="stack-sm">
                <div className="row between small">
                  <strong>{item.subject_short}</strong>
                  <span className="mono muted">
                    {item.actual_hours}h actual / {item.planned_hours}h planned · {item.blocks_completed}/{item.blocks_total} done
                  </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div className="progress-track" style={{ height: 6 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${(item.planned_hours / maxPlanned) * 100}%`, background: "rgba(148,163,184,0.38)" }}
                    />
                  </div>
                  <div className="progress-track" style={{ height: 6 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${(item.actual_hours / maxPlanned) * 100}%`, background: item.color }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <TrendingUp size={16} /> Quiz Accuracy Trend
            </h3>
          </div>
          {data.quiz_trend.length === 0 ? (
            <p className="muted small">
              No quizzes recorded yet — Lumora does not plot placeholder or estimated accuracy numbers.
            </p>
          ) : (
            <div className="stack-sm">
              {data.quiz_trend.map((q) => (
                <div key={q.id} className="row between small" style={{ padding: "6px 10px", borderRadius: 8, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
                  <span>
                    <strong>{q.subject_short}</strong> {q.topic_name ? `— ${q.topic_name}` : ""}
                  </span>
                  <span className="mono">
                    {q.correct_count}/{q.total_count} ({q.score_pct}%)
                  </span>
                </div>
              ))}
            </div>
          )}

          <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "16px 0" }} />
          <h4 className="card-title" style={{ marginBottom: 8 }}>
            <Clock size={15} /> Time-of-Day Breakdown
          </h4>
          {data.time_of_day_breakdown.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>Log sessions with the Focus Timer to measure your best study window.</p>
          ) : (
            data.time_of_day_breakdown.map((b) => (
              <div key={b.bucket} className="row between small" style={{ padding: "4px 0" }}>
                <span>{b.bucket}</span>
                <span className="mono">{b.hours}h ({b.sessions} session{b.sessions === 1 ? "" : "s"})</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid-equal-2">
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: 10 }}>
            <AlertTriangle size={16} /> Weak Topics ({data.weak_topics.length})
          </h3>
          {data.weak_topics.slice(0, 8).map((wt) => (
            <div key={wt.topic_id} className="small" style={{ padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
              <strong>{wt.subject_short}</strong> — {wt.name}: <span className="muted">{wt.reasons.join(" · ")}</span>
            </div>
          ))}
          {data.weak_topics.length === 0 && (
            <p className="small muted" style={{ margin: 0 }}>No weak topics currently flagged.</p>
          )}
        </div>

        <div className="card">
          <h3 className="card-title" style={{ marginBottom: 10 }}>Video, Reading &amp; Focus Estimate Summary</h3>
          <div className="stack-sm small">
            <div className="row between">
              <span className="muted">Videos logged / unique watch time</span>
              <span className="mono">{data.media_summary.videos_logged} / {data.media_summary.unique_video_minutes}m</span>
            </div>
            <div className="row between">
              <span className="muted">Reading sessions / active time / tab switches</span>
              <span className="mono">
                {data.media_summary.reading_sessions} / {data.media_summary.reading_active_minutes}m / {data.media_summary.reading_tab_switches}
              </span>
            </div>
            <div className="row between">
              <span className="muted">Webcam focus estimate avg (NOT understanding)</span>
              <span className="mono">
                {data.media_summary.focus_estimate_avg_pct !== null
                  ? `${data.media_summary.focus_estimate_avg_pct}% (${data.media_summary.focus_estimate_sessions} sess)`
                  : "Not recorded"}
              </span>
            </div>
          </div>
          <p className="small dim" style={{ marginTop: 10, marginBottom: 0 }}>
            Webcam focus estimates reflect rough face/gaze presence only and never claim to measure comprehension.
          </p>
        </div>
      </div>
    </div>
  );
};
