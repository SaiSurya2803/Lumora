/* ───────────────────────────────────────────────────────────────────────────
   Lumora Standalone Browser Engine (used automatically on Vercel / static hosting
   when no FastAPI backend URL is configured via VITE_API_URL).
   Persists all user data in localStorage — zero 404s, zero fake AI answers,
   exact same starting timetable, sleep protection, adaptive replanner, timer,
   mastery gating (>=80%), SM-2 flashcards, media/reading/focus & analytics.
   ─────────────────────────────────────────────────────────────────────────── */

import type {
  AppSettings,
  BlockStatus,
  BlockType,
  MaterialItem,
  ReminderItem,
  ReplanLog,
  StudyBlock,
  Subject,
  TaskStatus,
  TimerState,
  Topic,
} from "./types";

const STORAGE_KEY = "lumora_standalone_store_v1";

interface LocalSession {
  id: number;
  subject_id: number | null;
  topic_id: number | null;
  block_id: number | null;
  mode: string;
  started_at: string;
  ended_at: string;
  duration_minutes: number;
  active_minutes: number;
  hour_of_day: number;
  notes: string;
}

interface LocalQuiz {
  id: number;
  subject_id: number;
  topic_id: number | null;
  quiz_type: string;
  score_pct: number;
  correct_count: number;
  total_count: number;
  created_at: string;
}

interface LocalFlashcard {
  id: number;
  subject_id: number;
  topic_id: number | null;
  front: string;
  back: string;
  source_file: string | null;
  source_page: number | null;
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  due_date: string;
}

interface LocalVideoLog {
  id: number;
  subject_id: number | null;
  source_type: "local" | "youtube";
  source_ref: string;
  title: string;
  duration_sec: number;
  segments: Array<[number, number]>;
  unique_watched_sec: number;
  playback_speed: number;
  pause_count: number;
  rewind_count: number;
  updated_at: string;
  notes: Array<{ id: number; video_log_id: number; timestamp_sec: number; content: string }>;
}

interface LocalReadingSession {
  id: number;
  subject_id: number | null;
  material_id: number | null;
  total_pages: number;
  pages_covered: number[];
  time_per_page: Record<string, number>;
  active_seconds: number;
  idle_seconds: number;
  tab_switches: number;
  updated_at: string;
}

interface LocalFocusEstimate {
  id: number;
  subject_id: number | null;
  samples_total: number;
  face_present_samples: number;
  looking_away_samples: number;
  eyes_closed_samples: number;
  estimate_pct: number;
  duration_sec: number;
  created_at: string;
}

interface LocalPage {
  material_id: number;
  page_num: number;
  text: string;
  ocr_used: number;
}

interface LocalStore {
  nextId: number;
  settings: Omit<AppSettings, "gemini_key_configured" | "gemini_model" | "kimi_key_configured" | "kimi_model" | "ollama_base_url" | "database">;
  subjects: Subject[];
  topics: Topic[];
  materials: MaterialItem[];
  material_pages: LocalPage[];
  study_blocks: StudyBlock[];
  replan_logs: ReplanLog[];
  timer: TimerState;
  study_sessions: LocalSession[];
  quiz_attempts: LocalQuiz[];
  reminders: ReminderItem[];
  flashcards: LocalFlashcard[];
  video_logs: LocalVideoLog[];
  reading_sessions: LocalReadingSession[];
  focus_estimates: LocalFocusEstimate[];
}

const SEED_SUBJECTS: Subject[] = [
  { id: 1, slug: "se", name: "Software Engineering", short_name: "SE", exam_date: "2027-01-08", folder_name: "Software Engineering", color: "#38bdf8", is_elective: 0 },
  { id: 2, slug: "ppl", name: "Principles of Programming Languages", short_name: "PPL", exam_date: "2027-01-12", folder_name: "Principles of Programming Languages", color: "#a78bfa", is_elective: 0 },
  { id: 3, slug: "ai", name: "Essentials of Artificial Intelligence", short_name: "AI", exam_date: "2027-01-19", folder_name: "Artificial Intelligence", color: "#34d399", is_elective: 0 },
  { id: 4, slug: "cd", name: "Compiler Design", short_name: "CD", exam_date: "2027-01-21", folder_name: "Compiler Design", color: "#fb923c", is_elective: 0 },
  { id: 5, slug: "daa", name: "Design & Analysis of Algorithms", short_name: "DAA", exam_date: "2027-01-23", folder_name: "Design and Analysis of Algorithms", color: "#f472b6", is_elective: 0 },
  { id: 6, slug: "pe1", name: "Professional Elective I", short_name: "PE-I (DS)", exam_date: "2027-01-25", folder_name: "Data Science", color: "#facc15", is_elective: 1 },
  { id: 7, slug: "cn", name: "Computer Networks", short_name: "CN", exam_date: "2027-01-27", folder_name: "Computer Networks", color: "#2dd4bf", is_elective: 0 },
];

