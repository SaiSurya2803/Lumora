import React from "react";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  CheckCircle2,
  Cpu,
  FileText,
  Layers,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { apiFetch } from "../api";
import type { AppSettings, Subject, Topic } from "../types";
import { StarterStudyGuide } from "./StarterKit";

interface Citation {
  filename: string;
  page_num: number;
  rel_path?: string;
  score?: number;
}

interface VerificationInfo {
  supported_claims?: number;
  flagged_claims?: Array<{ claim: string; support_ratio: number; reason: string }>;
  invalid_citations?: string[];
  all_grounded?: boolean;
  source_count?: number;
}

interface TutorResponse {
  answer: string;
  citations: Citation[];
  verification: VerificationInfo;
  provider: string;
  model: string;
  embed_model?: string;
  fallback_used: boolean;
  fallback_reason: string | null;
  not_covered: boolean;
}

interface HardwareInfo {
  os: string;
  ram_gb: number;
  available_ram_gb: number;
  cpu_cores: number;
  gpus: Array<{ name: string; vram_gb: number; dedicated: boolean }>;
  recommendation: {
    recommended_chat_model: string;
    alternative_chat_model: string;
    fast_chat_model?: string;
    recommended_embed_model: string;
    recommended_num_ctx?: number;
    tier: string;
    reason: string;
  };
  ollama: {
    base_url: string;
    cli_installed: boolean;
    running: boolean;
    pulled_models: string[];
  };
  gemini_configured: boolean;
  gemini_model: string;
  kimi_configured?: boolean;
  kimi_model?: string;
}

interface FlashcardItem {
  id: number;
  subject_id: number;
  subject_short?: string;
  front: string;
  back: string;
  source_file: string | null;
  source_page: number | null;
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  due_date: string;
}

interface WeakTopicItem {
  topic_id: number;
  subject_short: string;
  exam_date: string;
  unit: string;
  name: string;
  status: string;
  best_quiz_score: number | null;
  missed_blocks: number;
  reasons: string[];
}

interface QuizQuestion {
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  citation?: string;
}

interface QuizResult {
  score_pct: number;
  promoted_to_mastered: boolean;
  breakdown: Array<{ is_correct: boolean; correct_index: number; explanation: string; citation: string }>;
}

type TutorTab =
  | "chat"
  | "explain"
  | "exam_answer"
  | "quiz"
  | "flashcards"
  | "mock"
  | "weak"
  | "sheet";

interface TutorViewProps {
  subjects: Subject[];
  topics: Topic[];
  settings: AppSettings;
  onSwitchProvider: (provider: "auto" | "gemini" | "kimi" | "ollama") => Promise<void>;
  onOpenMaterials?: () => void;
  onToast: (msg: string, kind?: "info" | "success" | "error") => void;
  onDataChanged: () => Promise<void>;
}

const VerificationBox: React.FC<{ v?: VerificationInfo; citations?: Citation[]; fallback?: string | null; provider?: string }> = ({
  v,
  citations,
  fallback,
  provider,
}) => (
  <div className="stack-sm" style={{ marginTop: 10 }}>
    <div className="row" style={{ gap: 6 }}>
      {provider && <span className="pill pill-accent">{provider}</span>}
      {fallback && <span className="pill pill-warning">Fallback: {fallback}</span>}
      {v && v.source_count !== undefined && v.source_count > 0 && (
        <span className={`pill ${v.all_grounded ? "pill-success" : "pill-warning"}`}>
          {v.all_grounded
            ? `Source check: ${v.supported_claims ?? 0} claim(s) supported, 0 flagged`
            : `${v.flagged_claims?.length ?? 0} claim(s) flagged, ${v.invalid_citations?.length ?? 0} bad citation(s)`}
        </span>
      )}
    </div>
    {v && ((v.flagged_claims?.length ?? 0) > 0 || (v.invalid_citations?.length ?? 0) > 0) && (
      <div className="banner banner-warning" style={{ fontSize: 12 }}>
        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
        <div className="stack-sm">
          {v.invalid_citations && v.invalid_citations.length > 0 && (
            <div>
              <strong>Unmatched citations:</strong> {v.invalid_citations.join(", ")}
            </div>
          )}
          {v.flagged_claims?.map((fc, i) => (
            <div key={i}>
              <strong>Flagged claim ({fc.support_ratio}):</strong> “{fc.claim}” — {fc.reason}
            </div>
          ))}
        </div>
      </div>
    )}
    {citations && citations.length > 0 && (
      <div className="row" style={{ gap: 5 }}>
        <span className="small dim">Sources:</span>
        {citations.map((c, idx) => (
          <span key={idx} className="pill pill-muted mono" style={{ fontSize: 11 }}>
            {c.filename} p.{c.page_num}
          </span>
        ))}
      </div>
    )}
  </div>
);

