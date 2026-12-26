import React from "react";
import {
  BarChart3,
  Bot,
  Calendar,
  FolderOpen,
  LayoutDashboard,
  Moon,
  Search,
  Settings,
  Sun,
  Timer as TimerIcon,
  Video,
  X,
} from "lucide-react";
import { apiFetch } from "./api";
import { AnalyticsView } from "./components/AnalyticsView";
import { CommandPalette } from "./components/CommandPalette";
import { Dashboard } from "./components/Dashboard";
import { MaterialsView } from "./components/MaterialsView";
import { PlannerView } from "./components/PlannerView";
import { ReadingTracker } from "./components/ReadingTracker";
import { SettingsView } from "./components/SettingsView";
import { StudyMediaView } from "./components/StudyMediaView";
import { TimerWidget } from "./components/TimerWidget";
import { TutorView } from "./components/TutorView";
import { WebcamFocus } from "./components/WebcamFocus";
import type {
  AppSettings,
  BlockStatus,
  DashboardData,
  MaterialItem,
  ReminderItem,
  ReplanLog,
  StudyBlock,
  Subject,
  TimerMode,
  TimerPhase,
  TimerState,
  Topic,
} from "./types";
import { sendBrowserNotification } from "./utils/notifications";
import { cacheTimerSnapshot, computeDisplayMs, readTimerSnapshot } from "./utils/timer";

type TabId = "dashboard" | "planner" | "timer" | "materials" | "tutor" | "media" | "analytics" | "settings";
type BgVibe = "morning" | "alpine" | "matcha" | "graph";

const BG_VIBES: Array<{ id: BgVibe; label: string; swatch: string }> = [
  { id: "morning", label: "Morning Desk (Apricot & Sage)", swatch: "linear-gradient(135deg, #fbd2b2, #c4e0ce)" },
  { id: "alpine", label: "Alpine Mist (Glacial Blue)", swatch: "linear-gradient(135deg, #badbf8, #d4d0f6)" },
  { id: "matcha", label: "Matcha Paper (Botanical Green)", swatch: "linear-gradient(135deg, #cae2c0, #f4e4bc)" },
  { id: "graph", label: "Graph Studio (Architectural Grid)", swatch: "linear-gradient(135deg, #f7f4eb, #fadea8)" },
];

interface Toast {
  id: number;
  message: string;
  kind: "info" | "success" | "error";
}

