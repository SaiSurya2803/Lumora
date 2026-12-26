import React from "react";
import { Bell, Download, Save, Upload, Moon, Sun, Trash2 } from "lucide-react";
import type { AppSettings, ReminderItem, Subject } from "../types";
import { requestNotificationPermission, sendBrowserNotification } from "../utils/notifications";

interface SettingsViewProps {
  settings: AppSettings;
  subjects: Subject[];
  reminders: ReminderItem[];
  onSaveSettings: (payload: Partial<AppSettings> & { rebuild_schedule?: boolean }) => Promise<void>;
  onUpdateExamDate: (subjectId: number, examDate: string) => Promise<void>;
  onCreateReminder: (payload: { title: string; remind_at: string; subject_id: number | null }) => Promise<void>;
  onDeleteReminder: (id: number) => Promise<void>;
  onExportData: () => Promise<void>;
  onImportData: (jsonObj: unknown) => Promise<void>;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  subjects,
  reminders,
  onSaveSettings,
  onUpdateExamDate,
  onCreateReminder,
  onDeleteReminder,
  onExportData,
  onImportData,
  darkMode,
  onToggleDarkMode,
}) => {
  const [hours, setHours] = React.useState(String(settings.daily_study_hours));
  const [studyMin, setStudyMin] = React.useState(String(settings.block_study_min));
  const [breakMin, setBreakMin] = React.useState(String(settings.block_break_min));
  const [dayStart, setDayStart] = React.useState(settings.day_start);
  const [sleepStart, setSleepStart] = React.useState(settings.sleep_start);
  const [sleepEnd, setSleepEnd] = React.useState(settings.sleep_end);
  const [remTitle, setRemTitle] = React.useState("");
  const [remWhen, setRemWhen] = React.useState("");
  const [remSubj, setRemSubj] = React.useState("");
  const [notifStatus, setNotifStatus] = React.useState<string>(
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported"
  );
  const [importError, setImportError] = React.useState("");
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setHours(String(settings.daily_study_hours));
    setStudyMin(String(settings.block_study_min));
    setBreakMin(String(settings.block_break_min));
    setDayStart(settings.day_start);
    setSleepStart(settings.sleep_start);
    setSleepEnd(settings.sleep_end);
  }, [settings]);

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="grid-equal-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Schedule &amp; Sleep Protection</h3>
            <button className="btn btn-sm" onClick={onToggleDarkMode}>
              {darkMode ? <Sun size={14} /> : <Moon size={14} />}
              {darkMode ? "Whiteboard (Light)" : "Chalkboard (Dark)"}
            </button>
          </div>
          <div className="stack">
            <div className="grid-equal-2">
              <div className="field">
                <label>Daily Study Hours</label>
                <input className="input mono" type="number" min="1" max="16" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)} />
              </div>
              <div className="field">
                <label>Preferred Day Start</label>
                <input className="input mono" type="time" value={dayStart} onChange={(e) => setDayStart(e.target.value)} />
              </div>
              <div className="field">
                <label>Study Block (min)</label>
                <input className="input mono" type="number" min="15" max="120" value={studyMin} onChange={(e) => setStudyMin(e.target.value)} />
              </div>
              <div className="field">
                <label>Break Length (min)</label>
                <input className="input mono" type="number" min="5" max="45" value={breakMin} onChange={(e) => setBreakMin(e.target.value)} />
              </div>
              <div className="field">
                <label>Sleep Start (never scheduled)</label>
                <input className="input mono" type="time" value={sleepStart} onChange={(e) => setSleepStart(e.target.value)} />
              </div>
              <div className="field">
                <label>Wake Time (sleep end)</label>
                <input className="input mono" type="time" value={sleepEnd} onChange={(e) => setSleepEnd(e.target.value)} />
              </div>
            </div>
            <div className="row">
              <button
                className="btn btn-primary"
                onClick={() =>
                  onSaveSettings({
                    daily_study_hours: Number(hours),
                    block_study_min: Number(studyMin),
                    block_break_min: Number(breakMin),
                    day_start: dayStart,
                    sleep_start: sleepStart,
                    sleep_end: sleepEnd,
                  })
                }
              >
                <Save size={14} /> Save Preferences
              </button>
              <button
                className="btn"
                onClick={() =>
                  onSaveSettings({
                    daily_study_hours: Number(hours),
                    block_study_min: Number(studyMin),
                    block_break_min: Number(breakMin),
                    day_start: dayStart,
                    sleep_start: sleepStart,
                    sleep_end: sleepEnd,
                    rebuild_schedule: true,
                  })
                }
              >
                Save &amp; Rebuild Planned Blocks
              </button>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <Bell size={16} /> Browser Notification Reminders
            </h3>
            <span className="pill pill-muted">Permission: {notifStatus}</span>
          </div>
          <div className="stack">
            <div className="row">
              <button
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  const res = await requestNotificationPermission();
                  setNotifStatus(res);
                  if (res === "granted") {
                    sendBrowserNotification("Lumora Reminders Active", "You will receive study block and break alerts.");
                  }
                }}
              >
                Enable Browser Notifications
              </button>
              <button
                className="btn btn-sm"
                onClick={() => sendBrowserNotification("Lumora Test", "50-minute block reminder test!")}
              >
                Send Test Notification
              </button>
            </div>
            <div className="row">
              <input
                className="input"
                style={{ flex: 1, minWidth: 150 }}
                placeholder="Reminder title…"
                value={remTitle}
                onChange={(e) => setRemTitle(e.target.value)}
              />
              <input
                className="input mono"
                type="datetime-local"
                value={remWhen}
                onChange={(e) => setRemWhen(e.target.value)}
              />
              <select className="select" value={remSubj} onChange={(e) => setRemSubj(e.target.value)}>
                <option value="">Any</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>{s.short_name}</option>
                ))}
              </select>
              <button
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  if (!remTitle.trim() || !remWhen) return;
                  await onCreateReminder({
                    title: remTitle.trim(),
                    remind_at: remWhen,
                    subject_id: remSubj ? Number(remSubj) : null,
                  });
                  setRemTitle("");
                }}
              >
                Add
              </button>
            </div>
            <div className="stack-sm">
              {reminders.map((r) => (
                <div key={r.id} className="row between small" style={{ padding: "6px 10px", borderRadius: 8, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
                  <span>
                    <strong>{r.title}</strong> · <span className="mono dim">{r.remind_at}</span>{" "}
                    {r.fired ? <span className="pill pill-success">Fired</span> : null}
                  </span>
                  <button className="btn btn-sm btn-danger" onClick={() => onDeleteReminder(r.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Exam Dates (Editable)</h3>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Subject</th>
                <th>Short</th>
                <th>Folder in ./materials/</th>
                <th>Exam Date</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => (
                <tr key={s.id}>
                  <td style={{ fontWeight: 500 }}>{s.name}</td>
                  <td><span className="pill" style={{ background: `${s.color}22`, color: s.color }}>{s.short_name}</span></td>
                  <td className="mono small dim">{s.folder_name}</td>
                  <td>
                    <input
                      className="input mono"
                      type="date"
                      defaultValue={s.exam_date}
                      onBlur={(e) => {
                        if (e.target.value && e.target.value !== s.exam_date) {
                          onUpdateExamDate(s.id, e.target.value);
                        }
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">AI Tutor Backend (Gemini / Kimi K3.1 Pro / Offline Ollama)</h3>
          <div className="row" style={{ gap: 6 }}>
            <span className={`pill ${settings.gemini_key_configured ? "pill-success" : "pill-muted"}`}>
              GEMINI_API_KEY: {settings.gemini_key_configured ? "set in .env" : "not set"}
            </span>
            <span className={`pill ${settings.kimi_key_configured ? "pill-success" : "pill-muted"}`}>
              KIMI_API_KEY: {settings.kimi_key_configured ? "set in .env" : "not set"}
            </span>
          </div>
        </div>
        <div className="grid-equal-2">
          <div className="field">
            <label>Active Backend Mode</label>
            <select
              className="select"
              value={settings.llm_provider}
              onChange={(e) => onSaveSettings({ llm_provider: e.target.value as "auto" | "gemini" | "kimi" | "ollama" })}
            >
              <option value="auto">Auto (Gemini → Kimi → automatic Ollama fallback)</option>
              <option value="gemini">Gemini API (backend .env only)</option>
              <option value="kimi">Kimi K3.1 Pro API (online, backend .env only)</option>
              <option value="ollama">Ollama (strictly offline local)</option>
            </select>
          </div>
          <div className="field">
            <label>Local Ollama Chat Model (verified laptop tags)</label>
            <select
              className="select mono"
              value={settings.ollama_model}
              onChange={(e) => onSaveSettings({ ollama_model: e.target.value })}
            >
              <option value="qwen3.5:9b">qwen3.5:9b — best reasoning for 12–16 GB RAM (~6.6–7.6 GB Q4)</option>
              <option value="qwen3.5:4b">qwen3.5:4b — best universal 8 GB laptop pick (~3.3–4.0 GB Q4)</option>
              <option value="gemma4:e4b">gemma4:e4b — lighter multimodal + audio (~5.0–5.4 GB Q4)</option>
              <option value="gemma4:12b">gemma4:12b — stronger GPUs / 20+ GB RAM</option>
            </select>
          </div>
          <div className="field">
            <label>Local Embedding Model</label>
            <input className="input mono" readOnly value={settings.ollama_embed_model} />
          </div>
          <div className="field">
            <label>Online Models (from backend .env)</label>
            <input className="input mono" readOnly value={`${settings.gemini_model} · ${settings.kimi_model ?? "kimi-k3.1-pro"}`} />
          </div>
        </div>
        <p className="small dim" style={{ marginTop: 10, marginBottom: 0 }}>
          Note: <strong>Kimi K3.1 Pro</strong> (~2.8T MoE, ~1.56 TB weights) requires data-center VRAM and cannot run offline on a laptop — use it online via <code className="mono">KIMI_API_KEY</code> in <code className="mono">.env</code>, and use <code className="mono">qwen3.5:9b</code> / <code className="mono">qwen3.5:4b</code> / <code className="mono">gemma4:e4b</code> for free offline study. All API keys stay strictly on the backend.
        </p>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Database / Storage Backend</h3>
          <span className={`pill ${settings.database?.backend === "neon_postgres" ? "pill-success" : "pill-info"}`}>
            {settings.database?.label ?? "Local SQLite (offline)"}
          </span>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Active target: <code className="mono">{settings.database?.host ?? "local"}</code>. Deployed via Vercel Services, Lumora automatically connects its FastAPI backend to <strong>Neon Postgres</strong> on the same domain (no <code className="mono">VITE_API_URL</code> needed). When running offline locally via <code className="mono">start.bat</code> / <code className="mono">start.ps1</code>, it uses local SQLite.
        </p>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Data Backup (Export / Import)</h3>
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={onExportData}>
            <Download size={14} /> Export All Data (JSON)
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Import JSON Backup
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            style={{ display: "none" }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setImportError("");
              try {
                const txt = await f.text();
                await onImportData(JSON.parse(txt));
              } catch (err) {
                setImportError(err instanceof Error ? `Invalid backup file: ${err.message}` : "Invalid JSON backup file.");
              } finally {
                e.target.value = "";
              }
            }}
          />
          <span className="small muted">
            Exports subjects, topics, timetable, replan logs, study sessions, quiz scores, reminders &amp; settings.
          </span>
        </div>
        {importError && (
          <div className="banner banner-danger small" style={{ marginTop: 10 }}>
            {importError}
          </div>
        )}
      </div>
    </div>
  );
};