const STARTING_RULES: Array<[string, string, string, BlockType, string]> = [
  ["2026-12-27", "2026-12-29", "cd", "study", "Core study — Compiler Design"],
  ["2026-12-30", "2027-01-01", "daa", "study", "Core study — Design & Analysis of Algorithms"],
  ["2027-01-02", "2027-01-03", "cn", "study", "Core study — Computer Networks"],
  ["2027-01-04", "2027-01-04", "pe1", "study", "Core study — Professional Elective I"],
  ["2027-01-05", "2027-01-07", "se", "study", "Core study — Software Engineering"],
  ["2027-01-09", "2027-01-11", "ppl", "study", "Core study — Principles of Programming Languages"],
  ["2027-01-13", "2027-01-15", "ai", "study", "Core study — Essentials of Artificial Intelligence"],
  ["2027-01-16", "2027-01-16", "cd", "revision", "Revision — Compiler Design"],
  ["2027-01-17", "2027-01-17", "daa", "revision", "Revision — Design & Analysis of Algorithms"],
  ["2027-01-18", "2027-01-18", "ai", "revision", "Revision — Essentials of Artificial Intelligence"],
  ["2027-01-20", "2027-01-20", "cd", "final_revision", "Final revision for next day's exam (CD)"],
  ["2027-01-22", "2027-01-22", "daa", "final_revision", "Final revision for next day's exam (DAA)"],
  ["2027-01-24", "2027-01-24", "pe1", "final_revision", "Final revision for next day's exam (PE-I)"],
  ["2027-01-26", "2027-01-26", "cn", "final_revision", "Final revision for next day's exam (CN)"],
];

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nowIso(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(aIso: string, bIso: string): number {
  const a = new Date(`${aIso}T12:00:00Z`).getTime();
  const b = new Date(`${bIso}T12:00:00Z`).getTime();
  return Math.round((a - b) / 86_400_000);
}

function parseHhmm(v: string): number {
  const [h, m] = v.trim().split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function fmtHhmm(mins: number): string {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function inSleep(minOfDay: number, ss: number, se: number): boolean {
  const m = ((minOfDay % 1440) + 1440) % 1440;
  if (ss === se) return false;
  return ss < se ? m >= ss && m < se : m >= ss || m < se;
}

function overlapsSleep(start: number, end: number, ss: number, se: number): boolean {
  for (let m = start; m < end; m++) {
    if (inSleep(m, ss, se)) return true;
  }
  return false;
}

function buildSlots(
  hours: number,
  studyMin: number,
  breakMin: number,
  dayStart: string,
  sleepStart: string,
  sleepEnd: string,
  maxOverride?: number
): Array<{ start: string; end: string; breakEnd: string; startMin: number }> {
  const ss = parseHhmm(sleepStart);
  const se = parseHhmm(sleepEnd);
  const slotLen = studyMin + breakMin;
  const target = maxOverride !== undefined ? maxOverride : Math.max(1, Math.floor((hours * 60) / slotLen));
  const slots: Array<{ start: string; end: string; breakEnd: string; startMin: number }> = [];
  let cursor = parseHhmm(dayStart);
  while (cursor < 1440 && inSleep(cursor, ss, se)) cursor += 1;

  const collect = (from: number, to: number) => {
    let c = from;
    while (c + studyMin <= to && slots.length < target) {
      const en = c + studyMin;
      const be = Math.min(to, en + breakMin);
      if (!overlapsSleep(c, be, ss, se) && slots.every((s) => !(c < parseHhmm(s.breakEnd) && be > s.startMin))) {
        slots.push({ start: fmtHhmm(c), end: fmtHhmm(en), breakEnd: fmtHhmm(be), startMin: c });
        c += slotLen;
      } else {
        c += 10;
      }
    }
  };
  collect(cursor, 1440);
  if (slots.length < target) collect(0, cursor);
  return slots.sort((a, b) => a.startMin - b.startMin);
}

function buildStartingBlocks(store: LocalStore, startDate = "2026-12-27"): void {
  const sorted = [...store.subjects].sort((a, b) => a.exam_date.localeCompare(b.exam_date));
  const bySlug = Object.fromEntries(sorted.map((s) => [s.slug, s]));
  const lastExam = sorted[sorted.length - 1]?.exam_date ?? "2027-01-27";
  store.study_blocks = [];
  let cur = startDate;
  while (cur <= lastExam) {
    const examToday = sorted.find((s) => s.exam_date === cur);
    if (examToday) {
      const restStart = Math.max(parseHhmm("13:00"), parseHhmm(store.settings.sleep_end) + 60);
      store.study_blocks.push({
        id: store.nextId++,
        plan_date: cur,
        start_time: fmtHhmm(restStart),
        end_time: fmtHhmm(restStart + 50),
        break_end_time: fmtHhmm(restStart + 60),
        subject_id: examToday.id,
        topic_id: null,
        block_type: "exam_rest",
        title: `Exam Day Rest — ${examToday.short_name}`,
        planned_minutes: 50,
        actual_minutes: 0,
        status: "planned",
        origin: "seed",
        reason: `Post-exam recovery after ${examToday.name}.`,
      });
      const nextSubj = sorted.find((s) => s.exam_date > cur);
      if (nextSubj) {
        const pSlots = buildSlots(
          2,
          store.settings.block_study_min,
          store.settings.block_break_min,
          fmtHhmm(Math.max(parseHhmm("17:00"), restStart + 120)),
          store.settings.sleep_start,
          store.settings.sleep_end,
          2
        );
        for (const ps of pSlots) {
          store.study_blocks.push({
            id: store.nextId++,
            plan_date: cur,
            start_time: ps.start,
            end_time: ps.end,
            break_end_time: ps.breakEnd,
            subject_id: nextSubj.id,
            topic_id: null,
            block_type: "light_preview",
            title: `Light Preview: ${nextSubj.short_name}`,
            planned_minutes: store.settings.block_study_min,
            actual_minutes: 0,
            status: "planned",
            origin: "seed",
            reason: `Exam day rule: light preview for next exam (${nextSubj.name}).`,
          });
        }
      }
      cur = addDaysIso(cur, 1);
      continue;
    }

    const rule = STARTING_RULES.find(([a, b]) => cur >= a && cur <= b);
    const subj = rule ? bySlug[rule[2]] : sorted.find((s) => s.exam_date > cur);
    const btype: BlockType = rule ? rule[3] : "study";
    const reason = rule ? rule[4] : "Nearest upcoming exam.";
    if (subj) {
      const slots = buildSlots(
        store.settings.daily_study_hours,
        store.settings.block_study_min,
        store.settings.block_break_min,
        store.settings.day_start,
        store.settings.sleep_start,
        store.settings.sleep_end
      );
      slots.forEach((sl, idx) => {
        const prefix = btype === "final_revision" ? "Final Revision" : btype === "revision" ? "Revision" : "Study Block";
        store.study_blocks.push({
          id: store.nextId++,
          plan_date: cur,
          start_time: sl.start,
          end_time: sl.end,
          break_end_time: sl.breakEnd,
          subject_id: subj.id,
          topic_id: null,
          block_type: btype,
          title: `${prefix}: ${subj.short_name} (Block ${idx + 1})`,
          planned_minutes: store.settings.block_study_min,
          actual_minutes: 0,
          status: "planned",
          origin: "seed",
          reason,
        });
      });
    }
    cur = addDaysIso(cur, 1);
  }
}

function defaultStore(): LocalStore {
  const store: LocalStore = {
    nextId: 100,
    settings: {
      daily_study_hours: 8,
      block_study_min: 50,
      block_break_min: 10,
      day_start: "09:00",
      sleep_start: "23:30",
      sleep_end: "07:00",
      notifications_enabled: true,
      dark_mode: false,
      llm_provider: "auto",
      ollama_model: "qwen3.5:9b",
      ollama_embed_model: "nomic-embed-text",
    },
    subjects: SEED_SUBJECTS.map((s) => ({ ...s })),
    topics: [],
    materials: [],
    material_pages: [],
    study_blocks: [],
    replan_logs: [],
    timer: {
      mode: "pomodoro",
      phase: "study",
      is_running: false,
      subject_id: 4,
      topic_id: null,
      block_id: null,
      started_at_ms: null,
      accumulated_ms: 0,
      target_duration_ms: 50 * 60 * 1000,
      elapsed_ms: 0,
      remaining_ms: 50 * 60 * 1000,
      is_finished: false,
      server_now_ms: Date.now(),
    },
    study_sessions: [],
    quiz_attempts: [],
    reminders: [],
    flashcards: [],
    video_logs: [],
    reading_sessions: [],
    focus_estimates: [],
  };
  buildStartingBlocks(store);
  return store;
}

function loadStore(): LocalStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as LocalStore;
  } catch {
    // ignore corrupt storage
  }
  const s = defaultStore();
  saveStore(s);
  return s;
}

function saveStore(s: LocalStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore quota errors
  }
}

function enrichBlock(store: LocalStore, b: StudyBlock): StudyBlock {
  const s = store.subjects.find((x) => x.id === b.subject_id);
  const t = store.topics.find((x) => x.id === b.topic_id);
  return {
    ...b,
    subject_short: s?.short_name ?? null,
    subject_name: s?.name ?? null,
    subject_color: s?.color ?? null,
    subject_exam_date: s?.exam_date ?? null,
    topic_name: t?.name ?? null,
    topic_status: t?.status ?? null,
    topic_best_score: t?.best_quiz_score ?? null,
  };
}