export default function App() {
  const [tab, setTab] = React.useState<TabId>("dashboard");
  // Sunlit Atelier is LIGHT by default
  const [darkMode, setDarkMode] = React.useState<boolean>(() => {
    const saved = localStorage.getItem("lumora_theme_v3");
    return saved === "dark";
  });
  const [bgVibe, setBgVibe] = React.useState<BgVibe>(() => {
    const saved = localStorage.getItem("lumora_bg_v3") as BgVibe | null;
    return saved && BG_VIBES.some((b) => b.id === saved) ? saved : "morning";
  });

  const [dashboard, setDashboard] = React.useState<DashboardData | null>(null);
  const [subjects, setSubjects] = React.useState<Subject[]>([]);
  const [topics, setTopics] = React.useState<Topic[]>([]);
  const [blocks, setBlocks] = React.useState<StudyBlock[]>([]);
  const [replanLogs, setReplanLogs] = React.useState<ReplanLog[]>([]);
  const [materials, setMaterials] = React.useState<MaterialItem[]>([]);
  const [missingSubjects, setMissingSubjects] = React.useState<string[]>([]);
  const [materialsDir, setMaterialsDir] = React.useState<string>("./materials");
  const [settings, setSettings] = React.useState<AppSettings | null>(null);
  const [reminders, setReminders] = React.useState<ReminderItem[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = React.useState<number>(1);

  const [timer, setTimer] = React.useState<TimerState | null>(() => readTimerSnapshot());
  const [clockOffsetMs, setClockOffsetMs] = React.useState<number>(0);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());
  const notifiedFinishRef = React.useRef<string>("");

  const [replanning, setReplanning] = React.useState(false);
  const [scanning, setScanning] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [toasts, setToasts] = React.useState<Toast[]>([]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === "Escape") {
        setCmdOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toast = React.useCallback((message: string, kind: "info" | "success" | "error" = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  React.useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    document.documentElement.classList.toggle("light", !darkMode);
    localStorage.setItem("lumora_theme_v3", darkMode ? "dark" : "light");
  }, [darkMode]);

  React.useEffect(() => {
    document.documentElement.setAttribute("data-bg", bgVibe);
    localStorage.setItem("lumora_bg_v3", bgVibe);
  }, [bgVibe]);

  const loadAll = React.useCallback(async () => {
    try {
      const [dash, plan, mats, tps, st, rems] = await Promise.all([
        apiFetch<DashboardData>("/api/dashboard"),
        apiFetch<{ blocks: StudyBlock[]; replan_logs: ReplanLog[] }>("/api/plan"),
        apiFetch<{
          materials_dir: string;
          subjects: Subject[];
          materials: MaterialItem[];
          missing_subjects: string[];
        }>("/api/materials"),
        apiFetch<Topic[]>("/api/topics"),
        apiFetch<AppSettings>("/api/settings"),
        apiFetch<ReminderItem[]>("/api/reminders"),
      ]);
      setDashboard(dash);
      setSubjects(mats.subjects);
      setTopics(tps);
      setBlocks(plan.blocks);
      setReplanLogs(plan.replan_logs);
      setMaterials(mats.materials);
      setMissingSubjects(mats.missing_subjects);
      setMaterialsDir(mats.materials_dir);
      setSettings(st);
      setReminders(rems);
      if (dash.timer) {
        setTimer(dash.timer);
        setClockOffsetMs(dash.timer.server_now_ms - Date.now());
        cacheTimerSnapshot(dash.timer);
      }
      if (mats.subjects.length > 0 && !mats.subjects.some((s) => s.id === selectedSubjectId)) {
        setSelectedSubjectId(mats.subjects[0].id);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load data from backend.", "error");
    } finally {
      setLoading(false);
    }
  }, [selectedSubjectId, toast]);

  React.useEffect(() => {
    loadAll();
  }, [loadAll]);

  React.useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const displayMs = computeDisplayMs(timer, nowMs, clockOffsetMs);

  React.useEffect(() => {
    if (!timer || !timer.is_running || timer.mode !== "pomodoro") return;
    if (displayMs === 0) {
      const key = `${timer.phase}_${timer.started_at_ms}`;
      if (notifiedFinishRef.current !== key) {
        notifiedFinishRef.current = key;
        const msg =
          timer.phase === "study"
            ? "50-minute study block finished! Time for a 10-minute break."
            : "Break is over! Ready for your next study block.";
        sendBrowserNotification("Lumora Timer", msg);
        toast(msg, "success");
      }
    }
  }, [displayMs, timer, toast]);

  React.useEffect(() => {
    const check = async () => {
      const now = Date.now();
      for (const r of reminders) {
        if (r.fired) continue;
        const target = new Date(r.remind_at).getTime();
        if (!Number.isNaN(target) && target <= now) {
          sendBrowserNotification("Lumora Reminder", r.title);
          toast(`Reminder: ${r.title}`, "info");
          try {
            await apiFetch(`/api/reminders/${r.id}/mark-fired`, { method: "POST" });
            setReminders((prev) => prev.map((x) => (x.id === r.id ? { ...x, fired: 1 } : x)));
          } catch {
            // ignore transient errors
          }
        }
      }
    };
    const id = window.setInterval(check, 15000);
    return () => window.clearInterval(id);
  }, [reminders, toast]);

  const handleTimerAction = async (payload: {
    action: "start" | "pause" | "reset" | "switch_mode" | "switch_phase" | "link" | "complete_and_log";
    mode?: TimerMode;
    phase?: TimerPhase;
    subject_id?: number | null;
    topic_id?: number | null;
    block_id?: number | null;
    notes?: string;
    mark_block_status?: "completed" | "partial";
  }) => {
    try {
      const next = await apiFetch<TimerState>("/api/timer", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setTimer(next);
      setClockOffsetMs(next.server_now_ms - Date.now());
      cacheTimerSnapshot(next);
      if (payload.action === "complete_and_log") {
        toast("Session logged and progress updated.", "success");
        await loadAll();
      } else if (payload.action === "start") {
        await loadAll();
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Timer error", "error");
    }
  };

  const handleStartBlockTimer = async (blk: StudyBlock) => {
    await handleTimerAction({ action: "link", subject_id: blk.subject_id, topic_id: blk.topic_id, block_id: blk.id });
    await handleTimerAction({ action: "start", subject_id: blk.subject_id, topic_id: blk.topic_id, block_id: blk.id });
    setTab("timer");
  };

  const handleUpdateBlockStatus = async (blk: StudyBlock, status: BlockStatus) => {
    try {
      await apiFetch(`/api/plan/blocks/${blk.id}`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      toast(
        status === "missed" || status === "partial"
          ? `Marked ${status}. Run Adaptive Replan to redistribute work.`
          : `Block marked ${status}.`,
        status === "missed" ? "info" : "success"
      );
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update block", "error");
    }
  };

  const handleReplan = async (fromDate?: string) => {
    setReplanning(true);
    try {
      const res = await apiFetch<{ summary: string; overload: { overloaded: boolean } }>(
        "/api/plan/replan",
        { method: "POST", body: JSON.stringify({ from_date: fromDate, trigger: "user_replan" }) }
      );
      toast(res.summary, res.overload?.overloaded ? "error" : "success");
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Replan failed", "error");
    } finally {
      setReplanning(false);
    }
  };

  const handleScan = async (subjectId?: number) => {
    setScanning(true);
    try {
      const q = subjectId ? `?subject_id=${subjectId}` : "";
      const res = await apiFetch<{ message?: string; missing_subjects?: string[] }>(
        `/api/materials/scan${q}`,
        { method: "POST" }
      );
      toast(
        res.message ??
          (res.missing_subjects && res.missing_subjects.length > 0
            ? `Scan finished. Missing files: ${res.missing_subjects.join(", ")}`
            : "All materials scanned and topics updated."),
        "success"
      );
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Scan failed", "error");
    } finally {
      setScanning(false);
    }
  };

  const NAV_ITEMS: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "dashboard", label: "Desk", icon: <LayoutDashboard size={14} strokeWidth={1.8} /> },
    { id: "planner", label: "Schedule", icon: <Calendar size={14} strokeWidth={1.8} /> },
    { id: "timer", label: "Focus", icon: <TimerIcon size={14} strokeWidth={1.8} /> },
    { id: "materials", label: "Library", icon: <FolderOpen size={14} strokeWidth={1.8} /> },
    { id: "tutor", label: "Tutor", icon: <Bot size={14} strokeWidth={1.8} /> },
    { id: "media", label: "Media", icon: <Video size={14} strokeWidth={1.8} /> },
    { id: "analytics", label: "Analytics", icon: <BarChart3 size={14} strokeWidth={1.8} /> },
    { id: "settings", label: "Settings", icon: <Settings size={14} strokeWidth={1.8} /> },
  ];

  return (
    <div className="atelier-shell">
      {/* Floating Top Pill Dock — replaces generic left sidebar */}
      <div className="dock-wrap">
        <header className="floating-dock">
          <button className="dock-brand" onClick={() => setTab("dashboard")} title="Lumora Home">
            <span className="brand-mark" style={{ width: 32, height: 32, borderRadius: 10 }}>
              <svg width="20" height="20" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                <circle cx="32" cy="21" r="10.5" fill="rgba(255,253,248,0.18)" />
                <path
                  d="M32 9.5C32.8 16.8 34.7 18.7 42 19.5C34.7 20.3 32.8 22.2 32 29.5C31.2 22.2 29.3 20.3 22 19.5C29.3 18.7 31.2 16.8 32 9.5Z"
                  fill="#fffdf8"
                />
                <path
                  d="M12 31.5C19 30.1 26.2 31.6 31.2 35.4V50.4C26.2 46.8 19 45.5 12 46.7Z"
                  fill="#fffdf8"
                />
                <path
                  d="M52 31.5C45 30.1 37.8 31.6 32.8 35.4V50.4C37.8 46.8 45 45.5 52 46.7Z"
                  fill="rgba(255,248,236,0.78)"
                />
              </svg>
            </span>
            <span className="brand-name">Lumora</span>
          </button>

          <nav className="dock-nav" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                className={`dock-tab ${tab === item.id ? "active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="dock-right">
            {!darkMode && (
              <div className="vibe-swatches" title="Switch background atmosphere">
                {BG_VIBES.map((v) => (
                  <button
                    key={v.id}
                    className={`vibe-dot ${bgVibe === v.id ? "active" : ""}`}
                    style={{ background: v.swatch }}
                    onClick={() => setBgVibe(v.id)}
                    title={v.label}
                    aria-label={v.label}
                  />
                ))}
              </div>
            )}

            <button className="cmd-trigger" onClick={() => setCmdOpen(true)} title="Search or jump (Ctrl+K)">
              <Search size={13} />
              <span className="kbd">⌘K</span>
            </button>

            <TimerWidget
              compact
              timer={timer}
              displayMs={displayMs}
              subjects={subjects}
              topics={topics}
              onAction={handleTimerAction}
              onOpenFull={() => setTab("timer")}
            />

            <button
              className="btn btn-icon btn-ghost"
              onClick={() => setDarkMode((d) => !d)}
              title={darkMode ? "Switch to sunlit light theme" : "Switch to espresso night theme"}
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </header>
      </div>

      {/* Main sunlit breathing canvas */}
      <main className="atelier-canvas">
        {loading ? (
          <div className="card">
            <p className="muted" style={{ margin: 0 }}>Preparing your study desk…</p>
          </div>
        ) : tab === "dashboard" && dashboard ? (
          <Dashboard
            data={dashboard}
            onStartBlockTimer={handleStartBlockTimer}
            onUpdateBlockStatus={handleUpdateBlockStatus}
            onReplan={() => handleReplan()}
            onNavigate={(nextTab, sid) => {
              if (sid) setSelectedSubjectId(sid);
              setTab(nextTab as TabId);
            }}
            replanning={replanning}
          />
        ) : tab === "planner" && dashboard ? (
          <PlannerView
            blocks={blocks}
            replanLogs={replanLogs}
            subjects={subjects}
            sleepWindow={dashboard.sleep_window}
            onStartBlockTimer={handleStartBlockTimer}
            onUpdateBlockStatus={handleUpdateBlockStatus}
            onReplan={handleReplan}
            onResetStarting={async () => {
              await apiFetch("/api/plan/reset-starting", { method: "POST" });
              toast("Starting timetable restored.", "success");
              await loadAll();
            }}
            onCreateBlock={async (payload) => {
              try {
                await apiFetch("/api/plan/blocks", {
                  method: "POST",
                  body: JSON.stringify(payload),
                });
                toast("Block added.", "success");
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Could not add block", "error");
              }
            }}
            replanning={replanning}
          />
        ) : tab === "timer" ? (
          <TimerWidget
            timer={timer}
            displayMs={displayMs}
            subjects={subjects}
            topics={topics}
            onAction={handleTimerAction}
          />
        ) : tab === "materials" ? (
          <MaterialsView
            subjects={subjects}
            selectedSubjectId={selectedSubjectId}
            onSelectSubject={setSelectedSubjectId}
            topics={topics}
            materials={materials}
            missingSubjects={missingSubjects}
            materialsDir={materialsDir}
            scanning={scanning}
            onScan={handleScan}
            onDataChanged={loadAll}
            onToast={toast}
            onCreateTopic={async (payload) => {
              try {
                await apiFetch("/api/topics", { method: "POST", body: JSON.stringify(payload) });
                toast("Topic added.", "success");
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Failed to add topic", "error");
              }
            }}
            onUpdateTopic={async (id, updates) => {
              try {
                await apiFetch(`/api/topics/${id}`, { method: "PUT", body: JSON.stringify(updates) });
                toast("Topic updated.", "success");
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Update blocked", "error");
                await loadAll();
              }
            }}
            onDeleteTopic={async (id) => {
              await apiFetch(`/api/topics/${id}`, { method: "DELETE" });
              toast("Topic deleted.", "info");
              await loadAll();
            }}
            onRecordQuizScore={async (payload) => {
              try {
                const res = await apiFetch<{ score_pct: number; promoted_to_mastered: boolean }>(
                  "/api/quizzes/record",
                  { method: "POST", body: JSON.stringify(payload) }
                );
                toast(
                  res.promoted_to_mastered
                    ? `Score ${res.score_pct}% saved — topic promoted to Mastered!`
                    : `Score ${res.score_pct}% saved (≥80% required for Mastered).`,
                  res.promoted_to_mastered ? "success" : "info"
                );
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Failed to record score", "error");
              }
            }}
          />
        ) : tab === "tutor" && settings ? (
          <TutorView
            subjects={subjects}
            topics={topics}
            settings={settings}
            onSwitchProvider={async (llm_provider) => {
              await apiFetch("/api/settings", { method: "PUT", body: JSON.stringify({ llm_provider }) });
              toast(`AI backend switched to ${llm_provider}.`, "success");
              await loadAll();
            }}
            onToast={toast}
            onDataChanged={loadAll}
          />
        ) : tab === "media" ? (
          <div className="stack" style={{ gap: 18 }}>
            <StudyMediaView subjects={subjects} onToast={toast} />
            <ReadingTracker subjects={subjects} materials={materials} onToast={toast} />
            <WebcamFocus subjects={subjects} onToast={toast} />
          </div>
        ) : tab === "analytics" ? (
          <AnalyticsView />
        ) : tab === "settings" && settings ? (
          <SettingsView
            settings={settings}
            subjects={subjects}
            reminders={reminders}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onSaveSettings={async (payload) => {
              try {
                await apiFetch("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
                toast(
                  payload.rebuild_schedule ? "Settings saved and planned blocks rebuilt." : "Settings saved.",
                  "success"
                );
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Failed to save settings", "error");
              }
            }}
            onUpdateExamDate={async (subjectId, examDate) => {
              await apiFetch(`/api/subjects/${subjectId}`, {
                method: "PUT",
                body: JSON.stringify({ exam_date: examDate }),
              });
              toast("Exam date updated.", "success");
              await loadAll();
            }}
            onCreateReminder={async (payload) => {
              await apiFetch("/api/reminders", { method: "POST", body: JSON.stringify(payload) });
              toast("Reminder scheduled.", "success");
              await loadAll();
            }}
            onDeleteReminder={async (id) => {
              await apiFetch(`/api/reminders/${id}`, { method: "DELETE" });
              await loadAll();
            }}
            onExportData={async () => {
              const data = await apiFetch<unknown>("/api/export");
              const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `lumora-backup-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(url);
              toast("Backup exported.", "success");
            }}
            onImportData={async (jsonObj) => {
              try {
                await apiFetch("/api/import", { method: "POST", body: JSON.stringify(jsonObj) });
                toast("Backup imported successfully.", "success");
                await loadAll();
              } catch (err) {
                toast(err instanceof Error ? err.message : "Import failed", "error");
              }
            }}
          />
        ) : null}
      </main>

      <footer className="atelier-footer">
        <span className="row" style={{ gap: 8 }}>
          <img src="/lumora-logo.svg" alt="" width="16" height="16" style={{ borderRadius: 4 }} />
          <span className="status-dot" />
          <span>{settings?.database?.label ?? "Local SQLite (offline)"}</span>
          <span>·</span>
          <span className="mono">
            Sleep protected {settings ? `${settings.sleep_start}–${settings.sleep_end}` : "23:30–07:00"}
          </span>
        </span>
        <span className="mono">Lumora Study Atelier · 50m / 10m rhythm</span>
      </footer>

      <nav className="mobile-dock">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            className={`dock-tab ${tab === item.id ? "active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        subjects={subjects}
        isTimerRunning={Boolean(timer?.is_running)}
        darkMode={darkMode}
        onNavigate={(nextTab, sid) => {
          if (sid) setSelectedSubjectId(sid);
          setTab(nextTab as TabId);
        }}
        onToggleTimer={() => handleTimerAction({ action: timer?.is_running ? "pause" : "start" })}
        onReplan={() => handleReplan()}
        onScanAll={() => handleScan(undefined)}
        onToggleTheme={() => setDarkMode((d) => !d)}
      />

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span>{t.message}</span>
            <button
              style={{ background: "transparent", border: 0, cursor: "pointer", padding: 2 }}
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
