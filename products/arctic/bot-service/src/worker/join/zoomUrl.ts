/**
 * A plain `/j/<id>` link opens a launcher for the native app, with "Join from Your Browser" sometimes hidden
 * or missing; `/wc/join/<id>` skips it. An unknown URL is returned unchanged: the join module can still click
 * the link.
 */

/** Webinar ids have the same shape. */
const MEETING_ID = /^\d{9,11}$/;
const WC_ID_PATH = /^\/wc\/(\d{9,11})(?:\/(?:join|start))?\/?$/;

export function normalizeZoomJoinUrl(original: string): string {
  const parsed = parseZoomUrl(original);
  if (!parsed) return original;
  const { url, host } = parsed;

  // `/wc/<id>/join` is the older spelling. `/wc/<id>/start` is the host's own address bar; opened signed out it
  // shows a passcode form that ignores `pwd`, so it joins as a guest too.
  if (url.pathname === "/wc/join" || url.pathname.startsWith("/wc/join/")) {
    const id = url.pathname.split("/")[3] || "";
    return MEETING_ID.test(id) ? webClientUrl(host, id, url.searchParams) : original;
  }
  const legacyWc = url.pathname.match(WC_ID_PATH);
  if (legacyWc) return webClientUrl(host, legacyWc[1], url.searchParams);

  // Meeting, webinar and the host's start link: joining the last as a participant is what the bot wants.
  const numbered = url.pathname.match(/^\/(?:j|w|s)\/(\d{9,11})\/?$/);
  if (numbered) return webClientUrl(host, numbered[1], url.searchParams);

  // `/my/<vanity>` holds no meeting id; only Zoom can resolve it.
  return original;
}

/** Never the passcode: `pwd` is a secret and does not belong in a log. */
export function zoomMeetingId(value: string): string | null {
  const parsed = parseZoomUrl(value);
  if (!parsed) return null;
  const path = parsed.url.pathname;
  const wc = path.match(/^\/wc\/join\/(\d{9,11})\/?$/) || path.match(WC_ID_PATH);
  if (wc) return wc[1];
  const numbered = path.match(/^\/(?:j|w|s)\/(\d{9,11})\/?$/);
  return numbered ? numbered[1] : null;
}

/** Also `zoommtg://` links from calendar invites, whose id is in `confno`. */
function parseZoomUrl(original: string): { url: URL; host: string } | null {
  let url: URL;
  try {
    url = new URL(original.trim());
  } catch {
    return null;
  }

  if (url.protocol === "zoommtg:" || url.protocol === "zoomus:") {
    const host = zoomHost(url.hostname) ? url.hostname.toLowerCase() : "zoom.us";
    const id = url.searchParams.get("confno") || "";
    if (!MEETING_ID.test(id)) return null;
    const rebuilt = new URL(`https://${host}/j/${id}`);
    for (const [key, value] of url.searchParams) {
      if (key !== "confno") rebuilt.searchParams.set(key, value);
    }
    return { url: rebuilt, host };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return zoomHost(host) ? { url, host } : null;
}

function zoomHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "zoom.us" || host.endsWith(".zoom.us");
}

/**
 * The query goes through untouched: `pwd` avoids a passcode prompt nobody can answer, and `tk` is a webinar
 * registrant's token.
 */
function webClientUrl(host: string, id: string, params: URLSearchParams): string {
  const url = new URL(`https://${host}/wc/join/${id}`);
  for (const [key, value] of params) url.searchParams.append(key, value);
  return url.toString();
}
