import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { NextResponse } from "next/server";
import type { SessionCtx } from "./auth";
import type { CalendarEvent } from "./calendar";
import { CalendarNeedsReconnectError } from "./calendar-shared";
import { configuredProviders, getValidAccessToken, listAllUpcomingEventsFor } from "./calendar-provider";
import { getCalendarConnection, getUsersByEmails } from "./db";
import { publish } from "./live";
import {
  fetchContacts,
  fetchDirectoryPeople,
  fetchMicrosoftDirectoryPhotos,
  hasPhotoScope,
  upsertPeopleImages,
  type ImageSource,
} from "./people-images";
import { syncOneConnection } from "./sync";
import { domainOf } from "./tenancy";

/**
 * The calendar routes' rules, moved out of the route files so the web app and
 * the MCP tools (lib/mcp-calendar.ts) run the same code. Each takes the
 * caller's session (and the request the route received) and answers with the
 * route's own response; the route only resolves the session.
 */

/**
 * Read-through calendar-events endpoint for CalendarView. Fetches the
 * connection's primary-calendar events for the visible window — through
 * whichever provider it authenticates against — then hydrates attendee rows
 * with any matching `users` records so the client can render org avatars +
 * displayName without a second round-trip.
 *
 * Response shape is stable-on-200: connection loss / a provider 429 / a
 * provider 5xx all return 200 with `events: []` + a discriminator, so the
 * client renders a calm empty state instead of an error banner. The exception
 * is a refresh token the provider refused for good: `needs_reconnect` plus a
 * `reconnectUrl`, because waiting will not fix that one.
 */

const DAY_MS = 86_400_000;
const MAX_WINDOW_MS = 45 * DAY_MS;

/**
 * Heuristic: the helper throws a plain `Error("Google Calendar list failed
 * (429): …")` today. Match on the status number or the word "rate" so a future
 * SDK swap that surfaces `TooManyRequests`-style messages still classifies.
 *
 * This is provider-neutral as written and deliberately left alone: every
 * Microsoft Graph throw embeds its own `(${resp.status})` for exactly this
 * reason. Graph's other throttle answer, `503` with a `Retry-After`, falls
 * through to `provider_error` — accepted, because both discriminators render
 * the same calm empty state.
 */
function detectRateLimit(err: unknown): boolean {
  if (err instanceof ProviderApiError) return err.kind === "rate_limited";
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("429") || /rate/i.test(msg);
}


