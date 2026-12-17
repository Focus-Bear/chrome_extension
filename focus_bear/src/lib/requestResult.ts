// The app's answer to a REQUEST_SESSION_* (REQUEST_RESULT). A refusal says why, so the popup can
// tell the user instead of quietly flipping back. Apps that don't send REQUEST_RESULT (older Mac
// builds, Windows) simply never produce a notice.

export type SessionRequest =
  | "REQUEST_SESSION_START"
  | "REQUEST_SESSION_PAUSE"
  | "REQUEST_SESSION_RESUME"
  | "REQUEST_SESSION_CANCEL";

/** A refusal kept in storage.local so the popup can show it, even if it opens a moment later. */
export type SessionRefusal = {
  request: string;
  reason: string;
  at: number;
};

/** How long a refusal stays on screen. */
export const REFUSAL_NOTICE_MS = 15000;

/**
 * Whether a message from the app makes a shown refusal out of date: once the session has started,
 * paused, resumed or ended (often because the user did it in the app), "Pause it from the Focus Bear
 * app" no longer applies. The app sends its own corrections before REQUEST_RESULT, so this never
 * clears the refusal that follows them.
 */
export function clearsRefusal(messageType: string): boolean {
  return ["SESSION_START", "SESSION_PAUSE", "SESSION_RESUME", "SESSION_CANCEL"].includes(
    messageType,
  );
}

export function isRecentRefusal(
  refusal: SessionRefusal | undefined,
  now: number = Date.now(),
): refusal is SessionRefusal {
  return !!refusal && now - refusal.at >= 0 && now - refusal.at < REFUSAL_NOTICE_MS;
}

/** The refusal to store for a REQUEST_RESULT message, or null when the request went through. */
export function refusalFromResult(message: any, now: number = Date.now()): SessionRefusal | null {
  if (!message || message.accepted !== false) return null;
  return {
    request: String(message.request ?? ""),
    reason: String(message.reason ?? "UNKNOWN"),
    at: now,
  };
}

/**
 * Whether the browser should drop the session it started for this refusal. The popup starts its own
 * timer (or resumes it) before asking the app; a focus session isn't allowed while the user's routine
 * is running in Focus Bear, so that one is ended rather than left running in the browser only.
 */
export function endsBrowserSession(refusal: Pick<SessionRefusal, "request" | "reason">): boolean {
  return (
    (refusal.request === "REQUEST_SESSION_START" || refusal.request === "REQUEST_SESSION_RESUME") &&
    refusal.reason === "ROUTINE_RUNNING"
  );
}

const VERBS: Record<string, { verb: string; past: string }> = {
  REQUEST_SESSION_START: { verb: "Start", past: "started" },
  REQUEST_SESSION_PAUSE: { verb: "Pause", past: "paused" },
  REQUEST_SESSION_RESUME: { verb: "Resume", past: "resumed" },
  REQUEST_SESSION_CANCEL: { verb: "End", past: "ended" },
};

/** What the popup tells the user about a refused request. */
export function refusalMessage(refusal: Pick<SessionRefusal, "request" | "reason">): string {
  const { verb, past } = VERBS[refusal.request] ?? { verb: "Change", past: "changed" };
  switch (refusal.reason) {
    case "STRICT":
      return `This is a Strict session, so it takes a 15-second wait. ${verb} it from the Focus Bear app.`;
    case "SUPER_STRICT":
      return `This is a Super strict session, so it needs your password. ${verb} it from the Focus Bear app.`;
    case "STRICT_SCHEDULE":
      return `A strict blocking schedule is on. ${verb} the session from the Focus Bear app.`;
    case "HARDCORE":
      return `Hardcore mode is on, so this session can't be ${past} early.`;
    case "TEACHER_SESSION":
      return `Your teacher controls this session, so it can't be ${past} here.`;
    case "STOP_INSTEAD_OF_PAUSE":
      return "This session stands in for your postponed routine, so it can be ended but not paused.";
    case "NO_SESSION":
      return "Focus Bear has no focus session running.";
    case "ALREADY_RUNNING":
      return refusal.request === "REQUEST_SESSION_START"
        ? "Focus Bear already has a session running, so the timer now shows that one."
        : "The session is already running.";
    case "SESSION_PAUSED":
      return "Focus Bear has a paused session. Resume or end it before starting a new one.";
    case "ROUTINE_RUNNING":
      return "Your routine is running in Focus Bear. Try again once it's done.";
    case "INVALID_DURATION":
      return "Focus Bear couldn't use that duration. Pick another one and try again.";
    case "NO_FOCUS_MODES":
      return "Focus Bear hasn't loaded your focus modes yet. Try again in a moment.";
    case "TIME_UNAVAILABLE":
      return "Focus Bear couldn't check the time. Try again in a moment.";
    case "AWAITING_PASSWORD":
      return "A Strict schedule is starting. Enter your password in the Focus Bear app to begin.";
    default:
      return `Focus Bear didn't let this session be ${past}.`;
  }
}
