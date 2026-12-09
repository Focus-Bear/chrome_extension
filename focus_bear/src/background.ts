import {
  isFocusActive,
  buildFocusSessionState,
  computeTimeLeft,
  buildResumedSessionState,
  buildSessionStateFromApp,
  buildBreakState,
  sessionStateAfterAppCancel,
  appStillRunsSession,
  phaseEndAlarmName,
  ALARM_FOCUS_WORK,
  ALARM_FOCUS_BREAK,
  SESSION_REQUEST,
  SESSION_EVENT,
  type FocusSessionState,
} from "./lib/focus.js";
import {
  urlIsBlocklisted,
  buildBlockedUrl,
  blocklistFromUpdate,
  CHECK_PAGE_BLOCKED_ACTION,
  type PageBlockCheckResponse,
} from "./lib/blocklist.js";
import { browserApi } from "./lib/browserApi.js";

// Fires on a real install or version-upgrade. (only when you first load or bump the version field in manifest.json)
browserApi.runtime.onInstalled.addListener((details) => {
  console.log("onInstalled:", details.reason);
  clearSessionData();
  if (details.reason === "install") {
    setInstallToggleDefaults();
  }
});

browserApi.runtime.onStartup.addListener(() => {
  console.log("onStartup");
  clearSessionData();
});

function clearSessionData() {
  browserApi.storage.local.remove(
    [
      "unfocusStart",
      "unfocusDuration",
      "unfocusIntention",
      "lastUnfocusIntention",
      "lastUnfocusDuration",
      "unfocusData",
      "focusSessionState",
    ],
    () => {
      console.log("Cleared focus & unfocus session data");
    },
  );

  browserApi.alarms.clearAll();
}

function setInstallToggleDefaults() {
  browserApi.storage.local.set(
    {
      showIntentionPopup: true,
      blurEnabled: true,
      commentsHidden: true,
      homePageBlurEnabled: true,
      shortsBlurEnabled: true,
      linkedinBlurNews: true,
      linkedinRemoveBadges: true,
      linkedinBlurHome: true,
    },
    () => console.log("Install toggle defaults set"),
  );
}

// ------------------------------------------------ Native Messaging ------------------------------------------------ //

const NATIVE_HOST = "com.focusbear.host";
let nativePort: chrome.runtime.Port | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
declare const browser: typeof chrome | undefined;

// Counts sessions started in this run of the background script. Storage reads are asynchronous, so
// an alarm can find a new session has started while it was reading the old one's state.
let sessionGeneration = 0;

/**
 * Reads the session an alarm fired for. A session that started during the read owns the state by
 * then, so the old session's alarm must not move it to a break, remove it or cancel it in the app.
 */
function readSessionAtAlarm(handleSession: (session: FocusSessionState | undefined) => void) {
  const generationAtAlarm = sessionGeneration;
  browserApi.storage.local.get("focusSessionState", ({ focusSessionState }) => {
    if (generationAtAlarm === sessionGeneration) handleSession(focusSessionState);
  });
}

type SessionControlRequest =
  | typeof SESSION_REQUEST.PAUSE
  | typeof SESSION_REQUEST.RESUME
  | typeof SESSION_REQUEST.CANCEL;

/** Passes a pause, resume or cancel on to the app, unless the app has already ended that session. */
function requestSessionChangeInApp(
  type: SessionControlRequest,
  session: FocusSessionState | undefined,
) {
  if (nativePort && appStillRunsSession(session)) {
    nativePort.postMessage({ type });
  }
}