function computeProgress(store: LocalStore, sid: number) {
  const tps = store.topics.filter((t) => t.subject_id === sid);
  const counts: Record<TaskStatus, number> = { not_started: 0, studying: 0, studied: 0, mastered: 0 };
  const w: Record<TaskStatus, number> = { not_started: 0, studying: 0.35, studied: 0.75, mastered: 1 };
  let totalW = 0;
  let doneW = 0;
  for (const t of tps) {
    counts[t.status] += 1;
    const sz = Math.max(0.25, t.size_blocks || 1);
    totalW += sz;
    doneW += sz * w[t.status];
  }
  const quizzes = store.quiz_attempts.filter((q) => q.subject_id === sid);
  const avgQuiz = quizzes.length ? Math.round((quizzes.reduce((a, q) => a + q.score_pct, 0) / quizzes.length) * 10) / 10 : null;
  const studiedMin = Math.round(store.study_sessions.filter((s) => s.subject_id === sid).reduce((a, s) => a + s.active_minutes, 0) * 10) / 10;
  const blks = store.study_blocks.filter((b) => b.subject_id === sid && b.block_type !== "exam_rest");
  return {
    total_topics: tps.length,
    counts,
    progress_pct: totalW > 0 ? Math.round((doneW / totalW) * 1000) / 10 : 0,
    quiz_count: quizzes.length,
    avg_quiz_accuracy: avgQuiz,
    studied_minutes: studiedMin,
    blocks_total: blks.length,
    blocks_completed: blks.filter((b) => b.status === "completed").length,
    blocks_missed: blks.filter((b) => b.status === "missed").length,
    blocks_partial: blks.filter((b) => b.status === "partial").length,
    material_count: store.materials.filter((m) => m.subject_id === sid).length,
  };
}

function computeReadiness(prog: ReturnType<typeof computeProgress>) {
  const adherence = prog.blocks_total > 0 ? Math.round((prog.blocks_completed / prog.blocks_total) * 1000) / 10 : 0;
  const masteredPct = prog.total_topics > 0 ? Math.round((prog.counts.mastered / prog.total_topics) * 1000) / 10 : 0;
  if (prog.avg_quiz_accuracy === null) {
    return {
      score: null,
      formula: "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence% (withheld when 0 quizzes taken)",
      components: { progress_pct: prog.progress_pct, quiz_accuracy_pct: null, mastered_pct: masteredPct, adherence_pct: adherence },
      note: "No quiz taken yet — readiness withheld rather than fabricating accuracy.",
    };
  }
  const score = Math.round((0.4 * prog.progress_pct + 0.35 * prog.avg_quiz_accuracy + 0.15 * masteredPct + 0.1 * adherence) * 10) / 10;
  return {
    score,
    formula: "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence%",
    components: { progress_pct: prog.progress_pct, quiz_accuracy_pct: prog.avg_quiz_accuracy, mastered_pct: masteredPct, adherence_pct: adherence },
    note: null,
  };
}

function serializeTimer(t: TimerState): TimerState {
  const now = Date.now();
  const elapsed = t.is_running && t.started_at_ms !== null ? Math.max(0, t.accumulated_ms + Math.max(0, now - t.started_at_ms)) : Math.max(0, t.accumulated_ms);
  const rem = t.mode === "pomodoro" ? Math.max(0, t.target_duration_ms - elapsed) : null;
  return { ...t, elapsed_ms: elapsed, remaining_ms: rem, is_finished: t.mode === "pomodoro" && elapsed >= t.target_duration_ms, server_now_ms: now };
}

