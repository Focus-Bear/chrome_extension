import { describe, it, expect } from "vitest";
import {
  isFocusActive,
  buildFocusSessionState,
  computeTimeLeft,
  buildResumedSessionState,
  buildSessionStateFromApp,
  buildBreakState,
  sessionStateAfterAppCancel,
  appStillRunsSession,
  WORK_END_TOLERANCE_SECONDS,
  phaseEndAlarmName,
  ALARM_FOCUS_WORK,
  ALARM_FOCUS_BREAK,
} from "../focus.js";

// ─── isFocusActive ────────────────────────────────────────────────────────────

describe("isFocusActive", () => {
  it("returns true when started and not on break", () => {
    expect(isFocusActive({ started: true, onBreak: false })).toBe(true);
  });

  it("returns true when onBreak is undefined (not set)", () => {
    expect(isFocusActive({ started: true })).toBe(true);
  });

  it("returns false when on break", () => {
    expect(isFocusActive({ started: true, onBreak: true })).toBe(false);
  });

  it("returns false when not started", () => {
    expect(isFocusActive({ started: false })).toBe(false);
  });

  it("returns false for undefined state (no session)", () => {
    expect(isFocusActive(undefined)).toBe(false);
  });

  it("returns false for empty state object", () => {
    expect(isFocusActive({})).toBe(false);
  });

  // Pausing sets isRunning=false but leaves started=true, onBreak=false.
  // Blocking should stay active while paused — isFocusActive intentionally ignores isRunning.
  it("returns true for a paused session (isRunning=false does not disable blocking)", () => {
    expect(isFocusActive({ started: true, onBreak: false, isRunning: false })).toBe(true);
  });
});

// ─── buildFocusSessionState ───────────────────────────────────────────────────

describe("buildFocusSessionState", () => {
  const NOW = 1_000_000;

  it("builds a work-phase session with correct endTime", () => {
    const state = buildFocusSessionState({
      workDuration: 25 * 60, // 25 min in seconds
      breakDuration: 5 * 60,
      onBreak: false,
      now: NOW,
    });
    expect(state.started).toBe(true);
    expect(state.isRunning).toBe(true);
    expect(state.onBreak).toBe(false);
    expect(state.startTime).toBe(NOW);
    expect(state.endTime).toBe(NOW + 25 * 60 * 1000);
  });

  it("builds a break-phase session using breakDuration", () => {
    const state = buildFocusSessionState({
      workDuration: 25 * 60,
      breakDuration: 5 * 60,
      onBreak: true,
      now: NOW,
    });
    expect(state.onBreak).toBe(true);
    expect(state.endTime).toBe(NOW + 5 * 60 * 1000);
  });

  it("defaults task to empty string when omitted", () => {
    const state = buildFocusSessionState({
      workDuration: 60,
      breakDuration: 60,
      onBreak: false,
      now: NOW,
    });
    expect(state.task).toBe("");
  });

  it("preserves a provided task label", () => {
    const state = buildFocusSessionState({
      workDuration: 60,
      breakDuration: 60,
      onBreak: false,
      task: "Write tests",
      now: NOW,
    });
    expect(state.task).toBe("Write tests");
  });

  // workDuration and breakDuration are read back from state by the alarm handler
  // when transitioning between work and break phases — must not be dropped or swapped.
  it("stores both workDuration and breakDuration in state", () => {
    const state = buildFocusSessionState({
      workDuration: 25 * 60,
      breakDuration: 5 * 60,
      onBreak: false,
      now: NOW,
    });
    expect(state.workDuration).toBe(25 * 60);
    expect(state.breakDuration).toBe(5 * 60);
  });
});

// ─── computeTimeLeft ──────────────────────────────────────────────────────────

describe("computeTimeLeft", () => {
  it("returns remaining seconds correctly", () => {
    expect(computeTimeLeft({ endTime: 10_000 }, 7_000)).toBe(3);
  });

  it("returns 0 when session has already expired", () => {
    expect(computeTimeLeft({ endTime: 1_000 }, 5_000)).toBe(0);
  });

  it("returns 0 when exactly at endTime (no negative time)", () => {
    expect(computeTimeLeft({ endTime: 5_000 }, 5_000)).toBe(0);
  });
});

// ─── buildResumedSessionState ─────────────────────────────────────────────────