function connectNativeHost() {
  try {
    nativePort = browserApi.runtime.connectNative(NATIVE_HOST);
  } catch (err) {
    console.warn("[FocusBear] connectNative threw: ", err);
    scheduleReconnect();
    return;
  }

  const browserName = typeof browser != "undefined" ? "firefox" : "chrome";
  nativePort.postMessage({ type: "PING", browser: browserName });

  nativePort.onMessage.addListener((message: any) => {
    if (message.type === "BLOCKLIST_RESPONSE" || message.type === "BLOCKLIST_UPDATE") {
      const blocklist = blocklistFromUpdate(message.data);
      if (!blocklist) {
        console.warn("[FocusBear] ignoring malformed blocklist message:", message.type);
        return;
      }
      browserApi.storage.local.set({ blocklist }, () => {
        console.log("[FocusBear] blocklist synced: ", blocklist.length, "entries");
      });
    } else if (message.type === SESSION_EVENT.START) {
      sessionGeneration++;
      const focusSessionState = buildSessionStateFromApp(message);
      browserApi.alarms.clear(ALARM_FOCUS_WORK);
      browserApi.alarms.clear(ALARM_FOCUS_BREAK);
      browserApi.storage.local.set({ focusSessionState }, () => {
        browserApi.alarms.create(phaseEndAlarmName(focusSessionState), {
          when: focusSessionState.endTime,
        });
        console.log("[FocusBear] Session started from app:", message.intention);
      });
    } else if (message.type === SESSION_EVENT.PAUSE) {
      browserApi.storage.local.get("focusSessionState", (data) => {
        const state = data.focusSessionState;
        if (!state) return;
        const updated = { ...state, isRunning: false, timeLeft: computeTimeLeft(state) };
        browserApi.storage.local.set({ focusSessionState: updated });
        browserApi.alarms.clear(ALARM_FOCUS_WORK);
        browserApi.alarms.clear(ALARM_FOCUS_BREAK);
        console.log("[FocusBear] Session paused from app");
      });
    } else if (message.type === SESSION_EVENT.RESUME) {
      browserApi.storage.local.get("focusSessionState", (data) => {
        const prev = data.focusSessionState;
        if (!prev || prev.isRunning) return;

        const resumed = buildResumedSessionState(prev);
        browserApi.storage.local.set({ focusSessionState: resumed }, () => {
          browserApi.alarms.create(phaseEndAlarmName(resumed), { when: resumed.endTime });
          console.log("[FocusBear] Session resumed from app");
        });
      });
    } else if (message.type === SESSION_EVENT.CANCEL) {
      handleSessionCancelFromApp();
    }
  });

  nativePort.onDisconnect.addListener(() => {
    console.warn("[FocusBear] native host disconnected: ", browserApi.runtime.lastError);
    nativePort = null;
    scheduleReconnect();
  });

  nativePort.postMessage({ type: "GET_BLOCKLIST" });
}

// The Mac and Windows apps have no break: they end their session, with the same SESSION_CANCEL a
// user's stop sends, when the work period is over. That must not take the extension's break away.
function handleSessionCancelFromApp() {
  browserApi.storage.local.get("focusSessionState", ({ focusSessionState }) => {
    const breakToKeep = sessionStateAfterAppCancel(focusSessionState);
    if (!breakToKeep) {
      endSessionCancelledFromApp();
      return;
    }
    if (focusSessionState.onBreak) {
      browserApi.storage.local.set({ focusSessionState: breakToKeep });
      return;
    }
    browserApi.alarms.clear(ALARM_FOCUS_WORK);
    startBreak(breakToKeep);
  });
}

function endSessionCancelledFromApp() {
  browserApi.alarms.clear(ALARM_FOCUS_WORK);
  browserApi.alarms.clear(ALARM_FOCUS_BREAK);
  browserApi.storage.local.remove("focusSessionState", () => {
    console.log("[FocusBear] Session cancelled from app");
  });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNativeHost();
  }, 5000);
}

function requestBlocklistRefresh() {
  if (nativePort) {
    nativePort.postMessage({ type: "GET_BLOCKLIST" });
  } else {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    connectNativeHost();
  }
}

connectNativeHost();

// ------------------------------------------------ Notifications ------------------------------------------------ //

function showNotification(id: string, title: string, message: string) {
  browserApi.notifications.create(id, {
    type: "basic",
    iconUrl: browserApi.runtime.getURL("icons/bearLogo.png"),
    title,
    message,
    priority: 2,
  });
}

// ------------------------------------------------ Alarms ------------------------------------------------ //
// browserApi.alarms are used to fire notifications even when the popup is closed.
// Service workers can be terminated by Chrome at any time; alarms persist and
// will wake the service worker when they fire.