function runReplan(store: LocalStore, fromDate: string, trigger = "manual_replan"): ReplanLog {
  const sortedSubjs = [...store.subjects].sort((a, b) => a.exam_date.localeCompare(b.exam_date));
  const subjMap = Object.fromEntries(sortedSubjs.map((s) => [s.id, s]));
  const examDates = new Set(sortedSubjs.map((s) => s.exam_date));
  const lastExam = sortedSubjs[sortedSubjs.length - 1]?.exam_date ?? fromDate;
  const blockMin = store.settings.block_study_min;

  const missed = store.study_blocks.filter((b) => (b.status === "missed" || b.status === "partial") && b.block_type !== "exam_rest" && b.subject_id !== null);
  const prevPlanned = store.study_blocks.filter((b) => b.plan_date >= fromDate && b.status === "planned" && b.block_type !== "exam_rest" && b.block_type !== "light_preview");

  type Demand = { subject_id: number; topic_id: number | null; block_type: BlockType; title: string; from_date: string; is_carryover: boolean; weight: number; reason: string };
  const demand: Demand[] = [];

  for (const m of missed) {
    const s = subjMap[m.subject_id!];
    if (!s || s.exam_date < fromDate) continue;
    const daysLeft = Math.max(1, diffDays(s.exam_date, fromDate));
    const t = store.topics.find((x) => x.id === m.topic_id);
    const weak = !t || t.best_quiz_score === null ? 1 : t.best_quiz_score < 50 ? 1.7 : t.best_quiz_score < 80 ? 1.35 : 0.55;
    demand.push({
      subject_id: s.id,
      topic_id: m.topic_id,
      block_type: m.block_type === "light_preview" ? "study" : m.block_type,
      title: m.title,
      from_date: m.plan_date,
      is_carryover: true,
      weight: (10 / daysLeft) * weak * 1.25,
      reason: `Rescheduled ${m.status} session from ${m.plan_date} (exam in ${daysLeft}d)`,
    });
  }

  for (const p of prevPlanned) {
    if (p.subject_id === null) continue;
    const s = subjMap[p.subject_id];
    if (!s || s.exam_date < fromDate) continue;
    const daysLeft = Math.max(1, diffDays(s.exam_date, fromDate));
    demand.push({
      subject_id: s.id,
      topic_id: p.topic_id,
      block_type: p.block_type,
      title: p.title,
      from_date: p.plan_date,
      is_carryover: false,
      weight: 10 / daysLeft,
      reason: `Weighted by exam in ${daysLeft}d`,
    });
  }

  // Also schedule newly added unscheduled topics
  const schedTopicIds = new Set(store.study_blocks.filter((b) => b.topic_id !== null).map((b) => b.topic_id));
  for (const t of store.topics) {
    if (schedTopicIds.has(t.id) || t.status === "mastered") continue;
    const s = subjMap[t.subject_id];
    if (!s || s.exam_date < fromDate) continue;
    const daysLeft = Math.max(1, diffDays(s.exam_date, fromDate));
    const n = Math.max(1, Math.round(t.size_blocks || 1));
    for (let i = 0; i < n; i++) {
      demand.push({
        subject_id: s.id,
        topic_id: t.id,
        block_type: "study",
        title: `Study: ${s.short_name} — ${t.name}${n > 1 ? ` (${i + 1}/${n})` : ""}`,
        from_date: fromDate,
        is_carryover: false,
        weight: 10 / daysLeft,
        reason: `New topic (${t.size_blocks} block(s); exam in ${daysLeft}d)`,
      });
    }
  }

  demand.sort((a, b) => {
    const da = subjMap[a.subject_id].exam_date;
    const db = subjMap[b.subject_id].exam_date;
    if (da !== db) return da.localeCompare(db);
    if (a.is_carryover !== b.is_carryover) return a.is_carryover ? -1 : 1;
    return b.weight - a.weight;
  });

  // Remove old planned non-rest non-light-preview >= fromDate
  store.study_blocks = store.study_blocks.filter(
    (b) => !(b.plan_date >= fromDate && b.status === "planned" && b.block_type !== "exam_rest" && b.block_type !== "light_preview")
  );

  const daySlots: Record<string, ReturnType<typeof buildSlots>> = {};
  let cur = fromDate;
  while (cur <= lastExam) {
    if (!examDates.has(cur)) {
      const taken = new Set(store.study_blocks.filter((b) => b.plan_date === cur).map((b) => b.start_time));
      daySlots[cur] = buildSlots(
        store.settings.daily_study_hours,
        store.settings.block_study_min,
        store.settings.block_break_min,
        store.settings.day_start,
        store.settings.sleep_start,
        store.settings.sleep_end
      ).filter((sl) => !taken.has(sl.start));
    }
    cur = addDaysIso(cur, 1);
  }

  const changes: ReplanLog["changes"] = [];
  const unplaced: Demand[] = [];
  let placed = 0;

  for (const item of demand) {
    const s = subjMap[item.subject_id];
    const cands = Object.keys(daySlots).sort().filter((d) => d < s.exam_date && daySlots[d].length > 0);
    const chosen = !item.is_carryover && cands.includes(item.from_date) ? item.from_date : cands[0];
    if (!chosen) {
      unplaced.push(item);
      continue;
    }
    const sl = daySlots[chosen].shift()!;
    store.study_blocks.push({
      id: store.nextId++,
      plan_date: chosen,
      start_time: sl.start,
      end_time: sl.end,
      break_end_time: sl.breakEnd,
      subject_id: item.subject_id,
      topic_id: item.topic_id,
      block_type: item.block_type,
      title: item.title,
      planned_minutes: blockMin,
      actual_minutes: 0,
      status: "planned",
      origin: "replanned",
      reason: item.reason,
    });
    placed += 1;
    if (item.is_carryover || chosen !== item.from_date) {
      changes.push({
        subject: s.short_name,
        subject_name: s.name,
        title: item.title,
        from_date: item.from_date,
        to_date: chosen,
        start_time: sl.start,
        kind: item.is_carryover ? "carryover" : "shifted",
        reason: item.reason,
      });
    }
  }

  const deficitBySubj: Record<string, number> = {};
  for (const u of unplaced) {
    const sn = subjMap[u.subject_id].short_name;
    deficitBySubj[sn] = (deficitBySubj[sn] ?? 0) + 1;
  }
  const deficitHours = Math.round(((unplaced.length * blockMin) / 60) * 100) / 100;
  const log: ReplanLog = {
    id: store.nextId++,
    created_at: nowIso(),
    trigger,
    summary: unplaced.length
      ? `Replanned ${placed} blocks. WARNING: ${unplaced.length} block(s) (${deficitHours}h) no longer fit before exams.`
      : `Replanned ${placed} blocks (${changes.length} adjustment(s)), all strictly outside sleep hours.`,
    changes,
    overload: {
      overloaded: unplaced.length > 0,
      unplaced_blocks: unplaced.length,
      deficit_hours: deficitHours,
      deficit_by_subject: deficitBySubj,
      suggestions: unplaced.slice(0, 5).map((u) => ({
        subject: subjMap[u.subject_id].short_name,
        title: u.title,
        topic_id: u.topic_id,
        reason: "Consider reviewing key summary notes / PYQs instead of a full 50m block.",
      })),
    },
  };
  store.replan_logs.unshift(log);
  return log;
}

function buildWeakTopics(store: LocalStore, subjectId?: number) {
  const list = store.topics.filter((t) => (subjectId ? t.subject_id === subjectId : true));
  const out = [];
  for (const t of list) {
    const s = store.subjects.find((x) => x.id === t.subject_id);
    const reasons: string[] = [];
    let sev = 0;
    if (t.best_quiz_score !== null && t.best_quiz_score < 50) { reasons.push(`Low quiz (${t.best_quiz_score}%)`); sev += 4; }
    else if (t.best_quiz_score !== null && t.best_quiz_score < 80) { reasons.push(`Below 80% (${t.best_quiz_score}%)`); sev += 2; }
    const missedCount = store.study_blocks.filter((b) => b.topic_id === t.id && (b.status === "missed" || b.status === "partial")).length;
    if (missedCount > 0) { reasons.push(`${missedCount} missed/partial block(s)`); sev += 2; }
    if (t.status === "not_started") { reasons.push("Not started yet"); sev += 1; }
    if (sev > 0) {
      out.push({
        topic_id: t.id,
        subject_id: t.subject_id,
        subject_short: s?.short_name ?? "",
        subject_name: s?.name ?? "",
        exam_date: s?.exam_date ?? "",
        unit: t.unit,
        name: t.name,
        status: t.status,
        best_quiz_score: t.best_quiz_score,
        missed_blocks: missedCount,
        severity: sev,
        reasons,
      });
    }
  }
  return { weak_topics: out.sort((a, b) => b.severity - a.severity), count: out.length };
}

function settingsPayload(store: LocalStore) {
  return {
    ...store.settings,
    gemini_key_configured: false,
    gemini_model: "gemini-3.8-flash",
    kimi_key_configured: false,
    kimi_model: "kimi-k3.1-pro",
    ollama_base_url: "http://127.0.0.1:11434",
    database: {
      backend: "browser_local",
      label: "Browser Local (Vercel standalone)",
      host: "localStorage",
      url_configured: false,
    },
  };
}

function mergeSegs(segs: Array<[number, number]>): [Array<[number, number]>, number] {
  const clean = segs.filter(([a, b]) => b > a && a >= 0).sort((x, y) => x[0] - y[0]);
  if (!clean.length) return [[], 0];
  const out: Array<[number, number]> = [[clean[0][0], clean[0][1]]];
  for (let i = 1; i < clean.length; i++) {
    if (clean[i][0] <= out[out.length - 1][1] + 0.75) out[out.length - 1][1] = Math.max(out[out.length - 1][1], clean[i][1]);
    else out.push([clean[i][0], clean[i][1]]);
  }
  return [out, Math.round(out.reduce((a, [s, e]) => a + (e - s), 0) * 100) / 100];
}

