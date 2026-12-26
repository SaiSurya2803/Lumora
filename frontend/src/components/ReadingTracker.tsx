import React from "react";
import { BookOpen, ChevronLeft, ChevronRight, Pause, Play, Save } from "lucide-react";
import { apiFetch } from "../api";
import type { MaterialItem, Subject } from "../types";

const IDLE_THRESHOLD_MS = 60_000;

export const ReadingTracker: React.FC<{
  subjects: Subject[];
  materials: MaterialItem[];
  onToast: (msg: string, kind?: "info" | "success" | "error") => void;
}> = ({ subjects, materials, onToast }) => {
  const [subjectId, setSubjectId] = React.useState<number>(subjects[0]?.id ?? 1);
  const subjMats = materials.filter((m) => m.subject_id === subjectId && m.page_count > 0);
  const [selectedMatId, setSelectedMatId] = React.useState<number | null>(null);
  const [pages, setPages] = React.useState<Array<{ page_num: number; text: string; ocr_used: number }>>([]);
  const [pageIdx, setPageIdx] = React.useState(0);

  const [tracking, setTracking] = React.useState(false);
  const [isIdle, setIsIdle] = React.useState(false);
  const [activeSec, setActiveSec] = React.useState(0);
  const [idleSec, setIdleSec] = React.useState(0);
  const [tabSwitches, setTabSwitches] = React.useState(0);
  const [timePerPage, setTimePerPage] = React.useState<Record<string, number>>({});
  const [coveredPages, setCoveredPages] = React.useState<number[]>([]);
  const [sessionId, setSessionId] = React.useState<number | null>(null);

  const lastActivityRef = React.useRef<number>(Date.now());
  const pageNum = pages[pageIdx]?.page_num ?? 1;

  React.useEffect(() => {
    if (!selectedMatId && subjMats[0]) {
      setSelectedMatId(subjMats[0].id);
    }
  }, [subjMats, selectedMatId]);

  React.useEffect(() => {
    if (!selectedMatId) {
      setPages([]);
      return;
    }
    apiFetch<{ pages: Array<{ page_num: number; text: string; ocr_used: number }> }>(
      `/api/materials/${selectedMatId}/pages`
    )
      .then((res) => {
        setPages(res.pages);
        setPageIdx(0);
        setTimePerPage({});
        setCoveredPages([]);
        setActiveSec(0);
        setIdleSec(0);
        setTabSwitches(0);
        setSessionId(null);
      })
      .catch(() => setPages([]));
  }, [selectedMatId]);

  // Idle & tab-switch listeners
  React.useEffect(() => {
    if (!tracking) return;
    const bump = () => {
      lastActivityRef.current = Date.now();
      setIsIdle(false);
    };
    const onVis = () => {
      if (document.hidden) {
        setTabSwitches((c) => c + 1);
      } else {
        bump();
      }
    };
    window.addEventListener("mousemove", bump);
    window.addEventListener("keydown", bump);
    window.addEventListener("scroll", bump);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("mousemove", bump);
      window.removeEventListener("keydown", bump);
      window.removeEventListener("scroll", bump);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [tracking]);

  // 1-second active/idle tracker
  React.useEffect(() => {
    if (!tracking || pages.length === 0) return;
    const id = window.setInterval(() => {
      const idle = document.hidden || Date.now() - lastActivityRef.current > IDLE_THRESHOLD_MS;
      setIsIdle(idle);
      if (idle) {
        setIdleSec((s) => s + 1);
      } else {
        setActiveSec((s) => s + 1);
        const key = String(pageNum);
        setTimePerPage((prev) => {
          const nextVal = (prev[key] ?? 0) + 1;
          if (nextVal >= 3) {
            setCoveredPages((cp) => (cp.includes(pageNum) ? cp : [...cp, pageNum]));
          }
          return { ...prev, [key]: nextVal };
        });
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [tracking, pages.length, pageNum]);

  const saveSession = async () => {
    if (!selectedMatId) return;
    const res = await apiFetch<{ id: number }>("/api/tracking/reading", {
      method: "POST",
      body: JSON.stringify({
        id: sessionId,
        subject_id: subjectId,
        material_id: selectedMatId,
        total_pages: pages.length,
        pages_covered: coveredPages,
        time_per_page: timePerPage,
        active_seconds: activeSec,
        idle_seconds: idleSec,
        tab_switches: tabSwitches,
      }),
    });
    setSessionId(res.id);
    onToast(`Reading session saved (${coveredPages.length}/${pages.length} pages covered).`, "success");
  };

  return (
    <div className="card stack">
      <div className="card-header">
        <div>
          <h3 className="card-title">
            <BookOpen size={17} /> Reading Tracker (Active Time/Page, Idle &amp; Tab Switches)
          </h3>
          <p className="small muted" style={{ margin: "3px 0 0" }}>
            Counts active time only when this tab is visible and you are active (idle threshold: 60s).
          </p>
        </div>
        <div className="row">
          <button
            className={`btn btn-sm ${tracking ? "btn-danger" : "btn-primary"}`}
            onClick={() => {
              lastActivityRef.current = Date.now();
              setTracking((t) => !t);
            }}
            disabled={pages.length === 0}
          >
            {tracking ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Start Tracking</>}
          </button>
          <button className="btn btn-sm btn-success" onClick={saveSession} disabled={!selectedMatId}>
            <Save size={13} /> Save Session
          </button>
        </div>
      </div>

      <div className="row">
        <select
          className="select"
          value={subjectId}
          onChange={(e) => {
            setSubjectId(Number(e.target.value));
            setSelectedMatId(null);
          }}
        >
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>{s.short_name} — {s.name}</option>
          ))}
        </select>
        <select
          className="select"
          style={{ flex: 1, minWidth: 200 }}
          value={selectedMatId ?? ""}
          onChange={(e) => setSelectedMatId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Select indexed material…</option>
          {subjMats.map((m) => (
            <option key={m.id} value={m.id}>{m.filename} ({m.page_count}p)</option>
          ))}
        </select>
      </div>

      <div className="grid-kpi">
        <div className="card" style={{ padding: 10 }}>
          <div className="small dim">Active Time</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: 17 }}>{activeSec}s</div>
        </div>
        <div className="card" style={{ padding: 10 }}>
          <div className="small dim">Current Page Time</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: 17 }}>{timePerPage[String(pageNum)] ?? 0}s</div>
        </div>
        <div className="card" style={{ padding: 10 }}>
          <div className="small dim">Pages Covered</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: 17 }}>
            {coveredPages.length}/{pages.length}
          </div>
        </div>
        <div className="card" style={{ padding: 10 }}>
          <div className="small dim">Idle / Tab Switches</div>
          <div className="mono" style={{ fontWeight: 700, fontSize: 17 }}>
            {idleSec}s · {tabSwitches}
            {isIdle && tracking && <span className="pill pill-warning" style={{ marginLeft: 6 }}>Idle</span>}
          </div>
        </div>
      </div>

      {pages.length > 0 ? (
        <div className="stack-sm">
          <div className="row between">
            <button className="btn btn-sm" disabled={pageIdx === 0} onClick={() => setPageIdx((i) => Math.max(0, i - 1))}>
              <ChevronLeft size={14} /> Prev Page
            </button>
            <span className="mono small">
              Page {pageNum} of {pages.length} {pages[pageIdx]?.ocr_used ? "(OCR)" : ""}
            </span>
            <button className="btn btn-sm" disabled={pageIdx >= pages.length - 1} onClick={() => setPageIdx((i) => Math.min(pages.length - 1, i + 1))}>
              Next Page <ChevronRight size={14} />
            </button>
          </div>
          <div
            style={{
              padding: 16,
              borderRadius: 10,
              background: "var(--bg-elev)",
              border: "1px solid var(--border)",
              whiteSpace: "pre-wrap",
              maxHeight: 340,
              overflowY: "auto",
              fontSize: 13.5,
              lineHeight: 1.6,
            }}
          >
            {pages[pageIdx]?.text || "(No extractable text on this page.)"}
          </div>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          Scan files in the <strong>Materials</strong> tab first, then select any PDF, PPTX, DOCX, or OCR image here to track reading page by page.
        </p>
      )}
    </div>
  );
};
