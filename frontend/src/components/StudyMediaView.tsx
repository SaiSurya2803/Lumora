import React from "react";
import { Video, Play, Plus, Save, HelpCircle, BookOpen } from "lucide-react";
import { apiFetch } from "../api";
import type { Subject } from "../types";

interface VideoLogItem {
  id: number;
  subject_id: number | null;
  subject_short?: string | null;
  source_type: "local" | "youtube";
  source_ref: string;
  title: string;
  duration_sec: number;
  segments: Array<[number, number]>;
  unique_watched_sec: number;
  coverage_pct: number | null;
  playback_speed: number;
  pause_count: number;
  rewind_count: number;
  notes: Array<{ id: number; timestamp_sec: number; content: string }>;
}

interface YTPlayer {
  getCurrentTime(): number;
  getDuration(): number;
  getPlaybackRate(): number;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  destroy(): void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (el: HTMLElement | string, opts: Record<string, unknown>) => YTPlayer;
      PlayerState: { PLAYING: number; PAUSED: number; ENDED: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

function parseYouTubeId(raw: string): string | null {
  const s = raw.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.includes("youtu.be")) return u.pathname.replace("/", "").slice(0, 11);
    const v = u.searchParams.get("v");
    if (v) return v.slice(0, 11);
    const m = u.pathname.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[1];
  } catch {
    return null;
  }
  return null;
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function mergeClientSegments(segs: Array<[number, number]>): Array<[number, number]> {
  if (segs.length === 0) return [];
  const sorted = [...segs].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = sorted[i];
    if (a <= out[out.length - 1][1] + 0.75) {
      out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    } else {
      out.push([a, b]);
    }
  }
  return out;
}