export async function handleLocalUpload(formData: FormData): Promise<unknown> {
  const store = loadStore();
  const files = formData.getAll("files") as File[];
  const sidRaw = formData.get("subject_id");
  const newName = String(formData.get("new_subject_name") || "").trim();
  const newShort = String(formData.get("new_short_name") || "").trim();
  const newExam = String(formData.get("new_exam_date") || "").trim();
  const autoPlan = String(formData.get("auto_plan")) !== "false";

  let subj: Subject | undefined;
  if (sidRaw) {
    subj = store.subjects.find((s) => s.id === Number(sidRaw));
  } else if (newName) {
    const colors = ["#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15", "#2dd4bf", "#818cf8"];
    subj = {
      id: store.nextId++,
      slug: newName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "subj",
      name: newName,
      short_name: (newShort || newName.slice(0, 4)).toUpperCase(),
      exam_date: newExam || addDaysIso(todayIso(), 14),
      folder_name: newName,
      color: colors[store.subjects.length % colors.length],
      is_elective: 0,
    };
    store.subjects.push(subj);
  }
  if (!subj) throw new Error("Select an existing subject or enter a new subject name.");

  let topicsAdded = 0;
  let pagesTotal = 0;
  const saved: string[] = [];

  for (const f of files) {
    const ext = f.name.split(".").pop()?.toLowerCase() ?? "file";
    let text = "";
    if (["txt", "md", "csv", "py", "c", "pl"].includes(ext)) {
      text = (await f.text()).slice(0, 80000);
    }
    const matId = store.nextId++;
    const mat: MaterialItem = {
      id: matId,
      subject_id: subj.id,
      rel_path: `${subj.folder_name}/${f.name}`,
      filename: f.name,
      file_type: ext,
      page_count: 1,
      size_bytes: f.size,
      extracted_text_len: text.length,
      ocr_used: 0,
      status: text.length > 0 ? "indexed" : "metadata_only",
      error_message: text.length === 0 ? "Connect Python backend (VITE_API_URL or local start.bat) for full PDF/PPTX/DOCX/OCR extraction." : null,
    };
    store.materials.push(mat);
    store.material_pages.push({ material_id: matId, page_num: 1, text: text || `Uploaded ${f.name} (${Math.round(f.size / 1024)} KB). Connect backend for full page extraction.`, ocr_used: 0 });
    saved.push(mat.rel_path);
    pagesTotal += 1;

    // Grounded topic from real filename (never inventing syllabus!)
    const stem = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    if (stem && !store.topics.some((t) => t.subject_id === subj!.id && t.name.toLowerCase() === stem.toLowerCase())) {
      store.topics.push({
        id: store.nextId++,
        subject_id: subj.id,
        name: stem,
        unit: "Uploads",
        size_blocks: 1,
        status: "not_started",
        best_quiz_score: null,
        priority: 2,
        source_file: mat.rel_path,
        source_page: 1,
        user_edited: 0,
        notes: "",
      });
      topicsAdded += 1;
    }
  }

  const replan = autoPlan ? runReplan(store, maxIso("2026-12-27", todayIso()), "material_import") : null;
  saveStore(store);
  return {
    subject: subj,
    saved_files: saved,
    totals: { files: saved.length, pages: pagesTotal, ocr_files: 0, text_chars: 0 },
    scan: { topics_added: topicsAdded, message: `Added ${saved.length} file(s) locally in browser.` },
    rag_index: { chunks_indexed: saved.length, embed_model: "browser-standalone" },
    replan,
  };
}

function maxIso(a: string, b: string): string {
  return a > b ? a : b;
}

