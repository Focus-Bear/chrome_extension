import { describe, it, expect } from "vitest";
import {
  REFUSAL_NOTICE_MS,
  clearsRefusal,
  endsBrowserSession,
  isRecentRefusal,
  refusalFromResult,
  refusalMessage,
} from "../requestResult.js";

describe("refusalFromResult", () => {
  it("keeps the request and reason of a refused request", () => {
    expect(
      refusalFromResult(
        {
          type: "REQUEST_RESULT",
          request: "REQUEST_SESSION_PAUSE",
          accepted: false,
          reason: "STRICT",
        },
        1000,
      ),
    ).toEqual({ request: "REQUEST_SESSION_PAUSE", reason: "STRICT", at: 1000 });
  });

  it("returns null for an accepted request or a message without an answer", () => {
    expect(refusalFromResult({ type: "REQUEST_RESULT", accepted: true })).toBeNull();
    expect(refusalFromResult({ type: "REQUEST_RESULT" })).toBeNull();
    expect(refusalFromResult(undefined)).toBeNull();
  });

  it("treats a refusal without a reason as unknown", () => {
    expect(
      refusalFromResult({ accepted: false, request: "REQUEST_SESSION_CANCEL" }, 5)?.reason,
    ).toBe("UNKNOWN");
  });
});

describe("isRecentRefusal", () => {
  const refusal = { request: "REQUEST_SESSION_PAUSE", reason: "STRICT", at: 10_000 };

  it("shows a refusal only for a short while", () => {
    expect(isRecentRefusal(refusal, 10_000)).toBe(true);
    expect(isRecentRefusal(refusal, 10_000 + REFUSAL_NOTICE_MS - 1)).toBe(true);
    expect(isRecentRefusal(refusal, 10_000 + REFUSAL_NOTICE_MS)).toBe(false);
    expect(isRecentRefusal(undefined, 10_000)).toBe(false);
  });
});

describe("clearsRefusal", () => {
  it("clears the note once the app's session changes, for example when it ends", () => {
    expect(clearsRefusal("SESSION_CANCEL")).toBe(true);
    expect(clearsRefusal("SESSION_PAUSE")).toBe(true);
    expect(clearsRefusal("SESSION_RESUME")).toBe(true);
    expect(clearsRefusal("SESSION_START")).toBe(true);
  });

  it("keeps the note for the answer itself and unrelated messages", () => {
    expect(clearsRefusal("REQUEST_RESULT")).toBe(false);
    expect(clearsRefusal("BLOCKLIST_UPDATE")).toBe(false);
  });
});

describe("endsBrowserSession", () => {
  it("drops the browser's own session when the app refuses a start because a routine is running", () => {
    expect(
      endsBrowserSession({ request: "REQUEST_SESSION_START", reason: "ROUTINE_RUNNING" }),
    ).toBe(true);
  });

  it("does the same for a resume the app refuses because a routine is running", () => {
    expect(
      endsBrowserSession({ request: "REQUEST_SESSION_RESUME", reason: "ROUTINE_RUNNING" }),
    ).toBe(true);
  });

  it("leaves every other refusal to the app's own correction", () => {
    expect(
      endsBrowserSession({ request: "REQUEST_SESSION_START", reason: "ALREADY_RUNNING" }),
    ).toBe(false);
    expect(
      endsBrowserSession({ request: "REQUEST_SESSION_PAUSE", reason: "ROUTINE_RUNNING" }),
    ).toBe(false);
    expect(endsBrowserSession({ request: "REQUEST_SESSION_PAUSE", reason: "STRICT" })).toBe(false);
  });
});

describe("refusalMessage", () => {
  it("points Strict and Super strict sessions to the app, naming the action", () => {
    expect(refusalMessage({ request: "REQUEST_SESSION_PAUSE", reason: "STRICT" })).toContain(
      "15-second wait. Pause it from the Focus Bear app",
    );
    expect(refusalMessage({ request: "REQUEST_SESSION_CANCEL", reason: "SUPER_STRICT" })).toContain(
      "needs your password. End it from the Focus Bear app",
    );
  });

  it("explains a start the app refused because it already has a session", () => {
    expect(refusalMessage({ request: "REQUEST_SESSION_START", reason: "ALREADY_RUNNING" })).toBe(
      "Focus Bear already has a session running, so the timer now shows that one.",
    );
  });

  it("has a fallback for reasons it doesn't know yet", () => {
    expect(refusalMessage({ request: "REQUEST_SESSION_RESUME", reason: "SOMETHING_NEW" })).toBe(
      "Focus Bear didn't let this session be resumed.",
    );
  });
});
