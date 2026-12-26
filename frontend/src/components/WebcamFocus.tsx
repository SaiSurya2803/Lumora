import React from "react";
import { Camera, CameraOff, AlertTriangle, Save } from "lucide-react";
import { apiFetch } from "../api";
import type { Subject } from "../types";

export const WebcamFocus: React.FC<{
  subjects: Subject[];
  onToast: (msg: string, kind?: "info" | "success" | "error") => void;
}> = ({ subjects, onToast }) => {
  const [enabled, setEnabled] = React.useState(false); // STRICTLY OFF by default!
  const [subjectId, setSubjectId] = React.useState<number>(subjects[0]?.id ?? 1);
  const [statusMsg, setStatusMsg] = React.useState<string>("Off — camera is not active.");
  const [errorMsg, setErrorMsg] = React.useState<string>("");

  const [samples, setSamples] = React.useState(0);
  const [facePresent, setFacePresent] = React.useState(0);
  const [lookingAway, setLookingAway] = React.useState(0);
  const [eyesClosed, setEyesClosed] = React.useState(0);
  const [currentState, setCurrentState] = React.useState<string>("idle");
  const startMsRef = React.useRef<number>(0);

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const timerRef = React.useRef<number | null>(null);

  const stopCamera = React.useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setEnabled(false);
    setCurrentState("off");
    setStatusMsg("Off — camera stopped. No video was stored or uploaded.");
  }, []);

  React.useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const startCamera = async () => {
    setErrorMsg("");
    setSamples(0);
    setFacePresent(0);
    setLookingAway(0);
    setEyesClosed(0);
    setStatusMsg("Requesting local camera access…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setEnabled(true);
      startMsRef.current = Date.now();
      setStatusMsg("Loading MediaPipe Face Landmarker in-browser…");

      // Dynamically load MediaPipe Tasks Vision so it adds zero startup overhead while OFF
      const vision = await import("@mediapipe/tasks-vision");
      const fileset = await vision.FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
      );
      const landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        },
        outputFaceBlendshapes: true,
        runningMode: "VIDEO",
        numFaces: 1,
      });
      setStatusMsg("Active — processing locally in browser memory only. Nothing recorded or uploaded.");

      timerRef.current = window.setInterval(() => {
        const v = videoRef.current;
        if (!v || v.readyState < 2) return;
        const result = landmarker.detectForVideo(v, performance.now());
        setSamples((n) => n + 1);

        if (!result.faceLandmarks || result.faceLandmarks.length === 0) {
          setCurrentState("no face detected");
          return;
        }
        setFacePresent((n) => n + 1);
        const lm = result.faceLandmarks[0];
        // Rough yaw check: nose tip (1) horizontal position relative to left cheek (234) and right cheek (454)
        const nose = lm[1];
        const left = lm[234];
        const right = lm[454];
        const span = Math.max(0.01, Math.abs(right.x - left.x));
        const ratio = (nose.x - Math.min(left.x, right.x)) / span;
        const away = ratio < 0.25 || ratio > 0.75;

        // Eye blink blendshapes
        const cats = result.faceBlendshapes?.[0]?.categories ?? [];
        const blinkL = cats.find((c) => c.categoryName === "eyeBlinkLeft")?.score ?? 0;
        const blinkR = cats.find((c) => c.categoryName === "eyeBlinkRight")?.score ?? 0;
        const closed = blinkL > 0.55 && blinkR > 0.55;

        if (away) setLookingAway((n) => n + 1);
        if (closed) setEyesClosed((n) => n + 1);
        setCurrentState(closed ? "eyes closed" : away ? "looking away" : "face facing screen");
      }, 1000);
    } catch (err) {
      stopCamera();
      setErrorMsg(
        err instanceof Error
          ? `Could not start webcam focus estimate (${err.message}). Note: MediaPipe model loading requires internet the first time, or a permitted camera.`
          : "Camera or MediaPipe unavailable."
      );
    }
  };

  const engaged = Math.max(0, facePresent - lookingAway - eyesClosed);
  const estimatePct = samples > 0 ? Math.round((engaged / samples) * 100) : null;

  return (
    <div className="card stack">
      <div className="card-header">
        <div>
          <h3 className="card-title">
            {enabled ? <Camera size={17} color="var(--success)" /> : <CameraOff size={17} />}
            Optional Webcam Focus Estimate (MediaPipe · Local Only)
          </h3>
          <p className="small muted" style={{ margin: "3px 0 0" }}>{statusMsg}</p>
        </div>
        <div className="row">
          {enabled && (
            <span className="pill pill-success">
              ● CAM ON · Local Only · Not Recorded
            </span>
          )}
          <select className="select" value={subjectId} onChange={(e) => setSubjectId(Number(e.target.value))}>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.short_name}</option>
            ))}
          </select>
          <button
            className={`btn btn-sm ${enabled ? "btn-danger" : "btn-primary"}`}
            onClick={() => (enabled ? stopCamera() : startCamera())}
          >
            {enabled ? "Turn Off Camera" : "Enable Camera Estimate"}
          </button>
        </div>
      </div>

      <div className="banner banner-warning">
        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span className="small">
          <strong>Privacy &amp; Limitations:</strong> Off by default. No video or images are ever stored, logged, or uploaded — only aggregate counts if you click Save.
          This is a rough webcam presence/gaze estimate (affected by lighting, glasses, camera angle, and looking down at paper notes).
          <strong> It does NOT measure understanding, retention, or study quality.</strong>
        </span>
      </div>

      {errorMsg && <div className="banner banner-danger">{errorMsg}</div>}

      <div className="grid-equal-2" style={{ alignItems: "center" }}>
        <div style={{ background: "#000", borderRadius: 12, overflow: "hidden", minHeight: 180, display: "grid", placeItems: "center" }}>
          <video ref={videoRef} muted playsInline style={{ width: "100%", maxHeight: 240, display: enabled ? "block" : "none" }} />
          {!enabled && <span className="dim small">Camera is OFF</span>}
        </div>
        <div className="stack-sm">
          <div className="row between">
            <span className="small muted">Current signal:</span>
            <span className="pill pill-info">{currentState}</span>
          </div>
          <div className="row between">
            <span className="small muted">Presence/gaze estimate (NOT understanding):</span>
            <span className="mono" style={{ fontWeight: 700, fontSize: 18 }}>
              {estimatePct !== null ? `${estimatePct}%` : "—"}
            </span>
          </div>
          <div className="small dim mono">
            Samples: {samples} · Face present: {facePresent} · Looking away: {lookingAway} · Eyes closed: {eyesClosed}
          </div>
          <button
            className="btn btn-success btn-sm"
            disabled={samples === 0}
            onClick={async () => {
              const durSec = Math.max(samples, Math.round((Date.now() - startMsRef.current) / 1000));
              await apiFetch("/api/tracking/focus", {
                method: "POST",
                body: JSON.stringify({
                  subject_id: subjectId,
                  samples_total: samples,
                  face_present_samples: facePresent,
                  looking_away_samples: lookingAway,
                  eyes_closed_samples: eyesClosed,
                  duration_sec: durSec,
                }),
              });
              onToast("Aggregate focus estimate saved (no video stored).", "success");
            }}
          >
            <Save size={13} /> Save Aggregate Counts Only
          </button>
        </div>
      </div>
    </div>
  );
};
