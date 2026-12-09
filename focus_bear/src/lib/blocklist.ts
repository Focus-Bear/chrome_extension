/**
 * The list to store for a BLOCKLIST_UPDATE / BLOCKLIST_RESPONSE. Every app (Mac, Windows, Linux)
 * sends its complete current list, so it replaces the stored one; merging kept removed sites
 * blocked forever. A payload that is not a list returns null so the caller ignores it instead of
 * wiping the user's blocklist.
 */
export function blocklistFromUpdate(data: unknown): string[] | null {
  if (!Array.isArray(data)) return null;
  return data.filter((entry): entry is string => typeof entry === "string");
}

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//;
const PATH_START_PATTERN = /[/?#]/;
const USER_INFO_SEPARATOR = "@";
const PORT_PATTERN = /:\d+$/;
const WILDCARD_PATTERN = /\*/g;
const EDGE_DOTS_PATTERN = /^\.+|\.+$/g;
const WWW_PREFIX = "www.";
const LABEL_SEPARATOR = ".";

/**
 * Asked by the blocklist content script, answered by the background script. Content scripts are
 * classic scripts and cannot import the shared matcher, so the background decides for them.
 */
export const CHECK_PAGE_BLOCKED_ACTION = "checkPageBlocked";
export type PageBlockCheckRequest = { action: typeof CHECK_PAGE_BLOCKED_ACTION; url: string };
export type PageBlockCheckResponse = { blocked: boolean };

/**
 * Reduce a hostname or a block-list entry to a bare host: "https://WWW.Reddit.com./r/all" becomes
 * "reddit.com". Entries come from the popup and from the desktop apps, which store them with
 * schemes, paths, ports, wildcards and a leading "www.".
 */
export function normalizeHost(value: string): string {
  const withoutScheme = value.trim().toLowerCase().replace(SCHEME_PATTERN, "");
  const authority = withoutScheme.split(PATH_START_PATTERN)[0];
  const host = authority
    .slice(authority.lastIndexOf(USER_INFO_SEPARATOR) + 1)
    .replace(PORT_PATTERN, "")
    .replace(WILDCARD_PATTERN, "")
    .replace(EDGE_DOTS_PATTERN, "");
  if (!host.startsWith(WWW_PREFIX)) return host;
  const withoutWww = host.slice(WWW_PREFIX.length);
  // "www.com" is a site of its own; stripping it would leave the keyword "com".
  return withoutWww.includes(LABEL_SEPARATOR) ? withoutWww : host;
}

/**
 * Whether a block-list entry covers a hostname. A domain ("x.com") covers itself and its
 * subdomains only; matching it as a substring also blocked netflix.com and dropbox.com. An entry
 * without a dot ("netflix", "news") is a keyword from the desktop app's categories and still
 * matches any hostname that contains it.
 */
export function hostMatchesBlocklistEntry(host: string, entry: string): boolean {
  const site = normalizeHost(entry);
  if (!site) return false;
  const normalizedHost = normalizeHost(host);
  if (!site.includes(LABEL_SEPARATOR)) return normalizedHost.includes(site);
  return normalizedHost === site || normalizedHost.endsWith(LABEL_SEPARATOR + site);
}

/** Check whether a URL's hostname matches any entry in the blocklist. */
export function urlIsBlocklisted(
  url: string,
  blocklist: string[] | undefined,
): { blocked: boolean; host: string } {
  if (!blocklist || blocklist.length === 0) return { blocked: false, host: "" };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { blocked: false, host: parsed.hostname };
    }
    const host = parsed.hostname;
    const blocked = blocklist.some((entry) => hostMatchesBlocklistEntry(host, entry));
    return { blocked, host };
  } catch {
    return { blocked: false, host: "" };
  }
}

/** Build the redirect URL for a blocked site. blockedPage is chrome.runtime.getURL("blocked.html"). */
export function buildBlockedUrl(blockedPage: string, host: string): string {
  return blockedPage + "?d=" + encodeURIComponent(host);
}
