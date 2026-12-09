import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  ALARM_FOCUS_BREAK,
  ALARM_FOCUS_WORK,
  SESSION_EVENT,
  SESSION_REQUEST,
  type FocusSessionState,
} from "../lib/focus.js";

// Drives the real background script against a fake browser API, to cover how the app's session
// messages, the extension's alarms and the popup's controls interleave.

const WORK_SECONDS = 25 * 60;
const BREAK_SECONDS = 5 * 60;
const STARTED_AT = Date.UTC(2026, 0, 1, 9, 0, 0);
const STATE_KEY = "focusSessionState";

type Listener = (...args: never[]) => unknown;
type Message = { type: string } & Record<string, unknown>;
type PopupRequest = { action: string } & Record<string, unknown>;

function listeners<T extends Listener>() {
  const registered: T[] = [];
  return { addListener: (listener: T) => registered.push(listener), registered };
}

function createFakeBrowser() {
  const stored: Record<string, unknown> = {};
  // Storage calls take effect in the order they were made, each a turn later, as in the browser.
  const pendingStorageCalls: Array<() => void> = [];
  const alarms = new Map<string, number>();
  const sentToApp: Message[] = [];
  const notifications: string[] = [];
  const fromApp = listeners<(message: Message) => void>();
  const fromPopup =
    listeners<(request: PopupRequest, sender: object, reply: (r: unknown) => void) => unknown>();
  const onAlarm = listeners<(alarm: { name: string }) => void>();

  const read = (keys: string | string[]) =>
    Object.fromEntries([keys].flat().map((key) => [key, stored[key]]));

  const chrome = {
    runtime: {
      lastError: undefined,
      onInstalled: listeners(),
      onStartup: listeners(),
      onMessage: fromPopup,
      getURL: (path: string) => "chrome-extension://fake/" + path,
      connectNative: () => ({
        postMessage: (message: Message) => sentToApp.push(message),
        onMessage: fromApp,
        onDisconnect: listeners(),
      }),
    },
    storage: {
      onChanged: listeners(),
      local: {
        get: (keys: string | string[], done: (data: Record<string, unknown>) => void) =>
          pendingStorageCalls.push(() => done(read(keys))),
        set: (values: Record<string, unknown>, done?: () => void) =>
          pendingStorageCalls.push(() => {
            Object.assign(stored, values);
            done?.();
          }),
        remove: (keys: string | string[], done?: () => void) =>
          pendingStorageCalls.push(() => {
            for (const key of [keys].flat()) delete stored[key];
            done?.();
          }),
      },
    },
    alarms: {
      onAlarm,
      create: (name: string, info: { when: number }) => alarms.set(name, info.when),
      clear: (name: string) => alarms.delete(name),
      clearAll: () => alarms.clear(),
    },
    notifications: { create: (id: string) => notifications.push(id) },
    tabs: { onUpdated: listeners(), query: () => undefined },
  };

  function settleStorage() {
    while (pendingStorageCalls.length > 0) pendingStorageCalls.shift()?.();
  }

  return {
    chrome,
    alarms,
    notifications,
    settleStorage,
    session: () => stored[STATE_KEY] as FocusSessionState | undefined,
    receiveFromApp(message: Message) {
      fromApp.registered.forEach((listener) => listener(message));
    },
    sendFromPopup(request: PopupRequest) {
      fromPopup.registered.forEach((listener) => listener(request, {}, () => undefined));
    },
    fireAlarm(name: string) {
      alarms.delete(name);
      onAlarm.registered.forEach((listener) => listener({ name }));
    },
    sessionRequestsSentToApp: () =>
      sentToApp.map((message) => message.type).filter((type) => type.startsWith("REQUEST_")),
  };
}

