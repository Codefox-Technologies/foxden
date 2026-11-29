/**
 * Turn the Teams URL families Arctic stores into their direct anonymous web
 * join routes. The direct work/school v2 route bypasses the native-client
 * launcher (and its browser-external "Open Microsoft Teams?" prompt).
 *
 * A join that carries the bot's signed-in Microsoft 365 account passes
 * `anonymous: false`: the same routes then open the signed-in prejoin screen
 * rather than the guest one.
 *
 * This is deliberately best-effort. Teams introduces URL shapes independently
 * of the bot release, so an unknown shape is returned unchanged and the join
 * module can still use its in-page "Continue on this browser" fallback.
 */
export function normalizeTeamsJoinUrl(
  original: string,
  { anonymous = true }: { anonymous?: boolean } = {},
): string {
  let parsed: URL;
  try {
    parsed = new URL(original);
  } catch {
    return original;
  }

  if (parsed.pathname === "/v2/" && parsed.searchParams.get("meetingjoin") === "true") {
    return original;
  }

  const host = parsed.hostname.toLowerCase();
  const work = host === "teams.microsoft.com" || host.endsWith(".teams.microsoft.com");
  const consumer = host === "teams.live.com" || host.endsWith(".teams.live.com");
  if (!work && !consumer) return original;

  const tokenFragment = identificationTokenFragment(parsed.hash);

  if (parsed.pathname.startsWith("/dl/launcher/")) {
    const embedded = parsed.searchParams.get("url");
    if (!embedded) return original;
    const unwrapped = launcherTarget(embedded, consumer ? "https://teams.live.com" : "https://teams.microsoft.com");
    if (!unwrapped) return original;
    if (!isKnownTeamsJoinShape(unwrapped)) return original;
    const normalized = normalizeTeamsJoinUrl(unwrapped, { anonymous });
    return tokenFragment ? attachTokenFragment(normalized, tokenFragment) : normalized;
  }

  if (parsed.pathname.includes("/light-meetings/launch")) {
    const unwrapped = lightMeetingTarget(parsed, consumer);
    if (!unwrapped) return original;
    const normalized = normalizeTeamsJoinUrl(unwrapped, { anonymous });
    return tokenFragment ? attachTokenFragment(normalized, tokenFragment) : normalized;
  }

  if (work && /^\/l\/meetup-join\/[^/]+\/\d+\/?$/.test(parsed.pathname)) {
    const route = `${parsed.pathname}${withAnon(parsed.search, anonymous)}`;
    return withToken(
      `https://teams.microsoft.com/v2/?meetingjoin=true#${route}`,
      tokenFragment,
    );
  }

  if (parsed.pathname.match(/^\/meet\/\d+\/?$/)) {
    const route = `${parsed.pathname.replace(/\/$/, "")}${withAnon(parsed.search, anonymous)}`;
    if (work) {
      return withToken(
        `https://teams.microsoft.com/v2/?meetingjoin=true#${route}`,
        tokenFragment,
      );
    }
    return withToken(`https://teams.live.com${route}`, tokenFragment);
  }

  return original;
}

function launcherTarget(value: string, origin: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const target = new URL(trimmed);
      const host = target.hostname.toLowerCase();
      const isTeams =
        host === "teams.microsoft.com" ||
        host.endsWith(".teams.microsoft.com") ||
        host === "teams.live.com" ||
        host.endsWith(".teams.live.com");
      return isTeams ? target.toString() : null;
    } catch {
      return null;
    }
  }

  // Launcher params normally look like `/_#/meet/...` or
  // `/_#/l/meetup-join/...`. The `_` prefix belongs to the launcher shell;
  // everything after `#` is the actual meeting route.
  const hashRoute = trimmed.indexOf("#/");
  const route = hashRoute >= 0 ? trimmed.slice(hashRoute + 1) : trimmed.replace(/^\/_/, "");
  if (!route.startsWith("/") || route.startsWith("//")) return null;
  try {
    return new URL(route, origin).toString();
  } catch {
    return null;
  }
}

function lightMeetingTarget(url: URL, consumer: boolean): string | null {
  const encoded = url.searchParams.get("coords");
  if (!encoded) return null;
  const coordinates = decodeCoordinates(encoded);
  if (!coordinates) return null;

  if (consumer) {
    const meetingCode = stringField(coordinates, "meetingCode");
    if (!meetingCode) return null;
    const passcode =
      stringField(coordinates, "passcode") || url.searchParams.get("p") || "";
    const query = passcode ? `?p=${encodeURIComponent(passcode)}` : "";
    return `https://teams.live.com/meet/${encodeURIComponent(meetingCode)}${query}`;
  }

  const conversationId = stringField(coordinates, "conversationId");
  const tenantId = stringField(coordinates, "tenantId");
  const messageId = stringField(coordinates, "messageId");
  if (!conversationId || !tenantId || !messageId) return null;

  const organizerId = stringField(coordinates, "organizerId");
  const context = organizerId
    ? { Tid: tenantId, Oid: organizerId }
    : { Tid: tenantId };
  return (
    `https://teams.microsoft.com/l/meetup-join/${conversationId}/${messageId}` +
    `?context=${encodeURIComponent(JSON.stringify(context))}`
  );
}

function decodeCoordinates(encoded: string): Record<string, unknown> | null {
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    try {
      return JSON.parse(decoded) as Record<string, unknown>;
    } catch {
      return JSON.parse(decodeURIComponent(decoded)) as Record<string, unknown>;
    }
  } catch {
    return null;
  }
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field === "string") return field.trim();
  if (typeof field === "number" && Number.isFinite(field)) return String(field);
  return "";
}

function withAnon(search: string, anonymous: boolean): string {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const parts = raw
    .split("&")
    .filter(Boolean)
    .filter((part) => !/^anon(?:=|$)/i.test(part));
  if (anonymous) parts.push("anon=true");
  return parts.length ? `?${parts.join("&")}` : "";
}

function isKnownTeamsJoinShape(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.pathname === "/v2/" && url.searchParams.get("meetingjoin") === "true") {
      return true;
    }
    if (/^\/l\/meetup-join\/[^/]+\/\d+\/?$/.test(url.pathname)) return true;
    return /^\/meet\/\d+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function identificationTokenFragment(hash: string): string | null {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!fragment) return null;
  return fragment.split("&").some((part) => part.startsWith("token="))
    ? fragment
    : null;
}

function withToken(url: string, fragment: string | null): string {
  if (!fragment) return url;
  return url.includes("#") ? `${url}&${fragment}` : `${url}#${fragment}`;
}

function attachTokenFragment(url: string, fragment: string): string {
  if (url.includes("#token=") || url.includes("&token=")) return url;
  return url.includes("#") ? `${url}&${fragment}` : `${url}#${fragment}`;
}
