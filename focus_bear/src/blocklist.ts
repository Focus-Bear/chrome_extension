import type { PageBlockCheckRequest, PageBlockCheckResponse } from "./lib/blocklist.js";

declare const browser: typeof chrome | undefined;
export const browserApi: typeof chrome =
  typeof browser !== "undefined" ? (browser as typeof chrome) : chrome;

(() => {
  const browserApi = chrome;

  function redirectToBlockedPage(host: string) {
    const blockedUrl = browserApi.runtime.getURL("blocked.html") + "?d=" + encodeURIComponent(host);
    // Stop any ongoing parsing/loading first.
    try {
      window.stop();
    } catch {
      /* ignore */
    }
    window.location.replace(blockedUrl);
  }

  function maybeBlockNow() {
    // Skip the extension's own blocked page.
    const blockedPrefix = browserApi.runtime.getURL("blocked.html");
    if (window.location.href.startsWith(blockedPrefix)) return;

    // Content scripts are classic scripts: a runtime import would break them, so the background
    // does the matching and the action name is checked against its type instead of imported.
    const request: PageBlockCheckRequest = {
      action: "checkPageBlocked",
      url: window.location.href,
    };
    browserApi.runtime.sendMessage(request, (response: PageBlockCheckResponse | undefined) => {
      // Reading lastError marks a missing reply (background restarting) as handled.
      if (browserApi.runtime.lastError || !response?.blocked) return;
      redirectToBlockedPage(window.location.hostname);
    });
  }

  maybeBlockNow();

  // React to mid-session blocklist edits or focus state changes.
  browserApi.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.focusSessionState || changes.blocklist) {
      maybeBlockNow();
    }
  });
})();
