import React from "react";
import { AlertTriangle, FileText, FolderOpen, Link2, Plus, RefreshCw, Trash2, CheckCircle2, Upload } from "lucide-react";
import { apiFetch, apiUploadFiles } from "../api";
import type { MaterialItem, Subject, TaskStatus, Topic } from "../types";
import { StarterStudyGuide } from "./StarterKit";

interface ImportResultSummary {
  subject: Subject;
  saved_files?: string[];
  downloaded_files?: string[];
  skipped_files?: string[];
  failed_files?: string[];
  note?: string | null;
  totals: { files: number; pages: number; ocr_files: number; text_chars: number };
  scan: { topics_added: number; message: string };
  rag_index: { chunks_indexed: number; embed_model: string };
  replan: { summary: string; overload?: { overloaded: boolean; unplaced_blocks: number; deficit_hours: number } } | null;
}

interface MaterialsViewProps {
  subjects: Subject[];
  selectedSubjectId: number;
  onSelectSubject: (id: number) => void;
  topics: Topic[];
  materials: MaterialItem[];
  missingSubjects: string[];
  materialsDir: string;
  scanning: boolean;
  onScan: (subjectId?: number) => Promise<void>;
  onLoadStarter?: (subjectId: number) => Promise<void>;
  loadingStarter?: boolean;
  onCreateTopic: (payload: {
    subject_id: number;
    name: string;
    unit: string;
    size_blocks: number;
    priority: number;
  }) => Promise<void>;
  onUpdateTopic: (id: number, updates: Partial<Topic>) => Promise<void>;
  onDeleteTopic: (id: number) => Promise<void>;
  onRecordQuizScore: (payload: {
    subject_id: number;
    topic_id: number;
    correct_count: number;
    total_count: number;
  }) => Promise<void>;
  onDataChanged: () => Promise<void>;
  onToast: (msg: string, kind?: "info" | "success" | "error") => void;
}