export async function calendarEventsRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  // 1. Parse + validate the window.
  const search = new URL(req.url).searchParams;
  const fromParam = search.get("from");
  const toParam = search.get("to");
  if (!fromParam || !toParam) {
    return NextResponse.json({ error: "from and to are required" }, { status: 400 });
  }
  const fromDate = new Date(fromParam);
  const toDate = new Date(toParam);
  const fromMs = fromDate.getTime();
  let toMs = toDate.getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
    return NextResponse.json({ error: "from and to must be valid ISO dates with to > from" }, { status: 400 });
  }
  // 2. Server-side clamp to 45 days so a bad cursor can't fan out.
  if (toMs - fromMs > MAX_WINDOW_MS) toMs = fromMs + MAX_WINDOW_MS;


  // 4-5. No connection → 200 with the Connect-CTA payload (client renders empty).
  const conn = await getCalendarConnection(ctx.userId);
  if (!conn) {
    return NextResponse.json({
      events: [],
      connected: false,
      oauthConfigured: Object.values(configuredProviders()).some(Boolean),
      googleEmail: null,
      lastSyncedAt: null,
    });
  }

  // 6. Provider fetch — never leak attendee PII on the error path. The
  // dispatcher derives the org domain from the connection itself, so there is
  // no `domainOf(conn.googleEmail)` here any more.
  let events: CalendarEvent[];
  try {
    const accessToken = await getValidAccessToken(conn);
    events = await listAllUpcomingEventsFor(conn, accessToken, {
      fromISO: new Date(fromMs).toISOString(),
      toISO: new Date(toMs).toISOString(),
    });
  } catch (err) {
    // A refused refresh token is not an outage: the user has to reconnect, so
    // it gets its own discriminator and the consent route instead of the calm
    // empty state. `getValidAccessToken` already logged it once.
    if (err instanceof CalendarNeedsReconnectError) {
      return NextResponse.json({
        events: [],
        connected: true,
        oauthConfigured: true,
        googleEmail: conn.googleEmail,
        lastSyncedAt: conn.lastSyncedAt ?? null,
        error: "needs_reconnect",
        // A calendar link is reconnected by pasting a fresh one in Settings.
        reconnectUrl:
          conn.provider === "ics"
            ? "/settings/calendar"
            : conn.provider === "microsoft"
              ? "/api/calendar/connect?provider=microsoft"
              : "/api/calendar/connect",
      });
    }
    // Log only the classification + user id — never event titles, attendee
    // emails, or the raw error body (both providers echo the request in theirs).
    const kind = detectRateLimit(err) ? "rate_limited" : "provider_error";
    console.error(`[calendar/events] provider fetch failed for user=${ctx.userId} kind=${kind}`);
    return NextResponse.json({
      events: [],
      connected: true,
      oauthConfigured: true,
      googleEmail: conn.googleEmail,
      lastSyncedAt: conn.lastSyncedAt ?? null,
      error: kind,
    });
  }

  // 7. Cross-reference attendees against the users table in ONE batched query.
  const emailsLower = new Set<string>();
  for (const e of events) {
    for (const a of e.attendees) emailsLower.add(a.email.toLowerCase());
  }
  if (emailsLower.size > 0) {
    const rows = await getUsersByEmails([...emailsLower], ctx.orgId);
    const byEmail = new Map(rows.map((r) => [r.email.toLowerCase(), r]));
    for (const e of events) {
      for (const a of e.attendees) {
        const u = byEmail.get(a.email.toLowerCase());
        if (!u) continue;
        a.userId = u.id;
        // Never overwrite the calendar's displayName; only fill when missing.
        if (!a.displayName && u.name) a.displayName = u.name;
        if (u.image) a.image = u.image;
      }
    }
  }

  // 8. Enriched payload.
  return NextResponse.json({
    events,
    connected: true,
    oauthConfigured: true,
    googleEmail: conn.googleEmail,
    lastSyncedAt: conn.lastSyncedAt ?? null,
  });
}

/**
 * On-demand, user-scoped variant of the calendar auto-join sweep. Same engine
 * as the cron (`runCalendarSync`), scoped to the caller's connection so the
 * Sync button in the UI is a one-click surface for "refresh my calendar now
 * and pick up new photos while you're at it."
 *
 * Always returns JSON — never redirects. Disconnected → `{ needsAuth, connectUrl }`
 * so the client can navigate to the provider's consent screen itself. Missing
 * directory scope is reported as `missing: ["directory"]` but does NOT block
 * the calendar sync (it succeeds; photos just don't refresh). Sub-op errors
 * fail-open: a broken photo import doesn't crash the whole handler.
 */