describe("buildResumedSessionState", () => {
  const NOW = 50_000;

  it("recalculates endTime from saved timeLeft", () => {
    const prev = {
      isRunning: false,
      timeLeft: 120,
      onBreak: false,
      started: true,
      endTime: 0,
      startTime: 0,
    };
    const resumed = buildResumedSessionState(prev, NOW);
    expect(resumed.isRunning).toBe(true);
    expect(resumed.startTime).toBe(NOW);
    expect(resumed.endTime).toBe(NOW + 120 * 1000);
  });

  it("preserves onBreak from the previous state", () => {
    const prev = {
      isRunning: false,
      timeLeft: 60,
      onBreak: true,
      started: true,
      endTime: 0,
      startTime: 0,
    };
    expect(buildResumedSessionState(prev, NOW).onBreak).toBe(true);
  });

  it("preserves task label from the previous state", () => {
    const prev = { isRunning: false, timeLeft: 60, task: "Deep work", endTime: 0, startTime: 0 };
    expect(buildResumedSessionState(prev, NOW).task).toBe("Deep work");
  });
});

// ─── Pause → resume round trip ────────────────────────────────────────────────

describe("pause → resume round trip", () => {
  it("resuming after a pause preserves the correct remaining time", () => {
    // Start a 25-minute work session at t=0
    const session = buildFocusSessionState({
      workDuration: 25 * 60,
      breakDuration: 5 * 60,
      onBreak: false,
      now: 0,
    });

    // 5 minutes pass, then the user pauses — 20 minutes should remain
    const PAUSED_AT = 5 * 60 * 1000;
    const timeLeft = computeTimeLeft(session, PAUSED_AT);
    expect(timeLeft).toBe(20 * 60);

    const paused = { ...session, isRunning: false, timeLeft };

    // 2 minutes later the user resumes — endTime should be 20 minutes from now
    const RESUMED_AT = PAUSED_AT + 2 * 60 * 1000;
    const resumed = buildResumedSessionState(paused, RESUMED_AT);

    expect(resumed.isRunning).toBe(true);
    expect(resumed.endTime).toBe(RESUMED_AT + 20 * 60 * 1000);
  });
});

// ─── SESSION_START from the app ───────────────────────────────────────────────

describe("buildSessionStateFromApp", () => {
  const NOW = 5_000_000;

  it("resumes a break mid-way: ends when the break's time left runs out, on the break alarm", () => {
    const state = buildSessionStateFromApp(
      { durationSeconds: 120, totalSeconds: 25 * 60, breakSeconds: 5 * 60, onBreak: true },
      NOW,
    );
    expect(state.onBreak).toBe(true);
    expect(state.endTime).toBe(NOW + 120 * 1000);
    expect(state.breakDuration).toBe(5 * 60);
    expect(phaseEndAlarmName(state)).toBe(ALARM_FOCUS_BREAK);
  });

  it("uses the full break length when a break is sent without the time left", () => {
    const state = buildSessionStateFromApp({ breakSeconds: 300, onBreak: true }, NOW);
    expect(state.endTime).toBe(NOW + 300 * 1000);
    expect(phaseEndAlarmName(state)).toBe(ALARM_FOCUS_BREAK);
  });

  it("leaves a normal work session unchanged: work alarm at the time left, break kept for later", () => {
    const state = buildSessionStateFromApp(
      { durationSeconds: 600, totalSeconds: 25 * 60, breakSeconds: 5 * 60, intention: "write" },
      NOW,
    );
    expect(state.onBreak).toBe(false);
    expect(state.endTime).toBe(NOW + 600 * 1000);
    expect(state.workDuration).toBe(25 * 60);
    expect(state.breakDuration).toBe(5 * 60);
    expect(state.task).toBe("write");
    expect(phaseEndAlarmName(state)).toBe(ALARM_FOCUS_WORK);
  });

  it("treats a start without totalSeconds as a fresh session of durationSeconds", () => {
    const state = buildSessionStateFromApp({ durationSeconds: 1500 }, NOW);
    expect(state.workDuration).toBe(1500);
    expect(state.breakDuration).toBe(0);
    expect(phaseEndAlarmName(state)).toBe(ALARM_FOCUS_WORK);
  });
});

// ─── SESSION_CANCEL from the app ──────────────────────────────────────────────

