export type TaskStatus = "not_started" | "studying" | "studied" | "mastered";
export type BlockStatus = "planned" | "in_progress" | "completed" | "partial" | "missed" | "skipped";
export type BlockType = "study" | "revision" | "final_revision" | "exam_rest" | "light_preview";
export type TimerMode = "pomodoro" | "stopwatch";
export type TimerPhase = "study" | "break";

export interface SubjectProgress {
  total_topics: number;
  counts: Record<TaskStatus, number>;
  progress_pct: number;
  quiz_count: number;
  avg_quiz_accuracy: number | null;
  studied_minutes: number;
  blocks_total: number;
  blocks_completed: number;
  blocks_missed: number;
  blocks_partial: number;
  material_count: number;
}

export interface ReadinessInfo {
  score: number | null;
  formula: string;
  components: {
    progress_pct: number;
    quiz_accuracy_pct: number | null;
    mastered_pct: number;
    adherence_pct: number;
  };
  note: string | null;
}

export interface Subject {
  id: number;
  slug: string;
  name: string;
  short_name: string;
  exam_date: string;
  folder_name: string;
  color: string;
  is_elective: number;
  days_left?: number;
  progress?: SubjectProgress;
  readiness?: ReadinessInfo;
  has_materials?: boolean;
  file_count?: number;
  folder_exists?: boolean;
}

export interface Topic {
  id: number;
  subject_id: number;
  subject_short?: string;
  subject_color?: string;
  name: string;
  unit: string;
  size_blocks: number;
  status: TaskStatus;
  best_quiz_score: number | null;
  priority: number;
  source_file: string | null;
  source_page: number | null;
  user_edited: number;
  notes: string;
}

export interface StudyBlock {
  id: number;
  plan_date: string;
  start_time: string;
  end_time: string;
  break_end_time: string;
  subject_id: number | null;
  subject_short?: string | null;
  subject_name?: string | null;
  subject_color?: string | null;
  subject_exam_date?: string | null;
  topic_id: number | null;
  topic_name?: string | null;
  topic_status?: TaskStatus | null;
  topic_best_score?: number | null;
  block_type: BlockType;
  title: string;
  planned_minutes: number;
  actual_minutes: number;
  status: BlockStatus;
  origin: string;
  reason: string;
}

export interface ReplanChange {
  subject: string;
  subject_name: string;
  title: string;
  from_date: string;
  to_date: string;
  start_time: string;
  kind: "carryover" | "shifted";
  reason: string;
}

export interface ReplanOverload {
  overloaded: boolean;
  unplaced_blocks: number;
  deficit_hours: number;
  deficit_by_subject: Record<string, number>;
  suggestions: Array<{
    subject: string;
    title: string;
    topic_id: number | null;
    reason: string;
  }>;
}

export interface ReplanLog {
  id: number;
  created_at: string;
  trigger: string;
  summary: string;
  changes: ReplanChange[];
  overload: ReplanOverload;
}

export interface TimerState {
  mode: TimerMode;
  phase: TimerPhase;
  is_running: boolean;
  subject_id: number | null;
  topic_id: number | null;
  block_id: number | null;
  started_at_ms: number | null;
  accumulated_ms: number;
  target_duration_ms: number;
  elapsed_ms: number;
  remaining_ms: number | null;
  is_finished: boolean;
  server_now_ms: number;
  logged_session_id?: number | null;
}

export interface DashboardData {
  today: string;
  schedule_display_date: string;
  showing_upcoming_day: boolean;
  subjects: Subject[];
  today_blocks: StudyBlock[];
  overdue_missed_count: number;
  missing_materials: string[];
  latest_replan: ReplanLog | null;
  timer: TimerState;
  sleep_window: {
    start: string;
    end: string;
    daily_study_hours: number;
  };
}

export interface MaterialItem {
  id: number;
  subject_id: number;
  subject_short?: string;
  rel_path: string;
  filename: string;
  file_type: string;
  page_count: number;
  size_bytes: number;
  extracted_text_len: number;
  ocr_used: number;
  status: string;
  error_message: string | null;
}

export interface ReminderItem {
  id: number;
  title: string;
  remind_at: string;
  subject_id: number | null;
  subject_short?: string | null;
  fired: number;
}

export interface AppSettings {
  daily_study_hours: number;
  block_study_min: number;
  block_break_min: number;
  day_start: string;
  sleep_start: string;
  sleep_end: string;
  notifications_enabled: boolean;
  dark_mode: boolean;
  llm_provider: "auto" | "gemini" | "kimi" | "ollama";
  ollama_model: string;
  ollama_embed_model: string;
  gemini_key_configured: boolean;
  gemini_model: string;
  kimi_key_configured?: boolean;
  kimi_model?: string;
  ollama_base_url: string;
  database?: {
    backend: string;
    label: string;
    host: string;
    url_configured: boolean;
  };
}