export const TutorView: React.FC<TutorViewProps> = ({
  subjects,
  topics,
  settings,
  onSwitchProvider,
  onOpenMaterials,
  onToast,
  onDataChanged,
}) => {
  const [subjectId, setSubjectId] = React.useState<number>(subjects[0]?.id ?? 1);
  const [subTab, setSubTab] = React.useState<TutorTab>("chat");
  const [hardware, setHardware] = React.useState<HardwareInfo | null>(null);
  const [ragStats, setRagStats] = React.useState<{ total_chunks: number; by_subject: Array<{ subject_id: number; chunks: number; embed_model: string }> } | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Chat state
  const [chatInput, setChatInput] = React.useState("");
  const [messages, setMessages] = React.useState<
    Array<{ id: number; role: "user" | "assistant"; content: string; citations: Citation[]; verification: VerificationInfo; provider_used?: string; fallback_used?: boolean }>
  >([]);

  // Explain / Exam / Sheet
  const [promptText, setPromptText] = React.useState("");
  const [marks, setMarks] = React.useState<2 | 5 | 10>(5);
  const [lastResult, setLastResult] = React.useState<TutorResponse | null>(null);

  // Quiz
  const [quizTopic, setQuizTopic] = React.useState("core concepts");
  const [quizQuestions, setQuizQuestions] = React.useState<QuizQuestion[]>([]);
  const [quizAnswers, setQuizAnswers] = React.useState<Record<number, number>>({});
  const [quizTopicLink, setQuizTopicLink] = React.useState<string>("");
  const [quizResult, setQuizResult] = React.useState<QuizResult | null>(null);

  // Flashcards
  const [cards, setCards] = React.useState<FlashcardItem[]>([]);
  const [flippedId, setFlippedId] = React.useState<number | null>(null);
  const [fcQuery, setFcQuery] = React.useState("key definitions and algorithms");

  // Mock test
  const [mockPaper, setMockPaper] = React.useState<{ title?: string; total_marks?: number; sections?: Array<{ part: string; questions: Array<{ q: string; marks: number; model_answer_outline: string; citation?: string }> }> } | null>(null);
  const [mockProvider, setMockProvider] = React.useState<string>("");

  // Weak topics
  const [weakTopics, setWeakTopics] = React.useState<WeakTopicItem[]>([]);

  const subjTopics = topics.filter((t) => t.subject_id === subjectId);
  const subjChunks = ragStats?.by_subject.find((r) => r.subject_id === subjectId);

  React.useEffect(() => {
    apiFetch<HardwareInfo>("/api/tutor/hardware").then(setHardware).catch(() => {});
  }, []);

  const loadMeta = React.useCallback(async () => {
    try {
      const [st, hist, fc, wt] = await Promise.all([
        apiFetch<{ total_chunks: number; by_subject: Array<{ subject_id: number; chunks: number; embed_model: string }> }>("/api/tutor/index/stats"),
        apiFetch<typeof messages>(`/api/tutor/messages?subject_id=${subjectId}`),
        apiFetch<FlashcardItem[]>(`/api/tutor/flashcards?subject_id=${subjectId}`),
        apiFetch<{ weak_topics: WeakTopicItem[] }>(`/api/tutor/weak-topics?subject_id=${subjectId}`),
      ]);
      setRagStats(st);
      setMessages(hist);
      setCards(fc);
      setWeakTopics(wt.weak_topics);
    } catch {
      // handled silently on first load
    }
  }, [subjectId]);

  React.useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  const handleRunQuery = async (mode: "chat" | "explain_simply" | "exam_answer" | "formula_sheet", queryStr: string) => {
    if (!queryStr.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<TutorResponse>("/api/tutor/ask", {
        method: "POST",
        body: JSON.stringify({
          subject_id: subjectId,
          query: queryStr.trim(),
          mode,
          marks: mode === "exam_answer" ? marks : undefined,
        }),
      });
      setLastResult(res);
      if (mode === "chat") {
        setChatInput("");
        await loadMeta();
      }
      if (res.fallback_used && res.fallback_reason) {
        onToast(res.fallback_reason, "info");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Tutor request failed", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Bot size={18} /> AI Tutor (Gemini / Kimi K3.1 Pro / Offline Ollama)
            </h3>
            <p className="small muted" style={{ margin: "3px 0 0" }}>
              Grounded strictly in your indexed materials with <span className="mono">[file p.N]</span> citations &amp; claim verification.
            </p>
          </div>
          <div className="row">
            <select
              className="select"
              value={settings.llm_provider}
              onChange={(e) => onSwitchProvider(e.target.value as "auto" | "gemini" | "kimi" | "ollama")}
              title="Switch LLM backend"
            >
              <option value="auto">Auto (Gemini → Kimi → Ollama fallback)</option>
              <option value="gemini">Gemini API (online)</option>
              <option value="kimi">Kimi K3.1 Pro API (online)</option>
              <option value="ollama">Ollama (offline local)</option>
            </select>
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiFetch<{ chunks_indexed: number; embed_model: string }>(
                    `/api/tutor/index?subject_id=${subjectId}`,
                    { method: "POST" }
                  );
                  onToast(`Indexed ${res.chunks_indexed} chunk(s) using ${res.embed_model}.`, "success");
                  await loadMeta();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Index failed", "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <RefreshCw size={13} /> Rebuild Index
            </button>
          </div>
        </div>

        <div className="row" style={{ gap: 6, marginBottom: 10 }}>
          {subjects.map((s) => (
            <button
              key={s.id}
              className={`btn btn-sm ${s.id === subjectId ? "btn-primary" : ""}`}
              onClick={() => {
                setSubjectId(s.id);
                setLastResult(null);
                setQuizQuestions([]);
                setQuizResult(null);
                setMockPaper(null);
              }}
            >
              {s.short_name}
            </button>
          ))}
        </div>

        {hardware && (
          <div className="row between small muted" style={{ paddingTop: 8, borderTop: "1px solid var(--border)" }}>
            <span className="row" style={{ gap: 6 }}>
              <Cpu size={14} />
              <span>
                {hardware.ram_gb} GB RAM · {hardware.gpus[0]?.name ?? "Integrated/CPU"} · Recommended:{" "}
                <strong className="mono">{hardware.recommendation.recommended_chat_model}</strong> +{" "}
                <strong className="mono">{hardware.recommendation.recommended_embed_model}</strong>
              </span>
            </span>
            <span className="row" style={{ gap: 6 }}>
              <span className={`pill ${hardware.gemini_configured ? "pill-success" : "pill-muted"}`}>
                Gemini key: {hardware.gemini_configured ? "set" : "unset"}
              </span>
              <span className={`pill ${hardware.kimi_configured ? "pill-success" : "pill-muted"}`}>
                Kimi key: {hardware.kimi_configured ? "set" : "unset"}
              </span>
              <span className={`pill ${hardware.ollama.running ? "pill-success" : "pill-warning"}`}>
                Ollama: {hardware.ollama.running ? "running" : "not running"}
              </span>
              <span className="pill pill-info mono">
                {subjChunks?.chunks ?? 0} chunks ({subjChunks?.embed_model ?? "none"})
              </span>
            </span>
          </div>
        )}
      </div>

      <div className="subtab-bar">
        {(
          [
            ["chat", "Chat", <Bot size={14} />],
            ["explain", "Explain", <Sparkles size={14} />],
            ["exam_answer", "2/5/10-Mark", <FileText size={14} />],
            ["quiz", "Quiz (≥80%)", <CheckCircle2 size={14} />],
            ["flashcards", "Flashcards", <Layers size={14} />],
            ["mock", "Mock Test", <BookOpen size={14} />],
            ["weak", "Weak Topics", <AlertTriangle size={14} />],
            ["sheet", "Formula Sheet", <FileText size={14} />],
          ] as Array<[TutorTab, string, React.ReactNode]>
        ).map(([id, label, icon]) => (
          <button
            key={id}
            className={`subtab-btn ${subTab === id ? "active" : ""}`}
            onClick={() => setSubTab(id)}
          >
            {icon} {label}
          </button>
        ))}
      </div>

      {subTab === "chat" && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Chat with Your Notes</h3>
            <button
              className="btn btn-sm"
              onClick={async () => {
                await apiFetch(`/api/tutor/messages?subject_id=${subjectId}`, { method: "DELETE" });
                setMessages([]);
              }}
            >
              <Trash2 size={13} /> Clear
            </button>
          </div>
          <div className="stack" style={{ maxHeight: 420, overflowY: "auto", marginBottom: 14 }}>
            {messages.map((m) => (
              <div
                key={m.id}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: m.role === "user" ? "var(--accent-soft)" : "var(--bg-elev)",
                  border: "1px solid var(--border)",
                  alignSelf: m.role === "user" ? "flex-end" : "stretch",
                  maxWidth: m.role === "user" ? "80%" : "100%",
                }}
              >
                <div className="small dim" style={{ marginBottom: 4 }}>
                  {m.role === "user" ? "You" : "Lumora"}
                </div>
                <div style={{ whiteSpace: "pre-wrap", fontSize: 13.5, lineHeight: 1.55 }}>{m.content}</div>
                {m.role === "assistant" && (
                  <VerificationBox
                    v={m.verification}
                    citations={m.citations}
                    provider={m.provider_used}
                    fallback={m.fallback_used ? "local Ollama fallback" : null}
                  />
                )}
              </div>
            ))}
            {messages.length === 0 && (
              (subjChunks?.chunks ?? 0) === 0 ? (
                <StarterStudyGuide compact onOpenMaterials={onOpenMaterials} />
              ) : (
                <p className="muted small">
                  Ask anything about this subject. If your materials do not cover it, Lumora says so instead of guessing.
                </p>
              )
            )}
          </div>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="Ask a question grounded in your notes…"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) handleRunQuery("chat", chatInput);
              }}
            />
            <button
              className="btn btn-primary"
              disabled={busy || !chatInput.trim()}
              onClick={() => handleRunQuery("chat", chatInput)}
            >
              <Send size={14} /> {busy ? "Thinking…" : "Ask"}
            </button>
          </div>
        </div>
      )}

      {(subTab === "explain" || subTab === "exam_answer" || subTab === "sheet") && (
        <div className="card stack">
          <div className="row">
            {subTab === "exam_answer" && (
              <div className="row" style={{ gap: 6 }}>
                {([2, 5, 10] as const).map((m) => (
                  <button
                    key={m}
                    className={`btn btn-sm ${marks === m ? "btn-primary" : ""}`}
                    onClick={() => setMarks(m)}
                  >
                    {m} Marks
                  </button>
                ))}
              </div>
            )}
            <input
              className="input"
              style={{ flex: 1, minWidth: 220 }}
              placeholder={
                subTab === "explain"
                  ? "Concept to explain simply (e.g., Dijkstra vs Bellman-Ford)…"
                  : subTab === "exam_answer"
                  ? "Exam question (e.g., Explain LR(1) parsing with steps)…"
                  : "Unit or topic focus (e.g., Unit 1-5 formulas & algorithms)…"
              }
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
            />
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                handleRunQuery(
                  subTab === "explain" ? "explain_simply" : subTab === "exam_answer" ? "exam_answer" : "formula_sheet",
                  promptText.trim() || (subTab === "sheet" ? "all key formulas definitions algorithms complexity" : "")
                )
              }
            >
              {busy ? "Generating…" : "Generate"}
            </button>
          </div>
          {lastResult && (
            <div style={{ padding: 14, borderRadius: 10, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
              <div style={{ whiteSpace: "pre-wrap", fontSize: 13.5, lineHeight: 1.6 }}>{lastResult.answer}</div>
              <VerificationBox
                v={lastResult.verification}
                citations={lastResult.citations}
                provider={`${lastResult.provider}:${lastResult.model}`}
                fallback={lastResult.fallback_reason}
              />
            </div>
          )}
        </div>
      )}

      {subTab === "quiz" && (
        <div className="card stack">
          <div className="row">
            <input
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              placeholder="Topic focus for quiz…"
              value={quizTopic}
              onChange={(e) => setQuizTopic(e.target.value)}
            />
            <select className="select" value={quizTopicLink} onChange={(e) => setQuizTopicLink(e.target.value)}>
              <option value="">Link result to topic (optional)…</option>
              {subjTopics.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setQuizResult(null);
                setQuizAnswers({});
                try {
                  const res = await apiFetch<{ questions: QuizQuestion[]; fallback_reason?: string | null }>(
                    "/api/tutor/quiz/generate",
                    {
                      method: "POST",
                      body: JSON.stringify({ subject_id: subjectId, topic_query: quizTopic, num_questions: 5 }),
                    }
                  );
                  setQuizQuestions(res.questions);
                  if (res.fallback_reason) onToast(res.fallback_reason, "info");
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Quiz generation failed", "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Generating…" : "Generate 5-Q Quiz"}
            </button>
          </div>

          {quizQuestions.map((q, qi) => (
            <div key={qi} style={{ padding: 12, borderRadius: 10, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
              <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 8 }}>
                {qi + 1}. {q.question}{" "}
                {q.citation && <span className="pill pill-muted mono" style={{ fontSize: 10.5 }}>{q.citation}</span>}
              </div>
              <div className="stack-sm">
                {q.options.map((opt, oi) => (
                  <label key={oi} className="row small" style={{ cursor: "pointer" }}>
                    <input
                      type="radio"
                      name={`quiz_${qi}`}
                      checked={quizAnswers[qi] === oi}
                      onChange={() => setQuizAnswers((prev) => ({ ...prev, [qi]: oi }))}
                    />
                    <span>{opt}</span>
                  </label>
                ))}
              </div>
              {quizResult?.breakdown?.[qi] && (
                <div className="small" style={{ marginTop: 8, color: quizResult.breakdown[qi].is_correct ? "var(--success)" : "var(--danger)" }}>
                  {quizResult.breakdown[qi].is_correct ? "Correct!" : `Wrong (correct option #${quizResult.breakdown[qi].correct_index + 1})`} — {quizResult.breakdown[qi].explanation}
                </div>
              )}
            </div>
          ))}

          {quizQuestions.length > 0 && !quizResult && (
            <button
              className="btn btn-success"
              onClick={async () => {
                const selected = quizQuestions.map((_, i) => quizAnswers[i] ?? -1);
                const res = await apiFetch<QuizResult>("/api/tutor/quiz/submit", {
                  method: "POST",
                  body: JSON.stringify({
                    subject_id: subjectId,
                    topic_id: quizTopicLink ? Number(quizTopicLink) : null,
                    questions: quizQuestions,
                    selected_indices: selected,
                  }),
                });
                setQuizResult(res);
                onToast(
                  res.promoted_to_mastered
                    ? `Scored ${res.score_pct}% — topic mastered!`
                    : `Scored ${res.score_pct}% (≥80% required for Mastered).`,
                  res.promoted_to_mastered ? "success" : "info"
                );
                await onDataChanged();
              }}
            >
              Submit Quiz
            </button>
          )}
          {quizResult && (
            <div className={`banner ${quizResult.score_pct >= 80 ? "banner-success" : "banner-warning"}`}>
              Measured quiz score: <strong>{quizResult.score_pct}%</strong>
              {quizResult.promoted_to_mastered ? " — linked topic promoted to Mastered!" : " — keep revising to reach 80%."}
            </div>
          )}
        </div>
      )}

      {subTab === "flashcards" && (
        <div className="card stack">
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              value={fcQuery}
              onChange={(e) => setFcQuery(e.target.value)}
              placeholder="Topic for flashcards…"
            />
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiFetch<{ created: FlashcardItem[] }>("/api/tutor/flashcards/generate", {
                    method: "POST",
                    body: JSON.stringify({ subject_id: subjectId, topic_query: fcQuery, count: 5 }),
                  });
                  onToast(`Created ${res.created.length} SM-2 flashcard(s).`, "success");
                  await loadMeta();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Flashcard generation failed", "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Generate 5 Flashcards
            </button>
          </div>
          <div className="grid-equal-2">
            {cards.map((c) => {
              const flipped = flippedId === c.id;
              return (
                <div
                  key={c.id}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: "var(--bg-elev)",
                    border: "1px solid var(--border-strong)",
                    cursor: "pointer",
                  }}
                  onClick={() => setFlippedId(flipped ? null : c.id)}
                >
                  <div className="row between small dim" style={{ marginBottom: 8 }}>
                    <span>Due: <span className="mono">{c.due_date}</span> · EF {c.ease_factor}</span>
                    {c.source_file && <span className="mono">{c.source_file} p.{c.source_page}</span>}
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 8 }}>
                    {flipped ? "Answer:" : "Question:"}
                  </div>
                  <div style={{ fontSize: 13.5, lineHeight: 1.5, marginBottom: 12 }}>
                    {flipped ? c.back : c.front}
                  </div>
                  <div className="row" onClick={(e) => e.stopPropagation()}>
                    {[
                      [1, "Again", "btn-danger"],
                      [3, "Hard", ""],
                      [4, "Good", "btn-primary"],
                      [5, "Easy", "btn-success"],
                    ].map(([q, lbl, cls]) => (
                      <button
                        key={String(q)}
                        className={`btn btn-sm ${cls}`}
                        onClick={async () => {
                          await apiFetch(`/api/tutor/flashcards/${c.id}/review`, {
                            method: "POST",
                            body: JSON.stringify({ quality: Number(q) }),
                          });
                          setFlippedId(null);
                          await loadMeta();
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {cards.length === 0 && (
              <p className="muted small">No flashcards yet for this subject. Generate a set grounded in your notes above.</p>
            )}
          </div>
        </div>
      )}

      {subTab === "mock" && (
        <div className="card stack">
          <div className="row between">
            <span className="small muted">Generates a mixed 2 / 5 / 10-mark mock test paper from your subject materials.</span>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiFetch<{ paper: typeof mockPaper; provider: string; model: string }>(
                    `/api/tutor/mock-test?subject_id=${subjectId}`,
                    { method: "POST" }
                  );
                  setMockPaper(res.paper);
                  setMockProvider(`${res.provider}:${res.model}`);
                } catch (err) {
                  onToast(err instanceof Error ? err.message : "Mock test failed", "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Generating…" : "Generate Mock Paper"}
            </button>
          </div>
          {mockPaper && (
            <div className="stack">
              <div className="row between">
                <h4 style={{ margin: 0 }}>{mockPaper.title ?? "Mock Test Paper"} ({mockPaper.total_marks ?? "?"} marks)</h4>
                <span className="pill pill-accent">{mockProvider}</span>
              </div>
              {mockPaper.sections?.map((sec, si) => (
                <div key={si} className="stack-sm">
                  <strong className="small">{sec.part}</strong>
                  {sec.questions.map((q, qi) => (
                    <div key={qi} style={{ padding: 10, borderRadius: 8, background: "var(--bg-elev)", border: "1px solid var(--border)" }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {q.q} <span className="pill pill-muted">{q.marks}m</span>
                      </div>
                      <details className="small muted" style={{ marginTop: 6 }}>
                        <summary style={{ cursor: "pointer" }}>Show outline &amp; citation</summary>
                        <div style={{ marginTop: 4 }}>{q.model_answer_outline}</div>
                        {q.citation && <div className="mono dim">Source: {q.citation}</div>}
                      </details>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "weak" && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Weak-Topic Report (Measured Only)</h3>
            <span className="small muted">{weakTopics.length} flagged topic(s)</span>
          </div>
          <div className="stack-sm">
            {weakTopics.map((wt) => (
              <div key={wt.topic_id} className="block-item missed">
                <div>
                  <div className="row" style={{ gap: 6 }}>
                    <strong>{wt.name}</strong>
                    <span className="pill pill-muted">{wt.unit}</span>
                    {wt.best_quiz_score !== null && (
                      <span className="pill pill-danger mono">Quiz: {wt.best_quiz_score}%</span>
                    )}
                  </div>
                  <div className="small muted" style={{ marginTop: 3 }}>
                    {wt.reasons.join(" · ")}
                  </div>
                </div>
                <span className="mono small dim">Exam {wt.exam_date}</span>
              </div>
            ))}
            {weakTopics.length === 0 && (
              <p className="muted small">No weak topics flagged yet (either no topics are loaded or all topics are mastered with no missed blocks).</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
