import React, { useState, useEffect, useRef } from "react";
import { Play, Pause, Square } from "lucide-react";
import "./FocusTimer.css";
import {
  REFUSAL_NOTICE_MS,
  isRecentRefusal,
  refusalMessage,
  type SessionRefusal,
} from "../lib/requestResult.js";

// ─── Constants ────────────────────────────────────────────────────────
const DEFAULT_WORK_MIN = 25;
const DEFAULT_BREAK_MIN = 5;
const WORK_MIN = 5;
const WORK_MAX = 120;
const BREAK_MIN = 1;
const BREAK_MAX = 30;
const WORK_MARKERS = [15, 25, 45, 60, 90];
const BREAK_MARKERS = [5, 10, 15, 20];

const formatTime = (secs: number) => {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
};

// ─── Duration Slider ──────────────────────────────────────────────────
interface DurationSliderProps {
  label: string;
  valueMin: number;
  min: number;
  max: number;
  markers: number[];
  onChange: (v: number) => void;
}

const DurationSlider: React.FC<DurationSliderProps> = ({
  label,
  valueMin,
  min,
  max,
  markers,
  onChange,
}) => {
  const pct = ((valueMin - min) / (max - min)) * 100;
  return (
    <section className="ft-card">
      <div className="ft-card-head">
        <span className="ft-card-title">{label}</span>
        <span className="ft-value-pill" aria-live="polite">
          <span className="ft-value-pill-num">{valueMin}</span>
          <span className="ft-value-pill-unit">min</span>
        </span>
      </div>
      <div className="ft-slider-wrap">
        <div className="ft-slider-track-bg" />
        <div className="ft-slider-track-fill" style={{ width: `${pct}%` }} />
        <input
          type="range"
          className="ft-slider"
          min={min}
          max={max}
          step={1}
          value={valueMin}
          onChange={(e) => onChange(parseInt(e.target.value, 10))}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={valueMin}
        />
      </div>
      <div className="ft-slider-markers" role="presentation">
        {markers.map((m) => (
          <button
            type="button"
            key={m}
            className={`ft-marker ${valueMin === m ? "ft-marker--active" : ""}`}
            onClick={() => onChange(m)}
            aria-label={`Set ${label.toLowerCase()} to ${m} minutes`}
          >
            {m}
          </button>
        ))}
      </div>
    </section>
  );
};