export async function syncCalendarNowRoute(ctx: SessionCtx): Promise<Response> {

  const conn = await getCalendarConnection(ctx.userId);
  if (!conn) {
    // There is no stored provider to reconnect, so the bounce targets whatever
    // this deployment actually configured. Google stays the unqualified
    // default — a Google install gets the same URL it got before Microsoft
    // existed — and a Microsoft-only install gets its own, where a bare
    // `/connect` would 400 on the default-to-Google branch.
    const providers = configuredProviders();
    return NextResponse.json({
      ok: false,
      needsAuth: true,
      missing: ["calendar"],
      connectUrl:
        !providers.google && providers.microsoft
          ? "/api/calendar/connect?provider=microsoft"
          : "/api/calendar/connect",
    });
  }

  const startedAt = Date.now();
  let calendar: {
    created: number;
    updated: number;
    cancelled: number;
    dispatched: number;
    errors: number;
  } = { created: 0, updated: 0, cancelled: 0, dispatched: 0, errors: 0 };
  let photos:
    | { imported?: number; source_breakdown?: Record<string, number>; error?: string }
    | undefined;

  try {
    const result = await syncOneConnection(conn);
    calendar = {
      created: result.created,
      updated: result.updated,
      cancelled: result.cancelled,
      dispatched: result.dispatched,
      errors: result.errors.length,
    };
  } catch (err) {
    console.error(
      `[sync-now] calendar failed org=${ctx.orgId} err=${err instanceof Error ? err.name : "unknown"}`
    );
    calendar = { created: 0, updated: 0, cancelled: 0, dispatched: 0, errors: 1 };
  }

  const provider = conn.provider ?? "google";
  const hasDirectoryScope = hasPhotoScope(conn);
  const missing: string[] = [];
  // Google and Microsoft each have a directory a person can grant; an ICS
  // feed has none, so reporting it missing would advertise a permission the
  // user has no way to grant.
  if ((provider === "google" || provider === "microsoft") && !hasDirectoryScope) {
    missing.push("directory");
  }

  if (hasDirectoryScope && provider === "microsoft") {
    try {
      const accessToken = await getValidAccessToken(conn);
      const found = await fetchMicrosoftDirectoryPhotos(accessToken);
      const { upserted } = await upsertPeopleImages(
        ctx.orgId,
        found.map((p) => ({ ...p, source: "microsoft_directory" as const })),
      );
      if (upserted > 0) publish(ctx.orgId, { topic: "people" });
      photos = { imported: upserted, source_breakdown: { microsoft_directory: found.length } };
    } catch (err) {
      console.error(
        `[sync-now] photos failed org=${ctx.orgId} err=${err instanceof Error ? err.name : "unknown"}`
      );
      photos = { error: "Photo import failed" };
    }
  } else if (hasDirectoryScope) {
    try {
      const accessToken = await getValidAccessToken(conn);
      const [directory, contacts] = await Promise.all([
        fetchDirectoryPeople(accessToken).catch(() => [] as Awaited<ReturnType<typeof fetchDirectoryPeople>>),
        fetchContacts(accessToken).catch(() => [] as Awaited<ReturnType<typeof fetchContacts>>),
      ]);
      // Directory-preferred: contacts first, then directory — the later entry
      // for the same lowered email wins on dedupe inside `upsertPeopleImages`.
      const entries: Array<{ email: string; imageUrl: string; source: ImageSource }> = [];
      const directoryEntries = directory.filter((p) => p.email && p.photoUrl);
      const contactEntries = contacts.filter((p) => p.email && p.photoUrl);
      for (const p of contactEntries) {
        entries.push({ email: p.email.toLowerCase(), imageUrl: p.photoUrl!, source: "google_contact" });
      }
      for (const p of directoryEntries) {
        entries.push({ email: p.email.toLowerCase(), imageUrl: p.photoUrl!, source: "google_directory" });
      }
      const orgDomain = domainOf(conn.googleEmail);
      const { upserted } = await upsertPeopleImages(ctx.orgId, entries, { orgDomain });
      // Refresh avatars live for the org when this inline import landed photos —
      // mirrors the cron sweep and /import-photos (reloadAll doesn't touch the
      // Sidebar people section, so without this the new photos wait for a reload).
      if (upserted > 0) publish(ctx.orgId, { topic: "people" });
      photos = {
        imported: upserted,
        source_breakdown: {
          google_directory: directoryEntries.length,
          google_contact: contactEntries.length,
        },
      };
    } catch (err) {
      console.error(
        `[sync-now] photos failed org=${ctx.orgId} err=${err instanceof Error ? err.name : "unknown"}`
      );
      photos = { error: "Photo import failed" };
    }
  }

  return NextResponse.json({
    ok: true,
    calendar,
    photos,
    missing: missing.length > 0 ? missing : undefined,
    syncedAt: new Date(startedAt).toISOString(),
  });
}

/**
 * On-demand teammate-photo import: Google People API on a Google connection,
 * the Microsoft 365 directory through Graph on a Microsoft one.
 *
 * Requires a calendar connection with the directory granted (Google's
 * `directory.readonly`, Microsoft's `User.ReadBasic.All`; the base connect
 * flow does NOT include it; the client opts in via
 * `/api/calendar/connect?extras=directory`, with `provider=microsoft` for a
 * Microsoft connection). Returns a machine-readable
 * `needsAuth` + reconnect URL when the scope is missing so the caller can
 * route the user through the consent screen.
 *
 * Fails-open on individual source fetches — a broken directory endpoint
 * doesn't stop the contacts import (or vice versa). All persisted rows are
 * scoped to the caller's org.
 */
