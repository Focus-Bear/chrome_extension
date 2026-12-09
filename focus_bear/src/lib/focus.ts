export type FocusSessionState = {
  started?: boolean;
  onBreak?: boolean;
  isRunning?: boolean;
  workDuration?: number;
  breakDuration?: number;
  startTime?: number;
  endTime?: number;
  timeLeft?: number;
  task?: string;
  /**
   * The app has reported its side of this session over while the extension's break carries on (the
   * Mac and Windows apps have no break phase). Whatever the app runs from then on is another session.
   */
  appSessionEnded?: boolean;
};

export const ALARM_FOCUS_WORK = "focus_work";
export const ALARM_FOCUS_BREAK = "focus_break";

/** Session controls the extension sends to the app. */
export const SESSION_REQUEST = {
  START: "REQUEST_SESSION_START",
  PAUSE: "REQUEST_SESSION_PAUSE",
  RESUME: "REQUEST_SESSION_RESUME",
  CANCEL: "REQUEST_SESSION_CANCEL",
} as const;

/** Session events the app sends to the extension. */
export const SESSION_EVENT = {
  START: "SESSION_START",
  PAUSE: "SESSION_PAUSE",
  RESUME: "SESSION_RESUME",
  CANCEL: "SESSION_CANCEL",
} as const;

/**
 * SESSION_CANCEL carries no reason, so an app that ends its session because the work period is
 * over looks the same as the user stopping it. A cancel this close to the end of the work phase
 * is taken as the former. It covers the app's and the browser's timers drifting apart over a few
 * pauses, without swallowing a deliberate stop earlier in the session.
 */
export const WORK_END_TOLERANCE_SECONDS = 30;

const MS_PER_SECOND = 1000;

/** A SESSION_START sent by the app. On a break, durationSeconds is the time left in the break. */
export type AppSessionStartMessage = {
  durationSeconds?: number;
  totalSeconds?: number;
  breakSeconds?: number;
  onBreak?: boolean;
  intention?: string;
};

/** True only when a focus session is actively running — not on break, not paused, not absent. */
export function isFocusActive(state: FocusSessionState | undefined): boolean {
  return !!(state && state.started === true && state.onBreak !== true);
}

/** Build the initial state object when starting a new focus session. */
export function buildFocusSessionState(params: {
  workDuration: number;
  breakDuration: number;
  onBreak: boolean;
  task?: string;
  now?: number;
  remainingSeconds?: number;
}): FocusSessionState {
  const now = params.now ?? Date.now();
  const duration =
    params.remainingSeconds ?? (params.onBreak ? params.breakDuration : params.workDuration);
  return {
    task: params.task ?? "",
    workDuration: params.workDuration,
    breakDuration: params.breakDuration,
    startTime: now,
    endTime: now + duration * 1000,
    isRunning: true,
    onBreak: params.onBreak,
    started: true,
  };
}

/** Compute remaining seconds to snapshot when pausing a session. */
export function computeTimeLeft(state: FocusSessionState, now?: number): number {
  return Math.max(Math.floor(((state.endTime ?? 0) - (now ?? Date.now())) / 1000), 0);
}

/** Build the updated state when resuming a previously paused session. */
export function buildResumedSessionState(prev: FocusSessionState, now?: number): FocusSessionState {
  const t = now ?? Date.now();
  const endTime = t + (prev.timeLeft ?? 0) * 1000;
  return { ...prev, startTime: t, endTime, isRunning: true };
}

/** Build the session state for a SESSION_START from the app, which may join a session mid-way. */
export function buildSessionStateFromApp(
  message: AppSessionStartMessage,
  now?: number,
): FocusSessionState {
  const durationSeconds = message.durationSeconds ?? 0;
  return buildFocusSessionState({
    workDuration: message.totalSeconds ?? durationSeconds,
    breakDuration: message.breakSeconds ?? 0,
    onBreak: !!message.onBreak,
    task: message.intention,
    remainingSeconds: message.durationSeconds,
    now,
  });
}

/** The alarm that ends the session's current phase: the work alarm starts the break, the break alarm ends the session. */
export function phaseEndAlarmName(state: FocusSessionState): string {
  return state.onBreak ? ALARM_FOCUS_BREAK : ALARM_FOCUS_WORK;
}

/** The state once the work phase is over and the break begins. */
export function buildBreakState(state: FocusSessionState, now?: number): FocusSessionState {
  const startTime = now ?? Date.now();
  return {
    ...state,
    onBreak: true,
    startTime,
    endTime: startTime + (state.breakDuration ?? 0) * MS_PER_SECOND,
    isRunning: true,
  };
}

function hasBreakJustStarted(state: FocusSessionState, now: number): boolean {
  const breakStartedAt = (state.endTime ?? 0) - (state.breakDuration ?? 0) * MS_PER_SECOND;
  return now - breakStartedAt <= WORK_END_TOLERANCE_SECONDS * MS_PER_SECOND;
}

/**
 * What is left of the extension's session after a SESSION_CANCEL from the app: null when the
 * whole session ends, or the break to keep when the app only reached the end of the work period.
 * A paused session, or one without a break, always ends.
 */
export function sessionStateAfterAppCancel(
  state: FocusSessionState | undefined,
  now?: number,
): FocusSessionState | null {
  if (!state?.isRunning || !state.breakDuration) return null;
  const cancelledAt = now ?? Date.now();
  if (state.onBreak) {
    return hasBreakJustStarted(state, cancelledAt) ? { ...state, appSessionEnded: true } : null;
  }
  if (computeTimeLeft(state, cancelledAt) > WORK_END_TOLERANCE_SECONDS) return null;
  return { ...buildBreakState(state, cancelledAt), appSessionEnded: true };
}

/**
 * Whether a pause, resume or cancel of this session should be passed on to the app. Once the app
 * has reported the session over, anything it is running belongs to a newer session, and a request
 * from this one's break would pause or stop that instead.
 */
export function appStillRunsSession(state: FocusSessionState | undefined): boolean {
  return state?.appSessionEnded !== true;
}