describe("focus session shared with the desktop app", () => {
  let browser: ReturnType<typeof createFakeBrowser>;

  const advanceSeconds = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

  function startSessionFromPopup() {
    browser.sendFromPopup({
      action: "startFocusSession",
      workDuration: WORK_SECONDS,
      breakDuration: BREAK_SECONDS,
      onBreak: false,
      task: "write report",
    });
    browser.settleStorage();
  }

  function finishWorkPhase() {
    advanceSeconds(WORK_SECONDS);
    browser.fireAlarm(ALARM_FOCUS_WORK);
    browser.settleStorage();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(STARTED_AT);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.resetModules();
    browser = createFakeBrowser();
    vi.stubGlobal("chrome", browser.chrome);
    await import("../background.js");
    browser.settleStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("asks the app to end the session when the break of a session the app still runs ends", () => {
    startSessionFromPopup();
    finishWorkPhase();
    advanceSeconds(BREAK_SECONDS);
    browser.fireAlarm(ALARM_FOCUS_BREAK);
    browser.settleStorage();

    expect(browser.session()).toBeUndefined();
    expect(browser.sessionRequestsSentToApp()).toEqual([
      SESSION_REQUEST.START,
      SESSION_REQUEST.CANCEL,
    ]);
  });

  it("starts the break when the app ends its work period just before the work alarm", () => {
    startSessionFromPopup();
    advanceSeconds(WORK_SECONDS - 1);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();

    expect(browser.session()).toMatchObject({ onBreak: true, isRunning: true });
    expect(browser.session()?.endTime).toBe(Date.now() + BREAK_SECONDS * 1000);
    expect(browser.alarms.has(ALARM_FOCUS_WORK)).toBe(false);
    expect(browser.alarms.get(ALARM_FOCUS_BREAK)).toBe(browser.session()?.endTime);
    expect(browser.notifications).toHaveLength(1);
  });

  it("keeps the break when the app's end-of-work cancel arrives just after it started", () => {
    startSessionFromPopup();
    finishWorkPhase();
    const breakEndsAt = browser.session()?.endTime;
    advanceSeconds(2);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();

    expect(browser.session()).toMatchObject({ onBreak: true, endTime: breakEndsAt });
    expect(browser.alarms.get(ALARM_FOCUS_BREAK)).toBe(breakEndsAt);
  });

  it("does not cancel anything in the app when a break ends after the app ended that session", () => {
    startSessionFromPopup();
    advanceSeconds(WORK_SECONDS - 1);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();
    advanceSeconds(BREAK_SECONDS);
    browser.fireAlarm(ALARM_FOCUS_BREAK);
    browser.settleStorage();

    expect(browser.session()).toBeUndefined();
    expect(browser.sessionRequestsSentToApp()).toEqual([SESSION_REQUEST.START]);
  });

  it("does not pause, resume or cancel the app from a break the app is no longer part of", () => {
    startSessionFromPopup();
    advanceSeconds(WORK_SECONDS - 1);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();

    for (const action of ["pauseFocusSession", "resumeFocusSession", "resetFocusSession"]) {
      browser.sendFromPopup({ action });
      browser.settleStorage();
    }

    expect(browser.session()).toBeUndefined();
    expect(browser.sessionRequestsSentToApp()).toEqual([SESSION_REQUEST.START]);
  });

  it("still ends the session when the app cancels in the middle of the work phase", () => {
    startSessionFromPopup();
    advanceSeconds(10 * 60);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();

    expect(browser.session()).toBeUndefined();
    expect(browser.alarms.size).toBe(0);
  });

  it("still ends the break when the app cancels in the middle of it", () => {
    startSessionFromPopup();
    finishWorkPhase();
    advanceSeconds(BREAK_SECONDS / 2);
    browser.receiveFromApp({ type: SESSION_EVENT.CANCEL });
    browser.settleStorage();

    expect(browser.session()).toBeUndefined();
    expect(browser.alarms.size).toBe(0);
  });

  it("lets a session started in the app during the break replace it, with no cancel sent", () => {
    startSessionFromPopup();
    finishWorkPhase();
    advanceSeconds(60);
    browser.receiveFromApp({ type: SESSION_EVENT.START, durationSeconds: 1500, intention: "new" });
    browser.settleStorage();

    expect(browser.session()).toMatchObject({ onBreak: false, task: "new" });
    expect(browser.alarms.has(ALARM_FOCUS_BREAK)).toBe(false);
    expect(browser.sessionRequestsSentToApp()).toEqual([SESSION_REQUEST.START]);
  });

  it("leaves a new app session alone when the old work alarm fires as it starts", () => {
    startSessionFromPopup();
    advanceSeconds(WORK_SECONDS);
    browser.fireAlarm(ALARM_FOCUS_WORK);
    browser.receiveFromApp({ type: SESSION_EVENT.START, durationSeconds: 1500, intention: "new" });
    browser.settleStorage();

    expect(browser.session()).toMatchObject({ onBreak: false, task: "new" });
    expect(browser.alarms.has(ALARM_FOCUS_BREAK)).toBe(false);
  });

  it("leaves a new app session alone when the old break's alarm fires as it starts", () => {
    startSessionFromPopup();
    finishWorkPhase();
    advanceSeconds(BREAK_SECONDS);
    // The alarm's handler is still waiting for storage when the app reports the new session.
    browser.fireAlarm(ALARM_FOCUS_BREAK);
    browser.receiveFromApp({ type: SESSION_EVENT.START, durationSeconds: 1500, intention: "new" });
    browser.settleStorage();

    expect(browser.session()).toMatchObject({ onBreak: false, task: "new" });
    expect(browser.alarms.get(ALARM_FOCUS_WORK)).toBe(browser.session()?.endTime);
    expect(browser.sessionRequestsSentToApp()).toEqual([SESSION_REQUEST.START]);
  });
});
