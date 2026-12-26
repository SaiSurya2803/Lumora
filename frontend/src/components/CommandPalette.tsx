import React from "react";
import {
  BarChart3,
  Bot,
  Calendar,
  FolderOpen,
  LayoutDashboard,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Timer as TimerIcon,
  Video,
} from "lucide-react";
import type { Subject } from "../types";

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  subjects: Subject[];
  isTimerRunning: boolean;
  darkMode: boolean;
  onNavigate: (tab: string, subjectId?: number) => void;
  onToggleTimer: () => void;
  onReplan: () => void;
  onScanAll: () => void;
  onToggleTheme: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  subjects,
  isTimerRunning,
  darkMode,
  onNavigate,
  onToggleTimer,
  onReplan,
  onScanAll,
  onToggleTheme,
}) => {
  const [query, setQuery] = React.useState("");
  const [selectedIdx, setSelectedIdx] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const items = React.useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      { id: "nav-dashboard", group: "Navigate", label: "Go to Overview", hint: "Dashboard", icon: <LayoutDashboard size={15} />, run: () => onNavigate("dashboard") },
      { id: "nav-planner", group: "Navigate", label: "Go to Timetable", hint: "Planner", icon: <Calendar size={15} />, run: () => onNavigate("planner") },
      { id: "nav-timer", group: "Navigate", label: "Go to Focus Timer", hint: "50/10", icon: <TimerIcon size={15} />, run: () => onNavigate("timer") },
      { id: "nav-materials", group: "Navigate", label: "Go to Library & Import", hint: "Materials", icon: <FolderOpen size={15} />, run: () => onNavigate("materials") },
      { id: "nav-tutor", group: "Navigate", label: "Go to AI Tutor", hint: "RAG", icon: <Bot size={15} />, run: () => onNavigate("tutor") },
      { id: "nav-media", group: "Navigate", label: "Go to Video & Focus", hint: "Tracker", icon: <Video size={15} />, run: () => onNavigate("media") },
      { id: "nav-analytics", group: "Navigate", label: "Go to Analytics", hint: "Insights", icon: <BarChart3 size={15} />, run: () => onNavigate("analytics") },
      { id: "nav-settings", group: "Navigate", label: "Go to Settings", hint: "System", icon: <Settings size={15} />, run: () => onNavigate("settings") },
      {
        id: "act-timer",
        group: "Actions",
        label: isTimerRunning ? "Pause active timer" : "Start focus timer",
        hint: "Timer",
        icon: isTimerRunning ? <Pause size={15} /> : <Play size={15} />,
        run: onToggleTimer,
      },
      { id: "act-replan", group: "Actions", label: "Run adaptive replan", hint: "Scheduler", icon: <RefreshCw size={15} />, run: onReplan },
      { id: "act-scan", group: "Actions", label: "Scan all study materials", hint: "OCR + RAG", icon: <FolderOpen size={15} />, run: onScanAll },
      {
        id: "act-theme",
        group: "Actions",
        label: darkMode ? "Switch to light paper theme" : "Switch to obsidian dark theme",
        hint: "Theme",
        icon: darkMode ? <Sun size={15} /> : <Moon size={15} />,
        run: onToggleTheme,
      },
    ];
    for (const s of subjects) {
      base.push({
        id: `subj-${s.id}`,
        group: "Subjects",
        label: `${s.short_name} — ${s.name}`,
        hint: s.exam_date,
        icon: <span style={{ width: 8, height: 8, borderRadius: 99, background: s.color, display: "inline-block" }} />,
        run: () => onNavigate("materials", s.id),
      });
    }
    return base;
  }, [subjects, isTimerRunning, darkMode, onNavigate, onToggleTimer, onReplan, onScanAll, onToggleTheme]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) => it.label.toLowerCase().includes(q) || it.group.toLowerCase().includes(q) || (it.hint ?? "").toLowerCase().includes(q)
    );
  }, [items, query]);

  React.useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div className="cmd-backdrop" onClick={onClose}>
      <div className="cmd-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          <Search size={16} color="var(--text-dim)" />
          <input
            ref={inputRef}
            className="cmd-input"
            placeholder="Jump to a view, subject, or run an action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && filtered[selectedIdx]) {
                filtered[selectedIdx].run();
                onClose();
              }
            }}
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="cmd-list">
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              className={`cmd-item ${idx === selectedIdx ? "selected" : ""}`}
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => {
                item.run();
                onClose();
              }}
            >
              <span className="row" style={{ gap: 10 }}>
                <span style={{ display: "inline-flex", opacity: 0.8 }}>{item.icon}</span>
                <span>{item.label}</span>
              </span>
              <span className="mono small dim">{item.hint ?? item.group}</span>
            </button>
          ))}
          {filtered.length === 0 && (
            <div style={{ padding: 20, textAlign: "center" }} className="small dim">
              No matching commands or subjects.
            </div>
          )}
        </div>

        <div className="cmd-foot">
          <span className="row" style={{ gap: 6 }}>
            <span className="kbd">↑</span>
            <span className="kbd">↓</span> navigate
            <span className="kbd">↵</span> run
          </span>
          <span>Lumora Command</span>
        </div>
      </div>
    </div>
  );
};