export const StudyMediaView: React.FC<{
  subjects: Subject[];
  onToast: (msg: string, kind?: "info" | "success" | "error") => void;
}> = ({ subjects, onToast }) => {
  const [subjectId, setSubjectId] = React.useState<number>(subjects[0]?.id ?? 1);
  const [sourceType, setSourceType] = React.useState<"local" | "youtube">("local");
  const [localUrl, setLocalUrl] = React.useState<string>("");
  const [ytInput, setYtInput] = React.useState<string>("");
  const [activeYtId, setActiveYtId] = React.useState<string>("");
  const [title, setTitle] = React.useState<string>("Lecture Video");
  const [durationSec, setDurationSec] = React.useState<number>(0);

  const [segments, setSegments] = React.useState<Array<[number, number]>>([]);
  const [speed, setSpeed] = React.useState<number>(1.0);
  const [pauseCount, setPauseCount] = React.useState<number>(0);
  const [rewindCount, setRewindCount] = React.useState<number>(0);
  const [noteText, setNoteText] = React.useState<string>("");
  const [currentVideoLogId, setCurrentVideoLogId] = React.useState<number | null>(null);
  const [history, setHistory] = React.useState<VideoLogItem[]>([]);

  const [sectionTitle, setSectionTitle] = React.useState<string>("Section 1");
  const [recallQs, setRecallQs] = React.useState<string[]>([]);
  const [recallSource, setRecallSource] = React.useState<string>("");
  const [recallLoading, setRecallLoading] = React.useState(false);

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const ytContainerRef = React.useRef<HTMLDivElement>(null);
  const ytPlayerRef = React.useRef<YTPlayer | null>(null);
  const lastPosRef = React.useRef<number>(0);
  const segStartRef = React.useRef<number | null>(null);
  const lastTimeUpdateRef = React.useRef<number>(0);

  const loadHistory = React.useCallback(async () => {
    try {
      const items = await apiFetch<VideoLogItem[]>("/api/tracking/videos");
      setHistory(items);
    } catch {
      // ignore
    }
  }, []);

  React.useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const recordSegmentTick = React.useCallback((curPos: number) => {
    const prev = lastPosRef.current;
    // Detect rewind (>2s jump backwards)
    if (curPos < prev - 2.0) {
      setRewindCount((r) => r + 1);
      if (segStartRef.current !== null && prev > segStartRef.current) {
        const s = segStartRef.current;
        setSegments((old) => mergeClientSegments([...old, [s, prev]]));
      }
      segStartRef.current = curPos;
    } else if (curPos > prev + 3.5) {
      // Scrub forward — close prior segment instead of pretending skipped part was watched!
      if (segStartRef.current !== null && prev > segStartRef.current) {
        const s = segStartRef.current;
        setSegments((old) => mergeClientSegments([...old, [s, prev]]));
      }
      segStartRef.current = curPos;
    } else if (segStartRef.current !== null && curPos > segStartRef.current + 0.5) {
      const s = segStartRef.current;
      setSegments((old) => mergeClientSegments([...old, [s, curPos]]));
      segStartRef.current = curPos;
    } else if (segStartRef.current === null) {
      segStartRef.current = curPos;
    }
    lastPosRef.current = curPos;
  }, []);

  // Load YouTube IFrame API when an embed ID is activated
  React.useEffect(() => {
    if (sourceType !== "youtube" || !activeYtId || !ytContainerRef.current) return;

    const mountPlayer = () => {
      if (!window.YT || !ytContainerRef.current) return;
      if (ytPlayerRef.current) {
        try { ytPlayerRef.current.destroy(); } catch { /* ignore */ }
      }
      ytPlayerRef.current = new window.YT.Player(ytContainerRef.current, {
        videoId: activeYtId,
        width: "100%",
        height: "360",
        playerVars: { modestbranding: 1, rel: 0 },
        events: {
          onStateChange: (ev: { data: number }) => {
            const p = ytPlayerRef.current;
            if (!p) return;
            const t = p.getCurrentTime?.() ?? 0;
            setDurationSec(p.getDuration?.() ?? 0);
            setSpeed(p.getPlaybackRate?.() ?? 1.0);
            if (ev.data === window.YT?.PlayerState.PAUSED || ev.data === window.YT?.PlayerState.ENDED) {
              setPauseCount((c) => c + 1);
              recordSegmentTick(t);
              segStartRef.current = null;
            } else if (ev.data === window.YT?.PlayerState.PLAYING) {
              lastPosRef.current = t;
              segStartRef.current = t;
            }
          },
        },
      });
    };

    if (window.YT?.Player) {
      mountPlayer();
    } else {
      const existing = document.getElementById("yt-iframe-api");
      if (!existing) {
        const tag = document.createElement("script");
        tag.id = "yt-iframe-api";
        tag.src = "https://www.youtube.com/iframe_api";
        document.body.appendChild(tag);
      }
      window.onYouTubeIframeAPIReady = mountPlayer;
    }

    const poll = window.setInterval(() => {
      const p = ytPlayerRef.current;
      if (!p || typeof p.getCurrentTime !== "function") return;
      const t = p.getCurrentTime();
      if (segStartRef.current !== null) {
        recordSegmentTick(t);
      }
      const rate = p.getPlaybackRate?.();
      if (rate) setSpeed(rate);
      const dur = p.getDuration?.();
      if (dur && dur > 0) setDurationSec(dur);
    }, 1500);
    return () => window.clearInterval(poll);
  }, [activeYtId, sourceType, recordSegmentTick]);

  const uniqueWatched = segments.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0);
  const coveragePct = durationSec > 0 ? Math.min(100, Math.round((uniqueWatched / durationSec) * 100)) : 0;

  const currentSourceRef = sourceType === "local" ? title : activeYtId;

  const saveProgress = async (): Promise<number | null> => {
    if (!currentSourceRef) {
      onToast("Load a local video or YouTube URL first.", "error");
      return null;
    }
    try {
      const res = await apiFetch<VideoLogItem>("/api/tracking/videos", {
        method: "POST",
        body: JSON.stringify({
          subject_id: subjectId,
          source_type: sourceType,
          source_ref: currentSourceRef,
          title,
          duration_sec: durationSec,
          segments,
          playback_speed: speed,
          pause_count: pauseCount,
          rewind_count: rewindCount,
        }),
      });
      setCurrentVideoLogId(res.id);
      onToast(`Saved video progress (${res.unique_watched_sec.toFixed(0)}s unique watched).`, "success");
      await loadHistory();
      return res.id;
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not save video progress", "error");
      return null;
    }
  };

  const getCurrentSec = () => {
    if (sourceType === "local" && videoRef.current) return videoRef.current.currentTime;
    if (sourceType === "youtube" && ytPlayerRef.current?.getCurrentTime) return ytPlayerRef.current.getCurrentTime();
    return lastPosRef.current;
  };

  const seekTo = (sec: number) => {
    if (sourceType === "local" && videoRef.current) {
      videoRef.current.currentTime = sec;
    } else if (sourceType === "youtube" && ytPlayerRef.current?.seekTo) {
      ytPlayerRef.current.seekTo(sec, true);
    }
  };

  const activeSavedNotes = history.find((h) => h.id === currentVideoLogId)?.notes ?? [];

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            <Video size={18} /> Video Study Player (Watched Segments + Recall Checkpoints)
          </h3>
          <div className="row">
            <select className="select" value={subjectId} onChange={(e) => setSubjectId(Number(e.target.value))}>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>{s.short_name} — {s.name}</option>
              ))}
            </select>
            <button className={`btn btn-sm ${sourceType === "local" ? "btn-primary" : ""}`} onClick={() => setSourceType("local")}>
              Local File
            </button>
            <button className={`btn btn-sm ${sourceType === "youtube" ? "btn-primary" : ""}`} onClick={() => setSourceType("youtube")}>
              YouTube Embed
            </button>
          </div>
        </div>

        <div className="row" style={{ marginBottom: 14 }}>
          {sourceType === "local" ? (
            <input
              type="file"
              accept="video/*"
              className="input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (localUrl) URL.revokeObjectURL(localUrl);
                setLocalUrl(URL.createObjectURL(f));
                setTitle(f.name);
                setSegments([]);
                setPauseCount(0);
                setRewindCount(0);
                setCurrentVideoLogId(null);
              }}
            />
          ) : (
            <>
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="Paste YouTube URL or 11-char video ID…"
                value={ytInput}
                onChange={(e) => setYtInput(e.target.value)}
              />
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const id = parseYouTubeId(ytInput);
                  if (!id) {
                    onToast("Could not parse a valid YouTube video ID.", "error");
                    return;
                  }
                  setActiveYtId(id);
                  setTitle(`YouTube: ${id}`);
                  setSegments([]);
                  setPauseCount(0);
                  setRewindCount(0);
                  setCurrentVideoLogId(null);
                }}
              >
                <Play size={13} /> Load Video
              </button>
            </>
          )}
          <input
            className="input"
            style={{ minWidth: 180 }}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Video title"
          />
          <button className="btn btn-success btn-sm" onClick={saveProgress}>
            <Save size={13} /> Save Log
          </button>
        </div>

        {sourceType === "local" && localUrl && (
          <video
            ref={videoRef}
            src={localUrl}
            controls
            style={{ width: "100%", maxHeight: 400, borderRadius: 12, background: "#000" }}
            onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || 0)}
            onPlay={(e) => {
              const t = e.currentTarget.currentTime;
              lastPosRef.current = t;
              segStartRef.current = t;
            }}
            onPause={(e) => {
              setPauseCount((c) => c + 1);
              recordSegmentTick(e.currentTarget.currentTime);
              segStartRef.current = null;
            }}
            onRateChange={(e) => setSpeed(e.currentTarget.playbackRate)}
            onTimeUpdate={(e) => {
              const now = Date.now();
              if (now - lastTimeUpdateRef.current < 800) return;
              lastTimeUpdateRef.current = now;
              recordSegmentTick(e.currentTarget.currentTime);
            }}
          />
        )}

        {sourceType === "youtube" && activeYtId && (
          <div style={{ borderRadius: 12, overflow: "hidden", background: "#000", minHeight: 360 }}>
            <div ref={ytContainerRef} />
          </div>
        )}

        {((sourceType === "local" && !localUrl) || (sourceType === "youtube" && !activeYtId)) && (
          <div className="banner banner-info">
            <BookOpen size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              Choose a local lecture video file or load a YouTube lecture. ExamPilot merges exact watched intervals so skipping ahead does not inflate completion.
            </span>
          </div>
        )}

        <div className="grid-kpi" style={{ marginTop: 14 }}>
          <div className="card" style={{ padding: 12 }}>
            <div className="small dim">Unique Watched</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{formatSec(uniqueWatched)}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small dim">Coverage</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{durationSec > 0 ? `${coveragePct}%` : "—"}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small dim">Speed / Pauses / Rewinds</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 700 }}>
              {speed}x · {pauseCount}p · {rewindCount}r
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small dim">Watched Segments</div>
            <div className="mono" style={{ fontSize: 18, fontWeight: 700 }}>{segments.length}</div>
          </div>
        </div>

        {/* Visual segment timeline */}
        {durationSec > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="small dim" style={{ marginBottom: 4 }}>Watched Segment Map (scrubbing leaves gaps)</div>
            <div style={{ position: "relative", height: 10, borderRadius: 99, background: "rgba(148,163,184,0.16)", overflow: "hidden" }}>
              {segments.map(([a, b], i) => (
                <div
                  key={i}
                  style={{
                    position: "absolute",
                    left: `${Math.min(100, (a / durationSec) * 100)}%`,
                    width: `${Math.max(1, ((b - a) / durationSec) * 100)}%`,
                    top: 0,
                    bottom: 0,
                    background: "var(--success)",
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="grid-equal-2">
        <div className="card stack">
          <h3 className="card-title">Timestamped Notes</h3>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="Write a note at the current video timestamp…"
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              onClick={async () => {
                if (!noteText.trim()) return;
                const vidId = currentVideoLogId ?? (await saveProgress());
                if (!vidId) return;
                await apiFetch("/api/tracking/videos/notes", {
                  method: "POST",
                  body: JSON.stringify({
                    video_log_id: vidId,
                    timestamp_sec: getCurrentSec(),
                    content: noteText.trim(),
                  }),
                });
                setNoteText("");
                await loadHistory();
              }}
            >
              <Plus size={13} /> Pin Note
            </button>
          </div>
          <div className="stack-sm">
            {activeSavedNotes.map((n) => (
              <div key={n.id} className="row between small" style={{ padding: "6px 10px", background: "var(--bg-elev)", borderRadius: 8, border: "1px solid var(--border)" }}>
                <button className="btn btn-sm mono" onClick={() => seekTo(n.timestamp_sec)}>
                  {formatSec(n.timestamp_sec)}
                </button>
                <span style={{ flex: 1 }}>{n.content}</span>
              </div>
            ))}
            {activeSavedNotes.length === 0 && (
              <p className="small muted" style={{ margin: 0 }}>No pinned notes on this video yet.</p>
            )}
          </div>
        </div>

        <div className="card stack">
          <h3 className="card-title">
            <HelpCircle size={16} /> End-of-Section: 3 Recall Questions
          </h3>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              value={sectionTitle}
              onChange={(e) => setSectionTitle(e.target.value)}
              placeholder="Section title (e.g., Banker's Algorithm)…"
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={recallLoading}
              onClick={async () => {
                setRecallLoading(true);
                try {
                  const res = await apiFetch<{ questions: string[]; source: string }>(
                    "/api/tracking/videos/recall-questions",
                    {
                      method: "POST",
                      body: JSON.stringify({
                        subject_id: subjectId,
                        section_title: sectionTitle,
                        notes_text: activeSavedNotes.map((n) => n.content).join(" "),
                      }),
                    }
                  );
                  setRecallQs(res.questions);
                  setRecallSource(res.source);
                } finally {
                  setRecallLoading(false);
                }
              }}
            >
              {recallLoading ? "Loading…" : "Ask 3 Recall Qs"}
            </button>
          </div>
          {recallQs.length > 0 && (
            <div className="stack-sm">
              <span className="pill pill-info small" style={{ alignSelf: "flex-start" }}>Source: {recallSource}</span>
              {recallQs.map((q, i) => (
                <div key={i} className="small" style={{ padding: 8, borderRadius: 8, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
                  <strong>Q{i + 1}.</strong> {q}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {history.length > 0 && (
        <div className="card">
          <h3 className="card-title" style={{ marginBottom: 10 }}>Saved Video Logs</h3>
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Subject</th>
                <th>Type</th>
                <th>Unique Watched</th>
                <th>Coverage</th>
                <th>Speed / P / R</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{h.title}</td>
                  <td>{h.subject_short ?? "—"}</td>
                  <td><span className="pill pill-muted">{h.source_type}</span></td>
                  <td className="mono">{formatSec(h.unique_watched_sec)}</td>
                  <td className="mono">{h.coverage_pct !== null ? `${h.coverage_pct}%` : "—"}</td>
                  <td className="mono small">{h.playback_speed}x / {h.pause_count} / {h.rewind_count}</td>
                  <td className="mono">{h.notes.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
