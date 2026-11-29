/**
 * Turn the Zoom URL families Arctic stores into the direct WEB-CLIENT join
 * route (`/wc/join/<id>`), which is the one shape that opens the browser
 * client without the launcher interstitial.
 *
 * Why it matters here more than it does on Teams: a plain `/j/<id>` link does
 * not render a meeting at all. It renders a launcher page that tries to open
 * the native Zoom app, and only offers "Join from Your Browser" as a link —
 * sometimes below the fold, sometimes only after the app-launch attempt times
 * out, and on some accounts not at all (the web client can be disabled). The
 * join module still clicks that link when it finds one, but starting on
 * `/wc/join/` skips the whole negotiation.
 *
 * Deliberately best-effort, like `normalizeTeamsJoinUrl`: Zoom introduces URL
 * shapes independently of this bot's releases, so an unknown shape is returned
 * unchanged and the in-page fallback has to carry it.
 */

/** Zoom meeting ids are 9-11 digits; webinar ids are the same shape. */
const MEETING_ID = /^\d{9,11}$/;
/** `/wc/<id>`, `/wc/<id>/join` and `/wc/<id>/start` — the id-first web-client paths. */
const WC_ID_PATH = /^\/wc\/(\d{9,11})(?:\/(?:join|start))?\/?$/;

export function normalizeZoomJoinUrl(original: string): string {
  const parsed = parseZoomUrl(original);
  if (!parsed) return original;
  const { url, host } = parsed;

  // Already the web client. `/wc/<id>/join` is the older spelling of the same
  // route; fold it onto the current one so everything downstream sees one shape.
  // `/wc/<id>/start` is what the host's own browser tab shows once they started
  // the call (the link people copy out of the address bar). Opened signed-out it
  // renders a bare passcode form that ignores `pwd`, so it joins as a guest too.
  if (url.pathname === "/wc/join" || url.pathname.startsWith("/wc/join/")) {
    const id = url.pathname.split("/")[3] || "";
    return MEETING_ID.test(id) ? webClientUrl(host, id, url.searchParams) : original;
  }
  const legacyWc = url.pathname.match(WC_ID_PATH);
  if (legacyWc) return webClientUrl(host, legacyWc[1], url.searchParams);

  // `/j/` (meeting), `/w/` (webinar) and `/s/` (the host's own start link —
  // joining it as a participant is what the bot wants) all carry the id in the
  // same position.
  const numbered = url.pathname.match(/^\/(?:j|w|s)\/(\d{9,11})\/?$/);
  if (numbered) return webClientUrl(host, numbered[1], url.searchParams);

  // Personal-link rooms (`/my/<vanity>`) resolve to an id only server-side, and
  // the vanity segment is not a meeting id. Leave the redirect to Zoom.
  return original;
}

/**
 * The id a normalized link joins, for logs and diagnostics. Never the passcode:
 * `pwd` is the meeting's secret and does not belong in a log line.
 */
export function zoomMeetingId(value: string): string | null {
  const parsed = parseZoomUrl(value);
  if (!parsed) return null;
  const path = parsed.url.pathname;
  const wc = path.match(/^\/wc\/join\/(\d{9,11})\/?$/) || path.match(WC_ID_PATH);
  if (wc) return wc[1];
  const numbered = path.match(/^\/(?:j|w|s)\/(\d{9,11})\/?$/);
  return numbered ? numbered[1] : null;
}

/**
 * Accepts both `https://` links and the `zoommtg://` deep link people paste out
 * of calendar invites, whose meeting id lives in `confno` rather than the path.
 */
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
 * Carry the query through untouched. `pwd` is the embedded passcode and is the
 * difference between a join and a passcode prompt nobody can answer; `tk` is
 * the webinar registrant token, and unknown params are Zoom's business.
 */
function webClientUrl(host: string, id: string, params: URLSearchParams): string {
  const url = new URL(`https://${host}/wc/join/${id}`);
  for (const [key, value] of params) url.searchParams.append(key, value);
  return url.toString();
}