const ALARM_UNFOCUS_PREFIX = "unfocus_";

browserApi.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_FOCUS_WORK) {
    readSessionAtAlarm((focusSessionState) => {
      if (!focusSessionState?.isRunning || focusSessionState.onBreak) return;
      startBreak(buildBreakState(focusSessionState));
    });
    return;
  }

  // Break ended - session complete
  if (alarm.name === ALARM_FOCUS_BREAK) {
    readSessionAtAlarm((focusSessionState) => {
      if (!focusSessionState?.isRunning || !focusSessionState.onBreak) return;

      requestSessionChangeInApp(SESSION_REQUEST.CANCEL, focusSessionState);
      browserApi.storage.local.remove("focusSessionState", () => {
        showNotification(
          "focus_session_done_" + Date.now(),
          "Focus session complete!",
          "Break is over! Time to plan your next move.",
        );
        console.log("[FocusBear] Focus session fully complete.");
      });
    });
    return;
  }

  // Unfocus timer ended for a specific domain
  if (alarm.name.startsWith(ALARM_UNFOCUS_PREFIX)) {
    const domain = alarm.name.slice(ALARM_UNFOCUS_PREFIX.length);
    browserApi.storage.local.get("unfocusData", ({ unfocusData }) => {
      if (!unfocusData?.[domain]) return;
      showNotification(
        "unfocus_done_" + domain + "_" + Date.now(),
        "Unfocus time is up!",
        "Your allowed time on " + domain + " has ended. Time to refocus!",
      );
      console.log("[FocusBear] Unfocus session expired for " + domain);
    });
    return;
  }
});

function startBreak(breakState: FocusSessionState) {
  browserApi.storage.local.set({ focusSessionState: breakState }, () => {
    browserApi.alarms.create(ALARM_FOCUS_BREAK, { when: breakState.endTime });
    showNotification(
      "focus_work_done_" + Date.now(),
      "Work phase complete!",
      "Nice work! Your break has started, let's take a step away from the screen.",
    );
    console.log("[FocusBear] Work phase done; break started.");
  });
}

// ------------------------------------------------ Focus Session State Management ------------------------------------------------//
// The Focus Session is the primary, blocking focus state, activated by the Focus Timer.