export async function importPhotosRoute(ctx: SessionCtx): Promise<Response> {

  const conn = await getCalendarConnection(ctx.userId);
  if (!conn) {
    return NextResponse.json(
      { error: "Calendar not connected", needsAuth: true },
      { status: 400 }
    );
  }

  // MUST come before the scope check below, and MUST NOT carry a
  // `reconnectUrl`: an ICS feed has no directory to consent to, and a reconnect
  // URL would REPLACE the one calendar_connections row with an OAuth one.
  // Hence 400 rather than 403, `needsAuth: false`, and no reconnect URL.
  const provider = conn.provider ?? "google";
  if (provider !== "google" && provider !== "microsoft") {
    return NextResponse.json(
      {
        error: "Teammate photo import is available on Google and Microsoft connections only",
        needsAuth: false,
      },
      { status: 400 }
    );
  }

  // The reconnect URL names the connection's own provider: following another
  // provider's consent would replace this connection with that one.
  if (!hasPhotoScope(conn)) {
    return NextResponse.json(
      {
        error: "Directory scope not granted",
        needsAuth: true,
        reconnectUrl: `/api/calendar/connect?${provider === "microsoft" ? "provider=microsoft&" : ""}extras=directory`,
      },
      { status: 403 }
    );
  }

  const accessToken = await getValidAccessToken(conn);

  // Microsoft: the directory's photos through Graph, stored rather than linked
  // (`fetchMicrosoftDirectoryPhotos`). Directory people only: Graph has no
  // personal-contacts photo read on this permission.
  if (provider === "microsoft") {
    const photos = await fetchMicrosoftDirectoryPhotos(accessToken).catch((err) => {
      console.error(
        `[import-photos] Microsoft directory fetch failed for org=${ctx.orgId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return [] as Awaited<ReturnType<typeof fetchMicrosoftDirectoryPhotos>>;
    });
    const { upserted, usersUpdated, dropped } = await upsertPeopleImages(
      ctx.orgId,
      photos.map((p) => ({ ...p, source: "microsoft_directory" as const })),
    );
    if (upserted > 0) publish(ctx.orgId, { topic: "people" });
    return NextResponse.json({
      imported: upserted,
      users_updated: usersUpdated,
      dropped,
      source_breakdown: { microsoft_directory: photos.length },
    });
  }

  const [directory, contacts] = await Promise.all([
    fetchDirectoryPeople(accessToken).catch((err) => {
      console.error(
        `[import-photos] directory fetch failed for org=${ctx.orgId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return [] as Awaited<ReturnType<typeof fetchDirectoryPeople>>;
    }),
    fetchContacts(accessToken).catch((err) => {
      console.error(
        `[import-photos] contacts fetch failed for org=${ctx.orgId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return [] as Awaited<ReturnType<typeof fetchContacts>>;
    }),
  ]);

  // Contacts first, directory second — the dedupe map is last-write-wins, so
  // directory-verified photos overwrite personal-contact photos for the same
  // email. This is deliberate: the workspace directory is the trusted source.
  const entries: Array<{ email: string; imageUrl: string; source: ImageSource }> = [];
  const directoryEntries = directory.filter((p) => p.email && p.photoUrl);
  const contactEntries = contacts.filter((p) => p.email && p.photoUrl);
  for (const p of contactEntries) {
    entries.push({ email: p.email.toLowerCase(), imageUrl: p.photoUrl!, source: "google_contact" });
  }
  for (const p of directoryEntries) {
    entries.push({ email: p.email.toLowerCase(), imageUrl: p.photoUrl!, source: "google_directory" });
  }

  // Contact-source entries are further restricted to the org's own domain in
  // upsertPeopleImages — a user's personal Google Contacts can't poison the
  // org-shared cache for arbitrary external emails.
  const orgDomain = domainOf(conn.googleEmail);
  const { upserted, usersUpdated, dropped } = await upsertPeopleImages(
    ctx.orgId,
    entries,
    { orgDomain }
  );
  // Refresh avatars live for everyone in the org when photos actually landed.
  if (upserted > 0 || usersUpdated > 0) publish(ctx.orgId, { topic: "people" });

  return NextResponse.json({
    imported: upserted,
    users_updated: usersUpdated,
    dropped,
    source_breakdown: {
      google_directory: directoryEntries.length,
      google_contact: contactEntries.length,
    },
  });
}
