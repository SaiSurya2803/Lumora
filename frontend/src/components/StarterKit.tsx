import React from "react";
import { CheckCircle2, ClipboardList, FolderOpen, Link2, Pin, Play, Settings } from "lucide-react";

const STICKY_STORAGE_KEY = "lumora_sticky_note_v1";
const STICKY_COLOR_KEY = "lumora_sticky_color_v1";

type StickyColor = "yellow" | "mint" | "sky";

const DEFAULT_STICKY_TEXT =
  "Before uploading Drive:\n• Pick your daily study hours & sleep time\n• Run one 50m sprint to settle in\n• Jot formulas or doubts right here!\n\nTip: 80%+ quiz score unlocks Mastered.";

export const StickyPad: React.FC = () => {
  const [text, setText] = React.useState<string>(() => {
    try {
      const saved = localStorage.getItem(STICKY_STORAGE_KEY);
      return saved !== null ? saved : DEFAULT_STICKY_TEXT;
    } catch {
      return DEFAULT_STICKY_TEXT;
    }
  });
  const [color, setColor] = React.useState<StickyColor>(() => {
    try {
      const saved = localStorage.getItem(STICKY_COLOR_KEY) as StickyColor | null;
      return saved === "mint" || saved === "sky" ? saved : "yellow";
    } catch {
      return "yellow";
    }
  });

  const handleText = (val: string) => {
    setText(val);
    try {
      localStorage.setItem(STICKY_STORAGE_KEY, val);
    } catch {
      // ignore storage quota errors
    }
  };

  const handleColor = (c: StickyColor) => {
    setColor(c);
    try {
      localStorage.setItem(STICKY_COLOR_KEY, c);
    } catch {
      // ignore storage quota errors
    }
  };

  return (
    <div className={`sticky-note sticky-${color}`}>
      <span className="sticky-pin" aria-hidden="true">
        <Pin size={13} />
      </span>
      <div className="row between" style={{ marginBottom: 6 }}>
        <span className="sticky-title">Classroom Scratchpad</span>
        <div className="row" style={{ gap: 5 }}>
          {(["yellow", "mint", "sky"] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={`sticky-dot sticky-dot-${c} ${color === c ? "active" : ""}`}
              onClick={() => handleColor(c)}
              aria-label={`Sticky color ${c}`}
              title={`Switch sticky note to ${c}`}
            />
          ))}
        </div>
      </div>
      <textarea
        className="sticky-textarea"
        value={text}
        onChange={(e) => handleText(e.target.value)}
        placeholder="Jot down quick formulas, doubts, or today's focus…"
        rows={6}
      />
      <div className="sticky-foot">Saved on this device · always handy</div>
    </div>
  );
};

interface StarterWelcomeProps {
  missingCount: number;
  hasTopics: boolean;
  loadingStarter: boolean;
  onLoadStarter: () => Promise<void>;
  onNavigate: (tab: string) => void;
}

export const StarterWelcome: React.FC<StarterWelcomeProps> = ({
  missingCount,
  hasTopics,
  loadingStarter,
  onLoadStarter,
  onNavigate,
}) => {
  return (
    <section className="starter-board">
      <div className="row between" style={{ gap: 12, marginBottom: 14 }}>
        <div>
          <span className="starter-badge">Classroom Starter · Before You Upload Drive</span>
          <h2 className="starter-heading">Your study board is ready — start in 3 quiet steps</h2>
        </div>
        <button className="btn btn-primary" onClick={() => onNavigate("materials")}>
          <Link2 size={14} /> Add Drive / PDFs
        </button>
      </div>

      <div className="chalk-steps">
        <button className="chalk-step" onClick={() => onNavigate("settings")}>
          <span className="step-num">1</span>
          <div style={{ textAlign: "left" }}>
            <div className="step-title">
              <Settings size={13} /> Confirm dates &amp; sleep
            </div>
            <div className="step-desc">
              Edit your 7 exam dates and sleep hours so nothing schedules late.
            </div>
          </div>
        </button>

        <button className="chalk-step" onClick={() => (hasTopics ? onNavigate("timer") : onLoadStarter())} disabled={loadingStarter}>
          <span className="step-num">{hasTopics ? <CheckCircle2 size={15} /> : "2"}</span>
          <div style={{ textAlign: "left" }}>
            <div className="step-title">
              {hasTopics ? <Play size={13} /> : <ClipboardList size={13} />}
              {hasTopics
                ? "Run a 50/10 sprint"
                : loadingStarter
                ? "Loading checklist…"
                : "Try a starter checklist"}
            </div>
            <div className="step-desc">
              {hasTopics
                ? "Checklist ready — start focusing right away."
                : "Adds 3 generic prep milestones (not fake syllabus) so you can test tracking right now."}
            </div>
          </div>
        </button>

        <button className="chalk-step" onClick={() => onNavigate("materials")}>
          <span className="step-num">3</span>
          <div style={{ textAlign: "left" }}>
            <div className="step-title">
              <FolderOpen size={13} /> Upload Drive or PDFs
            </div>
            <div className="step-desc">
              {missingCount} subject(s) waiting for real notes, slides, or PYQs.
            </div>
          </div>
        </button>
      </div>
    </section>
  );
};

const STARTER_GUIDES = [
  {
    tag: "2 Marks",
    title: "Crisp Definition Frame",
    body: "1-line exact definition + 1 key property or formula + 1 tiny example. Aim for 3–4 clean lines.",
  },
  {
    tag: "5 Marks",
    title: "Structured Mid-Answer",
    body: "Definition (1 line) → 4–5 numbered bullet points → quick diagram, table, or snippet if relevant.",
  },
  {
    tag: "10 Marks",
    title: "Full Essay Blueprint",
    body: "Overview → Core architecture / algorithm → Worked step-by-step trace → Pros, limits & summary.",
  },
  {
    tag: "50 / 10 Loop",
    title: "Active Recall Rhythm",
    body: "Read 35 min → Close notes & write 3 key points from memory (10 min) → Check gaps (5 min) → Rest 10 min.",
  },
];

export const StarterStudyGuide: React.FC<{
  onOpenMaterials?: () => void;
  onLoadStarter?: () => Promise<void>;
  loadingStarter?: boolean;
  compact?: boolean;
}> = ({ onOpenMaterials, onLoadStarter, loadingStarter, compact = false }) => {
  return (
    <div className="card starter-guide-card">
      <div className="card-header" style={{ marginBottom: 12 }}>
        <div>
          <span className="starter-badge">Default Classroom Guide · Replaced by your Drive</span>
          <h3 className="card-title" style={{ marginTop: 4 }}>
            Exam Writing &amp; Study Templates
          </h3>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {onLoadStarter && (
            <button className="btn btn-sm btn-accent" onClick={onLoadStarter} disabled={loadingStarter}>
              <ClipboardList size={13} /> {loadingStarter ? "Adding…" : "Add Starter Checklist"}
            </button>
          )}
          {onOpenMaterials && (
            <button className="btn btn-sm btn-primary" onClick={onOpenMaterials}>
              <Link2 size={13} /> Upload Drive / PDFs
            </button>
          )}
        </div>
      </div>
      <div className={compact ? "starter-grid compact" : "starter-grid"}>
        {STARTER_GUIDES.map((g) => (
          <div key={g.tag} className="guide-tile">
            <span className="guide-tag">{g.tag}</span>
            <div className="guide-title">{g.title}</div>
            <p className="guide-body">{g.body}</p>
          </div>
        ))}
      </div>
    </div>
  );
};