browserApi.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "startFocusSession") {
    const { workDuration, breakDuration, onBreak, task } = request;

    sessionGeneration++;
    const focusSessionState = buildFocusSessionState({
      workDuration,
      breakDuration,
      onBreak,
      task,
    });
    const { endTime } = focusSessionState;

    // Clear any previous focus alarms before starting fresh
    browserApi.alarms.clear(ALARM_FOCUS_WORK);
    browserApi.alarms.clear(ALARM_FOCUS_BREAK);

    browserApi.storage.local.set({ focusSessionState }, () => {
      browserApi.alarms.create(phaseEndAlarmName(focusSessionState), { when: endTime });

      // Alert the application as well
      if (!onBreak && nativePort) {
        nativePort.postMessage({
          type: SESSION_REQUEST.START,
          durationSeconds: workDuration,
          breakSeconds: breakDuration,
          task: task || "",
        });
      }

      requestBlocklistRefresh();

      sendResponse({ success: true });
    });

    return true;
  }

  if (request.action === "pauseFocusSession") {
    browserApi.storage.local.get("focusSessionState", (data) => {
      const state = data.focusSessionState;
      if (state) {
        const updated = { ...state, isRunning: false, timeLeft: computeTimeLeft(state) };
        browserApi.storage.local.set({ focusSessionState: updated });
        // Cancel alarms while paused, re-created on resume
        browserApi.alarms.clear(ALARM_FOCUS_WORK);
        browserApi.alarms.clear(ALARM_FOCUS_BREAK);

        requestSessionChangeInApp(SESSION_REQUEST.PAUSE, state);
      }
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.action === "resumeFocusSession") {
    browserApi.storage.local.get("focusSessionState", (data) => {
      const prev = data.focusSessionState;
      if (prev && !prev.isRunning && prev.timeLeft) {
        const focusSessionState = buildResumedSessionState(prev);
        const { endTime } = focusSessionState;
        browserApi.storage.local.set({ focusSessionState }, () => {
          browserApi.alarms.create(phaseEndAlarmName(focusSessionState), { when: endTime });

          requestSessionChangeInApp(SESSION_REQUEST.RESUME, focusSessionState);
        });
      }
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.action === "resetFocusSession") {
    browserApi.alarms.clear(ALARM_FOCUS_WORK);
    browserApi.alarms.clear(ALARM_FOCUS_BREAK);
    browserApi.storage.local.get("focusSessionState", ({ focusSessionState }) => {
      browserApi.storage.local.remove("focusSessionState", () => {
        requestSessionChangeInApp(SESSION_REQUEST.CANCEL, focusSessionState);
        sendResponse({ success: true });
      });
    });
    return true;
  }

  if (request.action === CHECK_PAGE_BLOCKED_ACTION) {
    browserApi.storage.local.get(
      ["focusSessionState", "blocklist"],
      ({ focusSessionState, blocklist }) => {
        const response: PageBlockCheckResponse = {
          blocked:
            isFocusActive(focusSessionState) && urlIsBlocklisted(request.url, blocklist).blocked,
        };
        sendResponse(response);
      },
    );
    return true;
  }

  if (request.action === "getFocusSessionState") {
    browserApi.storage.local.get("focusSessionState", (data) => {
      sendResponse({ state: data.focusSessionState || null });
    });
    return true;
  }
});

// ----------------------------- Blocklist Enforcement ----------------------------- //
// Hard redirect any url that matches blocklisted string while in a Focus Session
// Redirects to blocked.html

const BLOCKED_PAGE = browserApi.runtime.getURL("blocked.html");

function maybeBlockTab(tabId: number, url: string | undefined) {
  if (!url) return;
  if (url.startsWith(BLOCKED_PAGE)) return; // already blocked

  browserApi.storage.local.get(
    ["focusSessionState", "blocklist"],
    ({ focusSessionState, blocklist }) => {
      if (!isFocusActive(focusSessionState)) return;
      const { blocked, host } = urlIsBlocklisted(url, blocklist);
      if (!blocked) return;
      browserApi.tabs.update(tabId, { url: buildBlockedUrl(BLOCKED_PAGE, host) }).catch((err) => {
        console.warn("[FocusBear] failed to redirect blocked tab:", err);
      });
    },
  );
}

// Catch new navigations as they happen.
browserApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const candidate = changeInfo.url || (changeInfo.status === "loading" ? tab.url : undefined);
  if (candidate) {
    maybeBlockTab(tabId, candidate);
  }
});

// When the focus session starts (or the blocklist changes mid-session), sweep
// every open tab and redirect any that should now be blocked.
function sweepAllTabs() {
  browserApi.tabs.query({}, (tabs) => {
    for (const t of tabs) {
      if (t.id !== undefined && t.url) {
        maybeBlockTab(t.id, t.url);
      }
    }
  });
}

browserApi.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.focusSessionState || changes.blocklist) {
    sweepAllTabs();
  }

  // Manage unfocus session alarms whenever unfocusData changes
  if (changes.unfocusData) {
    const oldData = (changes.unfocusData.oldValue as Record<string, any>) || {};
    const newData = (changes.unfocusData.newValue as Record<string, any>) || {};

    // Clear alarms for sessions that were removed (manually completed or expired)
    for (const domain of Object.keys(oldData)) {
      if (!newData[domain]) {
        browserApi.alarms.clear(ALARM_UNFOCUS_PREFIX + domain);
      }
    }

    // Create alarms for newly added unfocus sessions
    for (const [domain, data] of Object.entries(newData)) {
      if (!oldData[domain]) {
        const { unfocusStart, unfocusDuration } = data as {
          unfocusStart: number;
          unfocusDuration: number;
        };
        const endTime = unfocusStart + unfocusDuration * 60 * 1000;
        if (endTime > Date.now()) {
          browserApi.alarms.create(ALARM_UNFOCUS_PREFIX + domain, { when: endTime });
          console.log("[FocusBear] Unfocus alarm set for " + domain);
        }
      }
    }
  }
});

export {};