describe("sessionStateAfterAppCancel", () => {
  const STARTED_AT = 1_000_000;
  const WORK_SECONDS = 25 * 60;
  const BREAK_SECONDS = 5 * 60;
  const WORK_ENDS_AT = STARTED_AT + WORK_SECONDS * 1000;
  const TOLERANCE_MS = WORK_END_TOLERANCE_SECONDS * 1000;

  const workSession = buildFocusSessionState({
    workDuration: WORK_SECONDS,
    breakDuration: BREAK_SECONDS,
    onBreak: false,
    now: STARTED_AT,
  });

  it("ends the session when the app cancels in the middle of the work phase", () => {
    expect(sessionStateAfterAppCancel(workSession, STARTED_AT + 10 * 60 * 1000)).toBeNull();
    expect(sessionStateAfterAppCancel(workSession, WORK_ENDS_AT - TOLERANCE_MS - 1000)).toBeNull();
  });

  it("starts the break when the app's work period ends before the extension's alarm", () => {
    const cancelledAt = WORK_ENDS_AT - 2000;
    const kept = sessionStateAfterAppCancel(workSession, cancelledAt);
    expect(kept).toMatchObject({
      onBreak: true,
      isRunning: true,
      startTime: cancelledAt,
      endTime: cancelledAt + BREAK_SECONDS * 1000,
      appSessionEnded: true,
    });
  });

  it("starts the break when the app's cancel arrives after the work phase ran out", () => {
    const kept = sessionStateAfterAppCancel(workSession, WORK_ENDS_AT + 5000);
    expect(kept?.onBreak).toBe(true);
    expect(kept?.endTime).toBe(WORK_ENDS_AT + 5000 + BREAK_SECONDS * 1000);
  });

  it("keeps a break that has just started when the app's end-of-work cancel arrives late", () => {
    const breakState = buildBreakState(workSession, WORK_ENDS_AT);
    const kept = sessionStateAfterAppCancel(breakState, WORK_ENDS_AT + 3000);
    expect(kept).toEqual({ ...breakState, appSessionEnded: true });
  });

  it("ends a break the app cancels well after it started", () => {
    const breakState = buildBreakState(workSession, WORK_ENDS_AT);
    expect(sessionStateAfterAppCancel(breakState, WORK_ENDS_AT + TOLERANCE_MS + 1000)).toBeNull();
  });

  it("ends a session without a break even at the end of the work phase", () => {
    const noBreak = buildFocusSessionState({
      workDuration: WORK_SECONDS,
      breakDuration: 0,
      onBreak: false,
      now: STARTED_AT,
    });
    expect(sessionStateAfterAppCancel(noBreak, WORK_ENDS_AT - 1000)).toBeNull();
  });

  it("ends a paused session", () => {
    const paused = { ...workSession, isRunning: false, timeLeft: 5 };
    expect(sessionStateAfterAppCancel(paused, WORK_ENDS_AT - 1000)).toBeNull();
  });

  it("has nothing to keep when no session is stored", () => {
    expect(sessionStateAfterAppCancel(undefined, STARTED_AT)).toBeNull();
  });
});

describe("buildBreakState", () => {
  it("starts a break of the session's break length and keeps the rest of the session", () => {
    const session = buildFocusSessionState({
      workDuration: 1500,
      breakDuration: 300,
      onBreak: false,
      task: "write",
      now: 1000,
    });
    expect(buildBreakState(session, 2_000_000)).toEqual({
      ...session,
      onBreak: true,
      startTime: 2_000_000,
      endTime: 2_000_000 + 300 * 1000,
    });
  });
});

describe("appStillRunsSession", () => {
  it("is true for a session the app has not reported over", () => {
    expect(appStillRunsSession({ started: true, onBreak: true })).toBe(true);
  });

  it("is false once the app has ended its side of the session", () => {
    expect(appStillRunsSession({ started: true, onBreak: true, appSessionEnded: true })).toBe(
      false,
    );
  });

  it("is false for a session resumed after a pause during such a break", () => {
    const paused = { onBreak: true, isRunning: false, timeLeft: 60, appSessionEnded: true };
    expect(appStillRunsSession(buildResumedSessionState(paused, 1000))).toBe(false);
  });

  it("is true for the new session a later SESSION_START creates", () => {
    expect(appStillRunsSession(buildSessionStateFromApp({ durationSeconds: 600 }, 1000))).toBe(
      true,
    );
  });
});