// ─── Focus Timer ──────────────────────────────────────────────────────
const FocusTimer: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [task, setTask] = useState("");
  const [workMin, setWorkMin] = useState(DEFAULT_WORK_MIN);
  const [breakMin, setBreakMin] = useState(DEFAULT_BREAK_MIN);
  const [timeLeft, setTimeLeft] = useState(DEFAULT_WORK_MIN * 60);
  const [isRunning, setIsRunning] = useState(false);
  const [onBreak, setOnBreak] = useState(false);
  const [started, setStarted] = useState(false);
  // Set by the app for a session that stands in for a postponed routine: End Session replaces Pause.
  const [stopsInsteadOfPausing, setStopsInsteadOfPausing] = useState(false);
  // The app's reason for turning down our last request, shown for a short while.
  const [refusal, setRefusal] = useState<SessionRefusal | null>(null);
  const refusalRef = useRef<HTMLParagraphElement | null>(null);

  const intervalRef = useRef<number | null>(null);
  const [breakManuallySet, setBreakManuallySet] = useState(false);
  const [breakJustStarted, setBreakJustStarted] = useState(false);
  const prevOnBreakRef = useRef<boolean | null>(null);

  const [phaseTotal, setPhaseTotal] = useState<number | null>(null);

  // Load persisted state
  useEffect(() => {
    chrome.runtime.sendMessage({ action: "getFocusSessionState" }, (response) => {
      const saved = response?.state;
      if (saved) {
        const { task, workDuration, breakDuration, endTime, isRunning, onBreak, started } = saved;
        const remaining = isRunning
          ? Math.max(Math.floor((endTime - Date.now()) / 1000), 0)
          : (saved.timeLeft ?? workDuration);
        setTask(task ?? "");
        setWorkMin(Math.floor(workDuration / 60));
        setBreakMin(Math.floor(breakDuration / 60));
        setIsRunning(!!isRunning);
        setStarted(!!started);
        setOnBreak(!!onBreak);
        setStopsInsteadOfPausing(!!saved.stopsInsteadOfPausing);
        setTimeLeft(remaining);
        setPhaseTotal((onBreak ? breakDuration : workDuration) ?? null);
      }
      setLoading(false);
    });
  }, []);

  // A refusal from the app: shown if it is recent, also when the popup opens just after it.
  useEffect(() => {
    chrome.storage.local.get("sessionRefusal", (data) => {
      if (isRecentRefusal(data.sessionRefusal)) setRefusal(data.sessionRefusal);
    });
    const handler = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName !== "local" || !changes.sessionRefusal) return;
      const next = changes.sessionRefusal.newValue;
      setRefusal(isRecentRefusal(next) ? next : null);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  // The refusal sits under the buttons, below the fold on the start screen, so scroll it into view
  // when it appears, and again when the popup switches screens (a refused start returns to setup).
  useEffect(() => {
    if (!refusal || loading) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    refusalRef.current?.scrollIntoView({
      block: "nearest",
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [refusal, started, loading]);

  // Hide the refusal once it has been on screen long enough.
  useEffect(() => {
    if (!refusal) return;
    const t = window.setTimeout(
      () => setRefusal(null),
      Math.max(refusal.at + REFUSAL_NOTICE_MS - Date.now(), 0),
    );
    return () => clearTimeout(t);
  }, [refusal]);

  // Sync with external changes
  useEffect(() => {
    const handler = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName !== "local" || !changes.focusSessionState) return;
      const next = changes.focusSessionState.newValue;
      if (!next) {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        setIsRunning(false);
        setStarted(false);
        setOnBreak(false);
        setStopsInsteadOfPausing(false);
        setBreakManuallySet(false);
        setPhaseTotal(null);
        setWorkMin((wm) => {
          setBreakMin(Math.max(1, Math.round(wm / 5)));
          setTimeLeft(wm * 60);
          return wm;
        });
      } else {
        const { task, workDuration, breakDuration, endTime, isRunning, onBreak, started } = next;
        const remaining = isRunning
          ? Math.max(Math.floor((endTime - Date.now()) / 1000), 0)
          : (next.timeLeft ?? workDuration);
        setTask(task ?? "");
        setWorkMin(Math.floor(workDuration / 60));
        setBreakMin(Math.floor(breakDuration / 60));
        setIsRunning(!!isRunning);
        setStarted(!!started);
        setOnBreak(!!onBreak);
        setStopsInsteadOfPausing(!!next.stopsInsteadOfPausing);
        setTimeLeft(remaining);
        setPhaseTotal((onBreak ? breakDuration : workDuration) ?? null);
      }
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  // Countdown — background alarm drives phase transitions
  useEffect(() => {
    if (!isRunning) return;
    intervalRef.current = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev > 0) return prev - 1;
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        return 0;
      });
    }, 1000);
    return () => clearInterval(intervalRef.current!);
  }, [isRunning, onBreak, workMin, breakMin]);

  // Detect work → break transition and show the break announcement banner
  useEffect(() => {
    if (prevOnBreakRef.current === false && onBreak) {
      setBreakJustStarted(true);
      const t = window.setTimeout(() => setBreakJustStarted(false), 5000);
      prevOnBreakRef.current = onBreak;
      return () => clearTimeout(t);
    }
    prevOnBreakRef.current = onBreak;
  }, [onBreak]);

  // Each new request replaces the notice about the previous one.
  const handlePause = () => {
    setRefusal(null);
    chrome.runtime.sendMessage({ action: "pauseFocusSession" }, () => setIsRunning(false));
  };

  const handleResume = () => {
    setRefusal(null);
    chrome.runtime.sendMessage({ action: "resumeFocusSession" }, () => setIsRunning(true));
  };

  const handleEnd = () => {
    setRefusal(null);
    chrome.runtime.sendMessage({ action: "resetFocusSession" }, () => {
      setIsRunning(false);
      setOnBreak(false);
      setStarted(false);
      setStopsInsteadOfPausing(false);
      setBreakJustStarted(false);
      setBreakManuallySet(false);
      setPhaseTotal(null);
      setBreakMin(Math.max(1, Math.round(workMin / 5)));
      setTimeLeft(workMin * 60);
    });
  };

  const handleStart = () => {
    if (!task.trim()) return;
    setRefusal(null);
    chrome.runtime.sendMessage(
      {
        action: "startFocusSession",
        workDuration: workMin * 60,
        breakDuration: breakMin * 60,
        task,
        onBreak: false,
      },
      () => {
        setIsRunning(true);
        setStarted(true);
        setOnBreak(false);
        setTimeLeft(workMin * 60);
      },
    );
  };

  const refusalNotice = refusal ? (
    <p ref={refusalRef} className="ft-refusal" role="status" aria-live="polite">
      {refusalMessage(refusal)}
    </p>
  ) : null;

  const totalDuration = phaseTotal || (onBreak ? breakMin : workMin) * 60;
  const progress = totalDuration > 0 ? 1 - timeLeft / totalDuration : 0;
  const radius = 84;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - progress);

  return (
    <div className="ft-container">
      <div className={`ft-content${loading ? " ft-content--loading" : " ft-content--ready"}`}>
        {!loading && !started ? (
          // ─── SETUP VIEW ─────────────────────────────────────────────
          <div className="ft-setup">
            <header className="ft-screen-head">
              <h2 className="ft-screen-title">Focus Session</h2>
              <p className="ft-screen-sub">Set an intention, then commit to the timer.</p>
            </header>

            <div className="ft-field">
              <label className="ft-label" htmlFor="ft-task">
                What are you working on?
              </label>
              <div className="ft-input-shell">
                <input
                  id="ft-task"
                  type="text"
                  value={task}
                  placeholder="Type your intention here…"
                  onChange={(e) => setTask(e.target.value)}
                  className="ft-input"
                  maxLength={60}
                  aria-describedby="ft-task-help"
                />
              </div>
              <p id="ft-task-help" className="ft-help">
                {task.length}/60 characters
              </p>
            </div>

            <DurationSlider
              label="Work duration"
              valueMin={workMin}
              min={WORK_MIN}
              max={WORK_MAX}
              markers={WORK_MARKERS}
              onChange={(v) => {
                setWorkMin(v);
                setTimeLeft(v * 60);
                if (!breakManuallySet) {
                  setBreakMin(Math.max(1, Math.round(v / 5)));
                }
              }}
            />

            <DurationSlider
              label="Break duration"
              valueMin={breakMin}
              min={BREAK_MIN}
              max={BREAK_MAX}
              markers={BREAK_MARKERS}
              onChange={(v) => {
                setBreakMin(v);
                setBreakManuallySet(true);
              }}
            />

            <button
              onClick={handleStart}
              className={`ft-start ${!task.trim() ? "ft-start--disabled" : ""}`}
              disabled={!task.trim()}
            >
              <Play size={14} fill="currentColor" strokeWidth={0} />
              <span>Start Focus Session</span>
            </button>
            {!task.trim() && <p className="ft-helper">Enter a task above to begin.</p>}
            {refusalNotice}
          </div>
        ) : !loading ? (
          // ─── ACTIVE TIMER VIEW ──────────────────────────────────────
          <div className="ft-active">
            {breakJustStarted && (
              <div className="ft-break-announce" role="status" aria-live="assertive">
                <span aria-hidden="true">☕</span>
                <div className="ft-break-announce-text">
                  <strong>Break time!</strong>
                  <span>Step away for {breakMin} min</span>
                </div>
              </div>
            )}
            {onBreak && (
              <div className="ft-phase ft-phase--break">
                <span>On Break</span>
              </div>
            )}

            <p className="ft-active-task" title={task}>
              {task}
            </p>

            <div className="ft-ring-wrap">
              <svg className="ft-ring" viewBox="0 0 200 200">
                <circle
                  cx="100"
                  cy="100"
                  r={radius}
                  fill="none"
                  stroke="var(--ring-track)"
                  strokeWidth="9"
                />
                <circle
                  cx="100"
                  cy="100"
                  r={radius}
                  fill="none"
                  stroke={onBreak ? "var(--ft-accent-break)" : "var(--ft-accent)"}
                  strokeWidth="9"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  transform="rotate(-90 100 100)"
                  style={{ transition: "stroke-dashoffset 0.8s ease, stroke 0.5s ease" }}
                />
              </svg>
              <div className="ft-ring-inner">
                <div className="ft-ring-time">{formatTime(timeLeft)}</div>
                <div className="ft-ring-sub">{onBreak ? "until break ends" : "remaining"}</div>
              </div>
            </div>

            <div className="ft-controls">
              {isRunning && stopsInsteadOfPausing ? (
                // Like the app: a session standing in for a postponed routine is ended, not paused.
                <button onClick={handleEnd} className="ft-ctrl ft-ctrl--ghost">
                  <Square size={14} fill="currentColor" strokeWidth={0} />
                  <span>End Session</span>
                </button>
              ) : isRunning ? (
                <button onClick={handlePause} className="ft-ctrl ft-ctrl--secondary">
                  <Pause size={14} fill="currentColor" strokeWidth={0} />
                  <span>Pause</span>
                </button>
              ) : (
                <>
                  <button onClick={handleResume} className="ft-ctrl ft-ctrl--primary">
                    <Play size={14} fill="currentColor" strokeWidth={0} />
                    <span>Resume</span>
                  </button>
                  <button onClick={handleEnd} className="ft-ctrl ft-ctrl--ghost">
                    <Square size={14} fill="currentColor" strokeWidth={0} />
                    <span>End Session</span>
                  </button>
                </>
              )}
            </div>

            {refusalNotice}
            {!onBreak && isRunning && (
              <p className="ft-active-hint">Followed by a {breakMin}-min break</p>
            )}
            {onBreak && isRunning && (
              <p className="ft-active-hint">Focus resumes automatically after this break</p>
            )}
            {!isRunning && (
              <p className="ft-active-hint">
                Paused — resume to keep your focus, or end the session.
              </p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default FocusTimer;
