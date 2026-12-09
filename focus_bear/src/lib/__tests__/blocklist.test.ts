import { describe, it, expect } from "vitest";
import {
  urlIsBlocklisted,
  buildBlockedUrl,
  blocklistFromUpdate,
  normalizeHost,
  hostMatchesBlocklistEntry,
} from "../blocklist.js";

// ─── urlIsBlocklisted ─────────────────────────────────────────────────────────

describe("urlIsBlocklisted", () => {
  it("blocks an exact hostname match", () => {
    expect(urlIsBlocklisted("https://reddit.com/r/all", ["reddit.com"])).toEqual({
      blocked: true,
      host: "reddit.com",
    });
  });

  it("blocks a subdomain when the parent domain is listed", () => {
    expect(urlIsBlocklisted("https://www.reddit.com/r/all", ["reddit.com"])).toEqual({
      blocked: true,
      host: "www.reddit.com",
    });
  });

  it("returns blocked=false for a non-matching URL", () => {
    expect(urlIsBlocklisted("https://github.com", ["reddit.com", "twitter.com"])).toEqual({
      blocked: false,
      host: "github.com",
    });
  });

  it("returns blocked=false for an empty blocklist", () => {
    expect(urlIsBlocklisted("https://reddit.com", [])).toEqual({ blocked: false, host: "" });
  });

  it("returns blocked=false for an undefined blocklist", () => {
    expect(urlIsBlocklisted("https://reddit.com", undefined)).toEqual({ blocked: false, host: "" });
  });

  it("does not block non-http protocols (e.g. chrome-extension://)", () => {
    expect(urlIsBlocklisted("chrome-extension://abc123/popup.html", ["abc123"])).toEqual({
      blocked: false,
      host: "abc123",
    });
  });

  it("returns blocked=false for a malformed URL", () => {
    expect(urlIsBlocklisted("not-a-url", ["reddit.com"])).toEqual({ blocked: false, host: "" });
  });

  it("skips empty-string entries in the blocklist", () => {
    expect(urlIsBlocklisted("https://reddit.com", ["", "reddit.com"])).toEqual({
      blocked: true,
      host: "reddit.com",
    });
  });

  it("blocks the first match when multiple entries match", () => {
    const result = urlIsBlocklisted("https://youtube.com/shorts", ["reddit.com", "youtube.com"]);
    expect(result.blocked).toBe(true);
    expect(result.host).toBe("youtube.com");
  });

  it("keeps matching a keyword entry anywhere in the hostname", () => {
    expect(urlIsBlocklisted("https://www.netflix.com/browse", ["netflix"])).toEqual({
      blocked: true,
      host: "www.netflix.com",
    });
  });

  it("does not block a site whose name merely ends with a listed domain", () => {
    expect(urlIsBlocklisted("https://www.netflix.com/browse", ["x.com"]).blocked).toBe(false);
  });

  it("does not block a page that only mentions a listed domain in its path or query", () => {
    expect(urlIsBlocklisted("https://example.org/?next=reddit.com", ["reddit.com"]).blocked).toBe(
      false,
    );
  });
});

// ─── hostMatchesBlocklistEntry ────────────────────────────────────────────────

describe("hostMatchesBlocklistEntry", () => {
  it.each([
    ["x.com", "x.com"],
    ["www.x.com", "x.com"],
    ["mobile.x.com", "x.com"],
    ["X.COM", "x.com"],
    ["x.com.", "x.com"],
    ["x.com", "X.com"],
    ["x.com", "www.x.com"],
    ["x.com", "https://x.com/home"],
    ["x.com", "http://www.x.com:8080/"],
    ["x.com", "*.x.com"],
    ["x.com", " x.com. "],
    ["old.reddit.com", "reddit.com/r/all?sort=new"],
    ["news.ycombinator.com", "news"],
    ["www.netflix.com", "Netflix"],
    ["www.com", "www.com"],
  ])("%s is covered by the entry %s", (host, entry) => {
    expect(hostMatchesBlocklistEntry(host, entry)).toBe(true);
  });

  it.each([
    ["netflix.com", "x.com"],
    ["dropbox.com", "x.com"],
    ["www.xbox.com", "x.com"],
    ["fedex.com", "x.com"],
    ["reddit.com", "t.co"],
    ["microsoft.com", "t.co"],
    ["ikea.com", "ea.com"],
    ["x.com.evil.example", "x.com"],
    ["x.co", "x.com"],
    ["com", "x.com"],
    ["reddit.com", "old.reddit.com"],
    ["example.com", "www.com"],
    ["reddit.com", ""],
    ["reddit.com", "   "],
    ["reddit.com", "https://"],
  ])("%s is not covered by the entry %s", (host, entry) => {
    expect(hostMatchesBlocklistEntry(host, entry)).toBe(false);
  });
});

// ─── normalizeHost ────────────────────────────────────────────────────────────

describe("normalizeHost", () => {
  it.each([
    ["Reddit.com", "reddit.com"],
    ["https://www.reddit.com/r/all", "reddit.com"],
    ["www.reddit.com.", "reddit.com"],
    ["user:secret@reddit.com:8443/path", "reddit.com"],
    ["reddit.com?tab=hot", "reddit.com"],
    ["*.reddit.com", "reddit.com"],
    ["www.com", "www.com"],
    ["netflix", "netflix"],
    ["  ", ""],
  ])("reduces %s to %s", (value, host) => {
    expect(normalizeHost(value)).toBe(host);
  });
});

// ─── buildBlockedUrl ──────────────────────────────────────────────────────────

describe("buildBlockedUrl", () => {
  const BASE = "chrome-extension://abc123/blocked.html";

  it("appends the host as a query param", () => {
    expect(buildBlockedUrl(BASE, "reddit.com")).toBe(`${BASE}?d=reddit.com`);
  });

  it("URL-encodes special characters in the host", () => {
    expect(buildBlockedUrl(BASE, "some site.com")).toBe(`${BASE}?d=some%20site.com`);
  });

  it("URL-encodes a hostname with slashes", () => {
    expect(buildBlockedUrl(BASE, "bad/host")).toBe(`${BASE}?d=bad%2Fhost`);
  });
});

// ─── blocklistFromUpdate ──────────────────────────────────────────────────────

describe("blocklistFromUpdate", () => {
  it("replaces the list, so a site removed in the app is no longer blocked", () => {
    const before = blocklistFromUpdate(["reddit.com", "youtube.com"]);
    expect(urlIsBlocklisted("https://www.youtube.com/", before ?? []).blocked).toBe(true);

    const after = blocklistFromUpdate(["reddit.com"]);
    expect(after).toEqual(["reddit.com"]);
    expect(urlIsBlocklisted("https://www.youtube.com/", after ?? []).blocked).toBe(false);
    expect(urlIsBlocklisted("https://www.reddit.com/", after ?? []).blocked).toBe(true);
  });

  it("returns an empty list when the app clears every site", () => {
    expect(blocklistFromUpdate([])).toEqual([]);
  });

  it("returns null for a malformed payload so the stored list is kept", () => {
    expect(blocklistFromUpdate(undefined)).toBeNull();
    expect(blocklistFromUpdate("reddit.com")).toBeNull();
  });

  it("drops entries that are not strings", () => {
    expect(blocklistFromUpdate(["reddit.com", 42, null])).toEqual(["reddit.com"]);
  });
});