export const MaterialsView: React.FC<MaterialsViewProps> = ({
  subjects,
  selectedSubjectId,
  onSelectSubject,
  topics,
  materials,
  missingSubjects,
  materialsDir,
  scanning,
  onScan,
  onLoadStarter,
  loadingStarter,
  onCreateTopic,
  onUpdateTopic,
  onDeleteTopic,
  onRecordQuizScore,
  onDataChanged,
  onToast,
}) => {
  const [newName, setNewName] = React.useState("");
  const [newUnit, setNewUnit] = React.useState("Unit 1");
  const [newSize, setNewSize] = React.useState("1");
  const [quizCorrect, setQuizCorrect] = React.useState("4");
  const [quizTotal, setQuizTotal] = React.useState("5");
  const [quizTopicId, setQuizTopicId] = React.useState<string>("");

  // Universal Importer state (Files/ZIP OR any Google Drive link)
  const [importMode, setImportMode] = React.useState<"upload" | "drive">("upload");
  const [targetMode, setTargetMode] = React.useState<"existing" | "new">("existing");
  const [targetSubjectId, setTargetSubjectId] = React.useState<number>(selectedSubjectId);
  const [newSubjName, setNewSubjName] = React.useState("");
  const [newSubjShort, setNewSubjShort] = React.useState("");
  const [newSubjExamDate, setNewSubjExamDate] = React.useState("2027-01-30");
  const [driveUrl, setDriveUrl] = React.useState("");
  const [autoPlan, setAutoPlan] = React.useState(true);
  const [enableOcr, setEnableOcr] = React.useState(true);
  const [dragActive, setDragActive] = React.useState(false);
  const [selectedFiles, setSelectedFiles] = React.useState<File[]>([]);
  const [importing, setImporting] = React.useState(false);
  const [lastImport, setLastImport] = React.useState<ImportResultSummary | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setTargetSubjectId(selectedSubjectId);
  }, [selectedSubjectId]);

  const activeSubject = subjects.find((s) => s.id === selectedSubjectId) ?? subjects[0];
  const subjTopics = topics.filter((t) => t.subject_id === activeSubject?.id);
  const subjMats = materials.filter((m) => m.subject_id === activeSubject?.id);

  const runUpload = async () => {
    if (selectedFiles.length === 0) {
      onToast("Choose one or more PDF, PPTX, DOCX, image, text, or ZIP files first.", "error");
      return;
    }
    if (targetMode === "new" && !newSubjName.trim()) {
      onToast("Enter a name for the new subject.", "error");
      return;
    }
    setImporting(true);
    setLastImport(null);
    try {
      const fd = new FormData();
      for (const f of selectedFiles) fd.append("files", f);
      if (targetMode === "existing") {
        fd.append("subject_id", String(targetSubjectId));
      } else {
        fd.append("new_subject_name", newSubjName.trim());
        if (newSubjShort.trim()) fd.append("new_short_name", newSubjShort.trim());
        fd.append("new_exam_date", newSubjExamDate);
      }
      fd.append("enable_ocr", String(enableOcr));
      fd.append("auto_plan", String(autoPlan));

      const data = (await apiUploadFiles(fd)) as ImportResultSummary;

      setLastImport(data);
      setSelectedFiles([]);
      if (targetMode === "new") {
        setNewSubjName("");
        setNewSubjShort("");
        setTargetMode("existing");
      }
      onSelectSubject(data.subject.id);
      await onDataChanged();
      onToast(
        `Analysed ${data.saved_files?.length ?? 0} uploaded file(s) for ${data.subject.short_name}: ${data.scan.topics_added} topic(s) added${autoPlan ? " & plan updated" : ""}.`,
        data.replan?.overload?.overloaded ? "info" : "success"
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Upload failed", "error");
    } finally {
      setImporting(false);
    }
  };

  const runDriveImport = async () => {
    if (!driveUrl.trim()) {
      onToast("Paste a Google Drive folder or file link.", "error");
      return;
    }
    if (targetMode === "new" && !newSubjName.trim()) {
      onToast("Enter a name for the new subject.", "error");
      return;
    }
    setImporting(true);
    setLastImport(null);
    try {
      const body: Record<string, unknown> = {
        url: driveUrl.trim(),
        enable_ocr: enableOcr,
        auto_plan: autoPlan,
      };
      if (targetMode === "existing") {
        body.subject_id = targetSubjectId;
      } else {
        body.new_subject_name = newSubjName.trim();
        if (newSubjShort.trim()) body.new_short_name = newSubjShort.trim();
        body.new_exam_date = newSubjExamDate;
      }
      const data = await apiFetch<ImportResultSummary>("/api/materials/import-drive", {
        method: "POST",
        body: JSON.stringify(body),
      });

      setLastImport(data);
      setDriveUrl("");
      if (targetMode === "new") {
        setNewSubjName("");
        setNewSubjShort("");
        setTargetMode("existing");
      }
      onSelectSubject(data.subject.id);
      await onDataChanged();
      onToast(
        `Imported ${data.downloaded_files?.length ?? 0} file(s) from Drive into ${data.subject.short_name}.`,
        data.replan?.overload?.overloaded ? "info" : "success"
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Drive import failed", "error");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 18 }}>
      {/* Universal Importer: Anyone can upload PDF/PPTX/DOCX/Images/ZIP or paste any Google Drive link */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Upload size={17} /> Import Any Study Materials — Analyse &amp; Auto-Plan
            </h3>
            <p className="small muted" style={{ margin: "3px 0 0" }}>
              Upload PDF, PPTX, DOCX, Images (OCR), TXT/code, or ZIP bundles — or paste any Google Drive folder/file link. Add to an existing subject or create a new one.
            </p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              className={`btn btn-sm ${importMode === "upload" ? "btn-primary" : ""}`}
              onClick={() => setImportMode("upload")}
            >
              <Upload size={13} /> Upload Files / ZIP
            </button>
            <button
              className={`btn btn-sm ${importMode === "drive" ? "btn-primary" : ""}`}
              onClick={() => setImportMode("drive")}
            >
              <Link2 size={13} /> Paste Drive Link
            </button>
          </div>
        </div>

        <div className="row" style={{ marginBottom: 12, gap: 10 }}>
          <select
            className="select"
            value={targetMode}
            onChange={(e) => setTargetMode(e.target.value as "existing" | "new")}
          >
            <option value="existing">Add to existing subject</option>
            <option value="new">+ Create new subject</option>
          </select>

          {targetMode === "existing" ? (
            <select
              className="select"
              value={targetSubjectId}
              onChange={(e) => setTargetSubjectId(Number(e.target.value))}
            >
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.short_name} — {s.name} (Exam {s.exam_date})
                </option>
              ))}
            </select>
          ) : (
            <>
              <input
                className="input"
                placeholder="New subject name (e.g., Operating Systems)"
                value={newSubjName}
                onChange={(e) => setNewSubjName(e.target.value)}
                style={{ minWidth: 210, flex: 1 }}
              />
              <input
                className="input"
                placeholder="Short (OS)"
                value={newSubjShort}
                onChange={(e) => setNewSubjShort(e.target.value)}
                style={{ width: 90 }}
              />
              <input
                className="input mono"
                type="date"
                value={newSubjExamDate}
                onChange={(e) => setNewSubjExamDate(e.target.value)}
                title="Exam date"
              />
            </>
          )}
        </div>

        {importMode === "upload" ? (
          <div
            key="upload-zone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const dropped = Array.from(e.dataTransfer.files);
              if (dropped.length > 0) setSelectedFiles((prev) => [...prev, ...dropped]);
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: `2px dashed ${dragActive ? "var(--accent)" : "var(--border-strong)"}`,
              borderRadius: 12,
              padding: "20px 16px",
              textAlign: "center",
              cursor: "pointer",
              background: dragActive ? "var(--accent-soft)" : "var(--bg-elev)",
              marginBottom: 12,
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg,.webp,.bmp,.txt,.md,.py,.c,.pl,.zip"
              style={{ display: "none" }}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                if (picked.length > 0) setSelectedFiles((prev) => [...prev, ...picked]);
                e.target.value = "";
              }}
            />
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              Drop PDF, PPTX, DOCX, Images, or ZIP here — or click to browse
            </div>
            <div className="small dim" style={{ marginTop: 4 }}>
              {selectedFiles.length > 0
                ? `${selectedFiles.length} file(s) queued: ${selectedFiles.map((f) => f.name).join(", ")}`
                : "Supports multi-file upload and safe ZIP extraction (~4.5 MB direct upload limit on cloud; use Drive link for larger files)."}
            </div>
          </div>
        ) : (
          <div key="drive-zone" className="row" style={{ marginBottom: 12 }}>
            <input
              key="drive-url-input"
              className="input"
              style={{ flex: 1, minWidth: 260 }}
              placeholder="Paste any Google Drive folder or file link (https://drive.google.com/drive/folders/... or /file/d/...)"
              value={driveUrl}
              onChange={(e) => setDriveUrl(e.target.value)}
            />
          </div>
        )}

        <div className="row between">
          <div className="row small muted" style={{ gap: 14 }}>
            <label className="row" style={{ gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={enableOcr} onChange={(e) => setEnableOcr(e.target.checked)} />
              Run OCR on scanned PDFs &amp; images
            </label>
            <label className="row" style={{ gap: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={autoPlan} onChange={(e) => setAutoPlan(e.target.checked)} />
              Auto-analyse &amp; update study plan (50/10 blocks)
            </label>
          </div>
          <div className="row">
            {importMode === "upload" && selectedFiles.length > 0 && (
              <button className="btn btn-sm" onClick={() => setSelectedFiles([])} disabled={importing}>
                Clear Queue
              </button>
            )}
            <button
              className="btn btn-primary"
              disabled={importing}
              onClick={importMode === "upload" ? runUpload : runDriveImport}
            >
              {importing
                ? "Analysing & Planning…"
                : importMode === "upload"
                ? "Upload, Analyse & Plan"
                : "Import Drive Link, Analyse & Plan"}
            </button>
          </div>
        </div>

        {lastImport && (
          <div className={`banner ${lastImport.replan?.overload?.overloaded ? "banner-warning" : "banner-success"}`} style={{ marginTop: 12 }}>
            <CheckCircle2 size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div className="small" style={{ flex: 1 }}>
              <strong>Analysis complete for {lastImport.subject.name}:</strong>{" "}
              {lastImport.totals.files} file(s) ({lastImport.totals.pages} page(s)/slide(s), {lastImport.totals.ocr_files} OCR) ·{" "}
              <strong>{lastImport.scan.topics_added}</strong> new grounded topic(s) extracted ·{" "}
              <strong>{lastImport.rag_index.chunks_indexed}</strong> RAG chunk(s) indexed ({lastImport.rag_index.embed_model}).
              {lastImport.note && (
                <div style={{ marginTop: 4 }}>
                  <strong>Note:</strong> {lastImport.note}
                </div>
              )}
              {lastImport.failed_files && lastImport.failed_files.length > 0 && (
                <div style={{ marginTop: 4 }}>
                  <strong>Could not fetch ({lastImport.failed_files.length}):</strong>{" "}
                  {lastImport.failed_files.slice(0, 4).join(", ")}
                </div>
              )}
              {lastImport.replan && (
                <div style={{ marginTop: 4 }}>
                  <strong>Timetable updated:</strong> {lastImport.replan.summary}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {subjMats.length === 0 && (
        <StarterStudyGuide
          onLoadStarter={onLoadStarter && activeSubject ? () => onLoadStarter(activeSubject.id) : undefined}
          loadingStarter={loadingStarter}
        />
      )}

      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <FolderOpen size={17} /> Study Materials &amp; Syllabus Topics
            </h3>
            <p className="small muted" style={{ margin: "3px 0 0" }}>
              Source folder: <span className="mono">{materialsDir}</span> · Supports PDF, PPTX, DOCX, Images (OCR)
            </p>
          </div>
          <div className="row">
            <button className="btn" onClick={() => onScan(activeSubject?.id)} disabled={scanning}>
              <RefreshCw size={14} /> {scanning ? "Scanning…" : `Scan ${activeSubject?.short_name ?? ""}`}
            </button>
            <button className="btn btn-primary" onClick={() => onScan(undefined)} disabled={scanning}>
              <RefreshCw size={14} /> {scanning ? "Scanning…" : "Scan All Subjects"}
            </button>
          </div>
        </div>

        <div className="row" style={{ gap: 6 }}>
          {subjects.map((s) => (
            <button
              key={s.id}
              className={`btn btn-sm ${s.id === activeSubject?.id ? "btn-primary" : ""}`}
              onClick={() => onSelectSubject(s.id)}
            >
              {s.short_name}
              <span className="mono small" style={{ opacity: 0.8 }}>
                ({s.file_count ?? 0})
              </span>
            </button>
          ))}
        </div>
      </div>

      {missingSubjects.length > 0 && (
        <div className="banner banner-warning">
          <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>No indexed files yet for:</strong> {missingSubjects.join(", ")}. Lumora never invents syllabus topics.
          </span>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            Topics — {activeSubject?.name} ({subjTopics.length})
          </h3>
          <span className="small muted">
            “Mastered” requires quiz score ≥ 80%. Edit or delete freely.
          </span>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Unit</th>
                <th>Topic Name</th>
                <th>Size (blocks)</th>
                <th>Best Quiz</th>
                <th>State</th>
                <th>Source</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {subjTopics.map((t) => (
                <tr key={t.id}>
                  <td className="small muted">{t.unit}</td>
                  <td>
                    <input
                      className="input"
                      style={{ width: "100%", minWidth: 180 }}
                      defaultValue={t.name}
                      onBlur={(e) => {
                        const val = e.target.value.trim();
                        if (val && val !== t.name) onUpdateTopic(t.id, { name: val });
                      }}
                    />
                  </td>
                  <td>
                    <input
                      className="input mono"
                      type="number"
                      step="0.5"
                      min="0.25"
                      max="10"
                      style={{ width: 72 }}
                      defaultValue={t.size_blocks}
                      onBlur={(e) => {
                        const n = Number(e.target.value);
                        if (!Number.isNaN(n) && n >= 0.25 && n !== t.size_blocks) {
                          onUpdateTopic(t.id, { size_blocks: n });
                        }
                      }}
                    />
                  </td>
                  <td className="mono small">
                    {t.best_quiz_score !== null ? (
                      <span className={`pill ${t.best_quiz_score >= 80 ? "pill-success" : "pill-warning"}`}>
                        {t.best_quiz_score.toFixed(0)}%
                      </span>
                    ) : (
                      <span className="dim">—</span>
                    )}
                  </td>
                  <td>
                    <select
                      className="select"
                      value={t.status}
                      onChange={(e) => onUpdateTopic(t.id, { status: e.target.value as TaskStatus })}
                    >
                      <option value="not_started">Not started</option>
                      <option value="studying">Studying</option>
                      <option value="studied">Studied</option>
                      <option value="mastered">Mastered (≥80% quiz)</option>
                    </select>
                  </td>
                  <td className="small dim">
                    {t.source_file ? (
                      <span>
                        {t.source_file.split("/").pop()}
                        {t.source_page ? ` p.${t.source_page}` : ""}
                      </span>
                    ) : (
                      <span>Manual</span>
                    )}
                  </td>
                  <td>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => onDeleteTopic(t.id)}
                      title="Delete topic"
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              ))}
              {subjTopics.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted small">
                    No topics extracted yet. Place syllabus/notes inside{" "}
                    <code className="mono">./materials/{activeSubject?.folder_name}/</code> and click Scan, or add topics manually below.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "16px 0" }} />
        <div className="grid-equal-2">
          <div className="stack-sm">
            <h4 style={{ margin: 0, fontSize: 13 }}>Add Topic Manually</h4>
            <div className="row">
              <input
                className="input"
                style={{ width: 95 }}
                placeholder="Unit"
                value={newUnit}
                onChange={(e) => setNewUnit(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, minWidth: 160 }}
                placeholder="Topic name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                className="input mono"
                type="number"
                step="0.5"
                min="0.25"
                style={{ width: 65 }}
                value={newSize}
                onChange={(e) => setNewSize(e.target.value)}
                title="Size in 50m blocks"
              />
              <button
                className="btn btn-primary btn-sm"
                onClick={async () => {
                  if (!newName.trim() || !activeSubject) return;
                  await onCreateTopic({
                    subject_id: activeSubject.id,
                    name: newName.trim(),
                    unit: newUnit.trim() || "General",
                    size_blocks: Math.max(0.25, Number(newSize) || 1),
                    priority: 2,
                  });
                  setNewName("");
                }}
              >
                <Plus size={14} /> Add
              </button>
            </div>
          </div>

          <div className="stack-sm">
            <h4 style={{ margin: 0, fontSize: 13 }}>Record Practice / External Quiz Score</h4>
            <div className="row">
              <select
                className="select"
                style={{ flex: 1, minWidth: 140 }}
                value={quizTopicId}
                onChange={(e) => setQuizTopicId(e.target.value)}
              >
                <option value="">Select topic…</option>
                {subjTopics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <input
                className="input mono"
                type="number"
                min="0"
                style={{ width: 58 }}
                value={quizCorrect}
                onChange={(e) => setQuizCorrect(e.target.value)}
                title="Correct answers"
              />
              <span className="dim">/</span>
              <input
                className="input mono"
                type="number"
                min="1"
                style={{ width: 58 }}
                value={quizTotal}
                onChange={(e) => setQuizTotal(e.target.value)}
                title="Total questions"
              />
              <button
                className="btn btn-success btn-sm"
                onClick={async () => {
                  if (!quizTopicId || !activeSubject) return;
                  await onRecordQuizScore({
                    subject_id: activeSubject.id,
                    topic_id: Number(quizTopicId),
                    correct_count: Number(quizCorrect) || 0,
                    total_count: Math.max(1, Number(quizTotal) || 1),
                  });
                }}
              >
                <CheckCircle2 size={14} /> Save
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            <FileText size={16} /> Indexed Files — {activeSubject?.name} ({subjMats.length})
          </h3>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Path</th>
                <th>Type</th>
                <th>Pages/Slides</th>
                <th>Text Chars</th>
                <th>OCR</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {subjMats.map((m) => (
                <tr key={m.id}>
                  <td className="small mono">{m.rel_path}</td>
                  <td><span className="pill pill-muted">{m.file_type.toUpperCase()}</span></td>
                  <td className="mono">{m.page_count}</td>
                  <td className="mono">{m.extracted_text_len.toLocaleString()}</td>
                  <td>{m.ocr_used ? <span className="pill pill-info">OCR</span> : <span className="dim">—</span>}</td>
                  <td>
                    <span className={`pill ${m.status === "indexed" ? "pill-success" : m.status === "error" ? "pill-danger" : "pill-warning"}`}>
                      {m.status}
                    </span>
                    {m.error_message && <div className="small dim">{m.error_message}</div>}
                  </td>
                </tr>
              ))}
              {subjMats.length === 0 && (
                <tr>
                  <td colSpan={6} className="small muted">
                    No files indexed for {activeSubject?.name} yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