export async function handleLocalApi<T>(rawPath: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const [pathname, queryStr = ""] = rawPath.split("?");
  const params = new URLSearchParams(queryStr);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const store = loadStore();
  const today = todayIso();

  // Health & Settings
  if (pathname === "/api/health") {
    return { status: "ok", app: "Lumora", standalone: true, database: settingsPayload(store).database, today } as T;
  }
  if (pathname === "/api/settings") {
    if (method === "GET") return settingsPayload(store) as T;
    if (method === "PUT") {
      const { rebuild_schedule, ...rest } = body;
      Object.assign(store.settings, rest);
      if (rebuild_schedule) buildStartingBlocks(store, maxIso("2026-12-27", today));
      saveStore(store);
      return settingsPayload(store) as T;
    }
  }

  // Dashboard
  if (pathname === "/api/dashboard") {
    const subjects = store.subjects
      .slice()
      .sort((a, b) => a.exam_date.localeCompare(b.exam_date))
      .map((s) => {
        const progress = computeProgress(store, s.id);
        return {
          ...s,
          days_left: diffDays(s.exam_date, today),
          progress,
          readiness: computeReadiness(progress),
          has_materials: progress.material_count > 0,
        };
      });
    let todayBlocks = store.study_blocks.filter((b) => b.plan_date === today).sort((a, b) => a.start_time.localeCompare(b.start_time));
    let displayDate = today;
    let showingUpcoming = false;
    if (!todayBlocks.length) {
      const next = store.study_blocks.map((b) => b.plan_date).filter((d) => d > today).sort()[0];
      if (next) {
        displayDate = next;
        showingUpcoming = true;
        todayBlocks = store.study_blocks.filter((b) => b.plan_date === next).sort((a, b) => a.start_time.localeCompare(b.start_time));
      }
    }
    return {
      today,
      schedule_display_date: displayDate,
      showing_upcoming_day: showingUpcoming,
      subjects,
      today_blocks: todayBlocks.map((b) => enrichBlock(store, b)),
      overdue_missed_count: store.study_blocks.filter((b) => b.status === "missed" || b.status === "partial").length,
      missing_materials: subjects.filter((s) => !s.has_materials).map((s) => s.name),
      latest_replan: store.replan_logs[0] ?? null,
      timer: serializeTimer(store.timer),
      sleep_window: {
        start: store.settings.sleep_start,
        end: store.settings.sleep_end,
        daily_study_hours: store.settings.daily_study_hours,
      },
    } as T;
  }

  // Subjects
  if (pathname === "/api/subjects") {
    if (method === "GET") return store.subjects.map((s) => ({ ...s, progress: computeProgress(store, s.id) })) as T;
    if (method === "POST") {
      const colors = ["#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15", "#2dd4bf", "#818cf8"];
      const created: Subject = {
        id: store.nextId++,
        slug: String(body.name || "subj").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30),
        name: String(body.name || "New Subject"),
        short_name: String(body.short_name || body.name || "NEW").slice(0, 10).toUpperCase(),
        exam_date: String(body.exam_date || addDaysIso(today, 14)),
        folder_name: String(body.name || "New Subject"),
        color: colors[store.subjects.length % colors.length],
        is_elective: 0,
      };
      store.subjects.push(created);
      saveStore(store);
      return created as T;
    }
  }
  const subjMatch = pathname.match(/^\/api\/subjects\/(\d+)$/);
  if (subjMatch) {
    const id = Number(subjMatch[1]);
    if (method === "PUT") {
      const s = store.subjects.find((x) => x.id === id);
      if (s) Object.assign(s, body);
      saveStore(store);
      return s as T;
    }
    if (method === "DELETE") {
      store.subjects = store.subjects.filter((x) => x.id !== id);
      saveStore(store);
      return { deleted: id } as T;
    }
  }

  // Topics
  if (pathname === "/api/topics") {
    if (method === "GET") {
      const sid = params.get("subject_id");
      return store.topics
        .filter((t) => (!sid || t.subject_id === Number(sid)))
        .map((t) => ({
          ...t,
          subject_short: store.subjects.find((s) => s.id === t.subject_id)?.short_name,
          subject_color: store.subjects.find((s) => s.id === t.subject_id)?.color,
        })) as T;
    }
    if (method === "POST") {
      const t: Topic = {
        id: store.nextId++,
        subject_id: Number(body.subject_id),
        name: String(body.name).trim(),
        unit: String(body.unit || "General"),
        size_blocks: Number(body.size_blocks || 1),
        status: "not_started",
        best_quiz_score: null,
        priority: Number(body.priority || 2),
        source_file: null,
        source_page: null,
        user_edited: 1,
        notes: String(body.notes || ""),
      };
      store.topics.push(t);
      saveStore(store);
      return t as T;
    }
  }
  const topicMatch = pathname.match(/^\/api\/topics\/(\d+)$/);
  if (topicMatch) {
    const id = Number(topicMatch[1]);
    if (method === "PUT") {
      const t = store.topics.find((x) => x.id === id);
      if (!t) throw new Error("Topic not found");
      if (body.status === "mastered" && (t.best_quiz_score === null || t.best_quiz_score < 80)) {
        throw new Error(`Cannot mark '${t.name}' as mastered: requires a quiz score of 80% or higher.`);
      }
      Object.assign(t, body, { user_edited: 1 });
      saveStore(store);
      return t as T;
    }
    if (method === "DELETE") {
      store.topics = store.topics.filter((x) => x.id !== id);
      saveStore(store);
      return { deleted: id } as T;
    }
  }

  // Quizzes
  if (pathname === "/api/quizzes/record" && method === "POST") {
    const total = Math.max(1, Number(body.total_count));
    const correct = Math.max(0, Math.min(total, Number(body.correct_count)));
    const score = Math.round((correct / total) * 10000) / 100;
    const q: LocalQuiz = {
      id: store.nextId++,
      subject_id: Number(body.subject_id),
      topic_id: body.topic_id ? Number(body.topic_id) : null,
      quiz_type: String(body.quiz_type || "manual_check"),
      score_pct: score,
      correct_count: correct,
      total_count: total,
      created_at: nowIso(),
    };
    store.quiz_attempts.push(q);
    let promoted = false;
    if (q.topic_id) {
      const t = store.topics.find((x) => x.id === q.topic_id);
      if (t) {
        t.best_quiz_score = Math.max(t.best_quiz_score ?? -1, score);
        if (score >= 80) { t.status = "mastered"; promoted = true; }
        else if (t.status === "not_started") t.status = "studying";
      }
    }
    saveStore(store);
    return { attempt_id: q.id, score_pct: score, correct_count: correct, total_count: total, promoted_to_mastered: promoted } as T;
  }

  // Plan & Replan
  if (pathname === "/api/plan" && method === "GET") {
    return {
      blocks: store.study_blocks.slice().sort((a, b) => (a.plan_date + a.start_time).localeCompare(b.plan_date + b.start_time)).map((b) => enrichBlock(store, b)),
      replan_logs: store.replan_logs,
    } as T;
  }
  if (pathname === "/api/plan/blocks" && method === "POST") {
    const ss = parseHhmm(store.settings.sleep_start);
    const se = parseHhmm(store.settings.sleep_end);
    if (body.block_type !== "exam_rest" && overlapsSleep(parseHhmm(body.start_time), parseHhmm(body.end_time), ss, se)) {
      throw new Error(`Cannot schedule over your sleep window (${store.settings.sleep_start}–${store.settings.sleep_end}).`);
    }
    const blk: StudyBlock = {
      id: store.nextId++,
      plan_date: body.plan_date,
      start_time: body.start_time,
      end_time: body.end_time,
      break_end_time: fmtHhmm(parseHhmm(body.end_time) + store.settings.block_break_min),
      subject_id: body.subject_id ?? null,
      topic_id: body.topic_id ?? null,
      block_type: body.block_type ?? "study",
      title: body.title,
      planned_minutes: body.planned_minutes ?? 50,
      actual_minutes: 0,
      status: "planned",
      origin: "manual",
      reason: "Added manually",
    };
    store.study_blocks.push(blk);
    saveStore(store);
    return blk as T;
  }
  const blkMatch = pathname.match(/^\/api\/plan\/blocks\/(\d+)$/);
  if (blkMatch && method === "PUT") {
    const b = store.study_blocks.find((x) => x.id === Number(blkMatch[1]));
    if (!b) throw new Error("Block not found");
    Object.assign(b, body);
    if (body.status === "completed" && b.topic_id) {
      const t = store.topics.find((x) => x.id === b.topic_id);
      if (t && (t.status === "not_started" || t.status === "studying")) t.status = "studied";
    }
    saveStore(store);
    return b as T;
  }
  if (pathname === "/api/plan/replan" && method === "POST") {
    const res = runReplan(store, body.from_date || maxIso("2026-12-27", today), body.trigger || "user_replan");
    saveStore(store);
    return res as T;
  }
  if (pathname === "/api/plan/reset-starting" && method === "POST") {
    buildStartingBlocks(store);
    store.replan_logs = [];
    saveStore(store);
    return { ok: true, created_blocks: store.study_blocks.length } as T;
  }

  // Timer
  if (pathname === "/api/timer") {
    if (method === "GET") return serializeTimer(store.timer) as T;
    if (method === "POST") {
      const t = store.timer;
      const now = Date.now();
      const studyMs = store.settings.block_study_min * 60_000;
      const breakMs = store.settings.block_break_min * 60_000;
      if (body.action === "link") {
        t.subject_id = body.subject_id ?? t.subject_id;
        t.topic_id = body.topic_id ?? null;
        t.block_id = body.block_id ?? null;
      } else if (body.action === "start" && !t.is_running) {
        t.is_running = true;
        t.started_at_ms = now;
        if (body.subject_id !== undefined) t.subject_id = body.subject_id;
        if (body.topic_id !== undefined) t.topic_id = body.topic_id;
        if (body.block_id !== undefined) t.block_id = body.block_id;
      } else if (body.action === "pause" && t.is_running) {
        t.accumulated_ms = serializeTimer(t).elapsed_ms;
        t.is_running = false;
        t.started_at_ms = null;
      } else if (body.action === "reset") {
        t.is_running = false;
        t.started_at_ms = null;
        t.accumulated_ms = 0;
        t.target_duration_ms = t.phase === "study" ? studyMs : breakMs;
      } else if (body.action === "switch_mode") {
        t.mode = body.mode || (t.mode === "pomodoro" ? "stopwatch" : "pomodoro");
        t.is_running = false;
        t.started_at_ms = null;
        t.accumulated_ms = 0;
        t.target_duration_ms = t.phase === "study" ? studyMs : breakMs;
      } else if (body.action === "switch_phase") {
        t.phase = body.phase || (t.phase === "study" ? "break" : "study");
        t.is_running = false;
        t.started_at_ms = null;
        t.accumulated_ms = 0;
        t.target_duration_ms = t.phase === "study" ? studyMs : breakMs;
      } else if (body.action === "complete_and_log") {
        const elMin = Math.round((serializeTimer(t).elapsed_ms / 60000) * 100) / 100;
        if (elMin >= 0.1 && t.phase === "study") {
          store.study_sessions.push({
            id: store.nextId++,
            subject_id: t.subject_id,
            topic_id: t.topic_id,
            block_id: t.block_id,
            mode: t.mode,
            started_at: new Date(now - elMin * 60000).toISOString().slice(0, 19),
            ended_at: new Date(now).toISOString().slice(0, 19),
            duration_minutes: elMin,
            active_minutes: elMin,
            hour_of_day: new Date().getHours(),
            notes: String(body.notes || ""),
          });
          if (t.block_id) {
            const b = store.study_blocks.find((x) => x.id === t.block_id);
            if (b) {
              b.actual_minutes = Math.round((b.actual_minutes + elMin) * 100) / 100;
              b.status = (body.mark_block_status as BlockStatus) || (b.actual_minutes >= b.planned_minutes * 0.9 ? "completed" : "partial");
            }
          }
        }
        t.phase = t.mode === "pomodoro" && t.phase === "study" ? "break" : "study";
        t.is_running = false;
        t.started_at_ms = null;
        t.accumulated_ms = 0;
        t.target_duration_ms = t.phase === "study" ? studyMs : breakMs;
      }
      saveStore(store);
      return serializeTimer(t) as T;
    }
  }

  // Materials
  if (pathname === "/api/materials" && method === "GET") {
    const subjects = store.subjects.map((s) => ({
      ...s,
      file_count: store.materials.filter((m) => m.subject_id === s.id).length,
      folder_exists: false,
    }));
    return {
      materials_dir: "Browser Storage (upload files above — connect backend for ./materials/ disk scan)",
      subjects,
      materials: store.materials,
      missing_subjects: subjects.filter((s) => s.file_count === 0).map((s) => s.name),
    } as T;
  }
  if (pathname === "/api/materials/scan" && method === "POST") {
    return {
      message: "Running in Vercel browser standalone mode — use 'Upload Files' above to add notes directly.",
      missing_subjects: store.subjects.filter((s) => !store.materials.some((m) => m.subject_id === s.id)).map((s) => s.name),
    } as T;
  }
  if (pathname === "/api/materials/import-drive" && method === "POST") {
    throw new Error("Google Drive link importing requires the Python backend (run start.bat locally or connect VITE_API_URL). On Vercel standalone, upload files directly above.");
  }
  const matPages = pathname.match(/^\/api\/materials\/(\d+)\/pages$/);
  if (matPages) {
    const mid = Number(matPages[1]);
    return {
      material: store.materials.find((m) => m.id === mid),
      pages: store.material_pages.filter((p) => p.material_id === mid),
    } as T;
  }

  // Reminders
  if (pathname === "/api/reminders") {
    if (method === "GET") return store.reminders as T;
    if (method === "POST") {
      const r: ReminderItem = {
        id: store.nextId++,
        title: String(body.title),
        remind_at: String(body.remind_at),
        subject_id: body.subject_id ?? null,
        fired: 0,
      };
      store.reminders.push(r);
      saveStore(store);
      return r as T;
    }
  }
  const remFired = pathname.match(/^\/api\/reminders\/(\d+)\/mark-fired$/);
  if (remFired) {
    const r = store.reminders.find((x) => x.id === Number(remFired[1]));
    if (r) r.fired = 1;
    saveStore(store);
    return { ok: true } as T;
  }
  const remDel = pathname.match(/^\/api\/reminders\/(\d+)$/);
  if (remDel && method === "DELETE") {
    store.reminders = store.reminders.filter((x) => x.id !== Number(remDel[1]));
    saveStore(store);
    return { deleted: Number(remDel[1]) } as T;
  }

  // AI Tutor (honest standalone responses — never hallucinates!)
  if (pathname === "/api/tutor/hardware") {
    return {
      os: "Browser (Vercel Standalone)",
      ram_gb: (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 0,
      available_ram_gb: 0,
      cpu_cores: navigator.hardwareConcurrency ?? 0,
      gpus: [{ name: "Client browser", vram_gb: 0, dedicated: false }],
      recommendation: {
        recommended_chat_model: "qwen3.5:9b",
        alternative_chat_model: "gemma4:e4b",
        fast_chat_model: "qwen3.5:4b",
        recommended_embed_model: "nomic-embed-text",
        tier: "browser",
        reason: "Running in Vercel standalone mode. Connect the Python backend (local start.bat or hosted Render + Neon) for Gemini / Kimi K3.1 Pro / Ollama RAG tutoring.",
      },
      ollama: { base_url: "http://127.0.0.1:11434", cli_installed: false, running: false, pulled_models: [] },
      gemini_configured: false,
      gemini_model: "gemini-3.8-flash",
      kimi_configured: false,
      kimi_model: "kimi-k3.1-pro",
    } as T;
  }
  if (pathname === "/api/tutor/index/stats") {
    return { total_chunks: store.material_pages.length, by_subject: [] } as T;
  }
  if (pathname === "/api/tutor/messages") return [] as T;
  if (pathname === "/api/tutor/ask" || pathname === "/api/tutor/quiz/generate" || pathname === "/api/tutor/mock-test" || pathname === "/api/tutor/flashcards/generate") {
    throw new Error("AI generation requires the Lumora Python backend with GEMINI_API_KEY, KIMI_API_KEY, or local Ollama. Your Planner, Timer, Library, Weak-Topic Report, Video/Focus tracker, and Analytics all work directly in Vercel.");
  }
  if (pathname === "/api/tutor/flashcards" && method === "GET") {
    const sid = params.get("subject_id");
    return store.flashcards.filter((c) => !sid || c.subject_id === Number(sid)) as T;
  }
  if (pathname === "/api/tutor/weak-topics") {
    const sid = params.get("subject_id");
    return buildWeakTopics(store, sid ? Number(sid) : undefined) as T;
  }

  // Tracking
  if (pathname === "/api/tracking/videos") {
    if (method === "GET") {
      return store.video_logs.map((v) => ({
        ...v,
        subject_short: store.subjects.find((s) => s.id === v.subject_id)?.short_name ?? null,
        coverage_pct: v.duration_sec > 0 ? Math.min(100, Math.round((v.unique_watched_sec / v.duration_sec) * 1000) / 10) : null,
      })) as T;
    }
    if (method === "POST") {
      const [segs, uniq] = mergeSegs(body.segments || []);
      let ex = store.video_logs.find((v) => v.source_type === body.source_type && v.source_ref === body.source_ref);
      if (ex) {
        const [m, u] = mergeSegs([...ex.segments, ...(body.segments || [])]);
        ex.segments = m; ex.unique_watched_sec = u; ex.duration_sec = Math.max(ex.duration_sec, body.duration_sec || 0);
        ex.playback_speed = body.playback_speed; ex.pause_count = body.pause_count; ex.rewind_count = body.rewind_count; ex.updated_at = nowIso();
      } else {
        ex = { id: store.nextId++, subject_id: body.subject_id ?? null, source_type: body.source_type, source_ref: body.source_ref, title: body.title, duration_sec: body.duration_sec || 0, segments: segs, unique_watched_sec: uniq, playback_speed: body.playback_speed || 1, pause_count: body.pause_count || 0, rewind_count: body.rewind_count || 0, updated_at: nowIso(), notes: [] };
        store.video_logs.unshift(ex);
      }
      saveStore(store);
      return ex as T;
    }
  }
  if (pathname === "/api/tracking/videos/notes" && method === "POST") {
    const v = store.video_logs.find((x) => x.id === Number(body.video_log_id));
    if (!v) throw new Error("Video log not found");
    const n = { id: store.nextId++, video_log_id: v.id, timestamp_sec: Number(body.timestamp_sec), content: String(body.content) };
    v.notes.push(n);
    saveStore(store);
    return n as T;
  }
  if (pathname === "/api/tracking/videos/recall-questions" && method === "POST") {
    return {
      questions: [
        `In your own words, what is the single core idea explained in '${body.section_title || "this section"}'?`,
        "Write down one step, formula, or condition from this section without looking back at the video.",
        "Which part felt unclear or deserves a quick check in your notes?",
      ],
      source: "reflection-prompts (browser standalone)",
    } as T;
  }
  if (pathname === "/api/tracking/reading") {
    if (method === "GET") return store.reading_sessions as T;
    if (method === "POST") {
      let r = body.id ? store.reading_sessions.find((x) => x.id === Number(body.id)) : undefined;
      if (r) Object.assign(r, body, { updated_at: nowIso() });
      else {
        r = { id: store.nextId++, subject_id: body.subject_id ?? null, material_id: body.material_id ?? null, total_pages: body.total_pages || 0, pages_covered: body.pages_covered || [], time_per_page: body.time_per_page || {}, active_seconds: body.active_seconds || 0, idle_seconds: body.idle_seconds || 0, tab_switches: body.tab_switches || 0, updated_at: nowIso() };
        store.reading_sessions.unshift(r);
      }
      saveStore(store);
      return r as T;
    }
  }
  if (pathname === "/api/tracking/focus") {
    if (method === "GET") return store.focus_estimates as T;
    if (method === "POST") {
      const engaged = Math.max(0, body.face_present_samples - body.looking_away_samples - body.eyes_closed_samples);
      const pct = Math.round(Math.max(0, Math.min(100, (engaged / Math.max(1, body.samples_total)) * 100)) * 10) / 10;
      const fe: LocalFocusEstimate = { id: store.nextId++, subject_id: body.subject_id ?? null, samples_total: body.samples_total, face_present_samples: body.face_present_samples, looking_away_samples: body.looking_away_samples, eyes_closed_samples: body.eyes_closed_samples, estimate_pct: pct, duration_sec: body.duration_sec, created_at: nowIso() };
      store.focus_estimates.unshift(fe);
      saveStore(store);
      return fe as T;
    }
  }

  // Analytics
  if (pathname === "/api/analytics/overview") {
    const pva = store.subjects.map((s) => {
      const prog = computeProgress(store, s.id);
      const blks = store.study_blocks.filter((b) => b.subject_id === s.id && b.block_type !== "exam_rest");
      return {
        subject_id: s.id,
        subject_short: s.short_name,
        subject_name: s.name,
        color: s.color,
        planned_hours: Math.round((blks.reduce((a, b) => a + b.planned_minutes, 0) / 60) * 100) / 100,
        actual_hours: Math.round((Math.max(blks.reduce((a, b) => a + b.actual_minutes, 0), prog.studied_minutes) / 60) * 100) / 100,
        blocks_completed: prog.blocks_completed,
        blocks_total: prog.blocks_total,
        blocks_missed: prog.blocks_missed,
      };
    });
    const buckets: Record<string, { minutes: number; sessions: number }> = {};
    for (const ss of store.study_sessions) {
      const h = ss.hour_of_day;
      const k = h >= 5 && h <= 11 ? "Morning (05–11)" : h >= 12 && h <= 16 ? "Afternoon (12–16)" : h >= 17 && h <= 20 ? "Evening (17–20)" : "Night (21–04)";
      buckets[k] = buckets[k] || { minutes: 0, sessions: 0 };
      buckets[k].minutes += ss.active_minutes;
      buckets[k].sessions += 1;
    }
    const tod = Object.entries(buckets).map(([bucket, v]) => ({ bucket, hours: Math.round((v.minutes / 60) * 100) / 100, sessions: v.sessions })).sort((a, b) => b.hours - a.hours);
    const totalQ = store.quiz_attempts.length;
    return {
      total_study_hours: Math.round((store.study_sessions.reduce((a, s) => a + s.active_minutes, 0) / 60) * 100) / 100,
      total_sessions: store.study_sessions.length,
      planned_hours_total: Math.round(pva.reduce((a, x) => a + x.planned_hours, 0) * 100) / 100,
      actual_hours_total: Math.round(pva.reduce((a, x) => a + x.actual_hours, 0) * 100) / 100,
      overall_quiz_accuracy: totalQ ? Math.round((store.quiz_attempts.reduce((a, q) => a + q.score_pct, 0) / totalQ) * 10) / 10 : null,
      total_quiz_attempts: totalQ,
      best_time_of_day: tod[0]?.bucket ?? null,
      time_of_day_breakdown: tod,
      daily_study_hours: [],
      planned_vs_actual: pva,
      quiz_trend: store.quiz_attempts.map((q) => ({ ...q, subject_short: store.subjects.find((s) => s.id === q.subject_id)?.short_name ?? "", topic_name: store.topics.find((t) => t.id === q.topic_id)?.name ?? null })),
      weak_topics: buildWeakTopics(store).weak_topics,
      readiness_formula: "0.40×Progress% + 0.35×QuizAccuracy% + 0.15×Mastered% + 0.10×Adherence% (withheld when 0 quizzes taken)",
      readiness_per_subject: store.subjects.map((s) => {
        const prog = computeProgress(store, s.id);
        return { subject_id: s.id, subject_short: s.short_name, subject_name: s.name, exam_date: s.exam_date, color: s.color, quiz_count: prog.quiz_count, ...computeReadiness(prog) };
      }),
      media_summary: {
        videos_logged: store.video_logs.length,
        unique_video_minutes: Math.round((store.video_logs.reduce((a, v) => a + v.unique_watched_sec, 0) / 60) * 10) / 10,
        reading_sessions: store.reading_sessions.length,
        reading_active_minutes: Math.round((store.reading_sessions.reduce((a, r) => a + r.active_seconds, 0) / 60) * 10) / 10,
        reading_tab_switches: store.reading_sessions.reduce((a, r) => a + r.tab_switches, 0),
        focus_estimate_sessions: store.focus_estimates.length,
        focus_estimate_avg_pct: store.focus_estimates.length ? Math.round((store.focus_estimates.reduce((a, f) => a + f.estimate_pct, 0) / store.focus_estimates.length) * 10) / 10 : null,
      },
    } as T;
  }

  // Export / Import
  if (pathname === "/api/export" && method === "GET") {
    return { app: "Lumora", version: 1, exported_at: nowIso(), standalone: true, tables: store } as T;
  }
  if (pathname === "/api/import" && method === "POST") {
    if (body.tables && typeof body.tables === "object" && Array.isArray(body.tables.subjects)) {
      saveStore({ ...defaultStore(), ...body.tables });
      return { ok: true } as T;
    }
    throw new Error("Invalid backup JSON.");
  }

  throw new Error(`Endpoint not available in browser standalone mode: ${pathname}`);
}
