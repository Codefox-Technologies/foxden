import type { ActivityView } from "./activity-actions";
import type { CalendarEvent } from "./calendar";
import type {
  CreateImportsRequest,
  CreateImportsResponse,
  ListImportsResponse,
  ResolveImportsResponse,
} from "./import/contract";
import type { MeetingSearchResult, PersonDetail, PersonSummary } from "./search";
import type { Redaction } from "./redact";
import type { TranscriptProtectionState } from "./transcript-protection";
import type {
  AskTurn,
  AutoJoinOverride,
  AutoJoinRule,
  AutoShareRule,
  CalendarProvider,
  InvitedAttendee,
  Meeting,
  MeetingVisibility,
  TranscriptSegment,
} from "./types";

/** A segment plus the monotonic row cursor the delta endpoint pages from. */
export type SeqSegment = TranscriptSegment & { seq: number };

export interface CalendarEventsResponse {
  events: CalendarEvent[];
  connected: boolean;
  oauthConfigured: boolean;
  googleEmail: string | null;
  /** Server-side last-synced timestamp for the caller's connection; null when
   *  disconnected. */
  lastSyncedAt: string | null;
  /** `provider_error` is any non-throttle failure from whichever provider the
   *  connection authenticates against — it was `google_error` before Microsoft
   *  existed, and naming it Google on a Graph failure would be a lie in a
   *  client-visible union. `needs_reconnect` means the provider refused the
   *  refresh token for good; `reconnectUrl` is then the consent route. */
  error?: "rate_limited" | "provider_error" | "needs_reconnect";
  reconnectUrl?: string;
}

/**
 * Shape of `GET /api/calendar` — the connection status the client reads on
 * mount. Two fields ride along that aren't about the connection itself:
 *
 * - `authConfigured` — whether per-user auth is set up at all. It piggybacks on
 *   this existing on-mount fetch (no extra round trip) so every surface reads
 *   one server-supplied boolean instead of inferring single-tenant mode from an
 *   empty client session.
 * - `autoShareRule` — `null` means the user has never answered, which is not
 *   the same as answering `"none"`: only `null` prompts them to choose.
 */
export interface CalendarStatus {
  /** At least one calendar provider is configured on this deployment — the
   *  question every client gate on this field was already asking. */
  oauthConfigured: boolean;
  connected: boolean;
  /** Which provider this connection authenticates against; `null` exactly when
   *  `connected` is false. */
  provider: CalendarProvider | null;
  /** Every provider this deployment can offer, so the connect screen renders
   *  one row per provider without knowing the set. */
  /**
   * Absent on a response from an image that predates provider support — a tab
   * left open across a rolling deploy. Readers must default it, not assume it.
   */
  providers?: Record<CalendarProvider, boolean>;
  /** Provisioned by the org calendar rather than connected by this person.
   *  Absent from an older image, which never provisions — read it as false. */
  managed?: boolean;
  googleEmail: string | null;
  /** Connection-level policy for which calendar meetings the bot auto-joins. */
  autoJoinRule: AutoJoinRule;
  /** Connection-level policy for who imported meetings are visible to. */
  autoShareRule: AutoShareRule | null;
  authConfigured: boolean;
  /** Server-side last-synced timestamp for this connection; null when never synced. */
  lastSyncedAt: string | null;
  /** The provider refused this connection; sync stops until it is reconnected.
   *  Absent from an older image: read it as false. */
  needsReconnect?: boolean;
  /**
   * OAuth scopes Google actually granted this connection. Empty on a
   * pre-scope-tracking connection; the app treats missing scopes as "not
   * granted" and routes the user back through consent to opt in.
   */
  grantedScopes: string[];
}

/**
 * Patch payload for `PATCH /api/meetings/:id`. Mirrors `Partial<Meeting>`
 * except `autoJoinOverride`, which additionally accepts `null` on the wire to
 * clear a per-meeting override (falls back to the connection's auto-join
 * rule) — the stored `Meeting` itself only ever holds `"join" | "skip" |
 * undefined`, never `null` (see the route's null→undefined handling).
 */
export type MeetingPatch = Partial<Omit<Meeting, "autoJoinOverride" | "archivedAt">> & {
  autoJoinOverride?: AutoJoinOverride | null;
  /** `true` archives (the server stamps the time), `false` unarchives. */
  archived?: boolean;
};

/**
 * Client-side API helpers. Replaces the old localStorage `store` — meetings now
 * live server-side (Postgres or in-memory), reached over these routes.
 */

/** A refused request: the server's sentence as the message, and the HTTP status for callers that branch on it. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * A meeting route's "not yours to see": every one answers 404 for a meeting
 * the caller cannot see (never 403, so an id's existence is not confirmed).
 */
export function isNotFound(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((body as { error?: string }).error || res.statusText, res.status);
  return body as T;
}

export const api = {
  async list(): Promise<Meeting[]> {
    const { meetings } = await json<{ meetings: Meeting[] }>(await fetch("/api/meetings"));
    return meetings;
  },

  async get(id: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(await fetch(`/api/meetings/${id}`));
    return meeting;
  },

  /**
   * Fetch only the transcript segments newer than `after` (a monotonic row
   * cursor; 0 means "from the beginning").
   *
   * This is the whole point of the delta path: a live call appends every ~15s,
   * and re-reading the entire transcript-so-far on each append made the cost of
   * one utterance grow with the length of the meeting. Here the response size
   * tracks what actually arrived, not how long the call has been running.
   *
   * `complete` is false when the server capped the page at its limit — the
   * caller should fetch again from the returned `lastSeq` until it drains.
   */
  transcriptSince(
    id: string,
    after: number,
    init?: RequestInit,
  ): Promise<{ segments: SeqSegment[]; lastSeq: number; complete: boolean }> {
    return fetch(`/api/meetings/${id}/transcript?after=${after}`, {
      cache: "no-store",
      ...init,
    }).then(json<{ segments: SeqSegment[]; lastSeq: number; complete: boolean }>);
  },

  /** How this meeting's transcript is held at rest (the Transcript tab's badge). */
  transcriptProtection(
    id: string,
  ): Promise<{ state: TranscriptProtectionState; lines: number; sealed: number }> {
    return fetch(`/api/meetings/${id}/transcript/protection`, { cache: "no-store" }).then(
      json<{ state: TranscriptProtectionState; lines: number; sealed: number }>,
    );
  },

  async dispatchBot(input: {
    meetingUrl: string;
    title?: string;
    /**
     * Who can see the resulting meeting. Omitted means "don't say" — the
     * server leaves the field unset, which reads as org-visible. Send it only
     * from a control the user actually saw.
     */
    visibility?: MeetingVisibility;
    /** Present on the calendar-popover path: `${eventId}:${startISO}`. */
    calendarEventId?: string;
    /** Calendar-popover path: whether the sender organizes the event. */
    organizerSelf?: boolean;
    /** Present on the calendar-popover path — snapshot of the invite list. */
    invitedAttendees?: InvitedAttendee[];
  }): Promise<{ meeting: Meeting; simulated: boolean }> {
    return json<{ meeting: Meeting; simulated: boolean }>(
      await fetch("/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },

  /** What this box can import from, and this person's imports of the last seven days. */
  async listImports(init?: RequestInit): Promise<ListImportsResponse> {
    return json<ListImportsResponse>(await fetch("/api/meetings/import", { cache: "no-store", ...init }));
  },

  /** Links to the recordings behind them (a Drive folder or a playlist expands), each marked when imported before. */
  async resolveImports(urls: string[]): Promise<ResolveImportsResponse> {
    return json<ResolveImportsResponse>(
      await fetch("/api/meetings/import/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls }),
      })
    );
  },

  /** One meeting per item. An upload comes back `uploading` and waits for its chunks. */
  async createImports(input: CreateImportsRequest): Promise<CreateImportsResponse> {
    return json<CreateImportsResponse>(
      await fetch("/api/meetings/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },

  /** Run a failed import again. */
  async retryImport(meetingId: string): Promise<void> {
    await json<unknown>(await fetch(`/api/meetings/import/${encodeURIComponent(meetingId)}/retry`, { method: "POST" }));
  },

  /** Forget the Google Drive connection (the calendar's is separate). */
  async disconnectDrive(): Promise<void> {
    await json<unknown>(await fetch("/api/meetings/import/drive", { method: "DELETE" }));
  },

  async patch(id: string, patch: MeetingPatch): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
    );
    return meeting;
  },

  /** Remove part of a meeting for good (beta, owner only). See lib/redact.ts. */
  async redact(id: string, edit: Redaction): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}/redact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
      })
    );
    return meeting;
  },

  async remove(id: string): Promise<void> {
    await json<{ ok: true }>(await fetch(`/api/meetings/${id}`, { method: "DELETE" }));
  },

  /** `templateId` picks the note template; on written-up notes it rewrites the notes only. */
  async enhance(id: string, templateId?: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}/enhance`, {
        method: "POST",
        ...(templateId
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ templateId }) }
          : {}),
      })
    );
    return meeting;
  },

  /** Pull the bot out of a call — a wedged join, or one that outstayed everyone. */
  async stopBot(id: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}/bot`, { method: "DELETE" })
    );
    return meeting;
  },

  /** Send a fresh bot to the same link, replacing whatever the old one was doing. */
  async rejoin(id: string, passcode?: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}/bot`, {
        method: "POST",
        ...(passcode
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ passcode }) }
          : {}),
      })
    );
    return meeting;
  },

  /**
   * Start or stop the in-call screen recorder. The mp4 + the status flip arrive
   * over the realtime stream; this just returns the bot-service's note (or
   * throws its error message on a 4xx, e.g. "already recording").
   */
  async setRecording(id: string, action: "start" | "stop"): Promise<{ note: string }> {
    return json<{ note: string }>(
      await fetch(`/api/meetings/${id}/bot`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recording: action }),
      })
    );
  },

  /**
   * Fetch the connected user's Google Calendar events for a visible window.
   * Callers may pass an `AbortSignal` (or other RequestInit) via `init` — used
   * by `useCalendarEvents` to abort inflight requests on cursor change.
   */
  calendarEvents(
    fromISO: string,
    toISO: string,
    init?: RequestInit
  ): Promise<CalendarEventsResponse> {
    return fetch(
      `/api/calendar/events?from=${encodeURIComponent(fromISO)}&to=${encodeURIComponent(toISO)}`,
      { cache: "no-store", ...init }
    ).then(json<CalendarEventsResponse>);
  },

  /** Set the current user's connection-level auto-join rule (Settings picker). */
  setAutoJoinRule(rule: AutoJoinRule): Promise<{ ok: true; autoJoinRule: AutoJoinRule }> {
    return fetch("/api/calendar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoJoinRule: rule }),
    }).then(json<{ ok: true; autoJoinRule: AutoJoinRule }>);
  },

  /**
   * Set the current user's connection-level auto-share rule (Settings picker
   * and the one-time prompt). Sends only this field — the same route also
   * accepts `autoJoinRule`, and a PATCH carrying both would make the two
   * pickers overwrite each other.
   */
  setAutoShareRule(rule: AutoShareRule): Promise<{ ok: true; autoShareRule: AutoShareRule }> {
    return fetch("/api/calendar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoShareRule: rule }),
    }).then(json<{ ok: true; autoShareRule: AutoShareRule }>);
  },

  /**
   * Full-text search across meetings. Every filter is optional; empty `q`
   * returns the most-recent slice server-side. Callers may pass an
   * `AbortSignal` (or any other RequestInit) via `init` — used by the search
   * palette to cancel in-flight requests on new keystrokes.
   */
  search(
    filters: {
      q?: string;
      platform?: string;
      from?: string;
      to?: string;
      person?: string;
      topic?: string;
      visibility?: string;
      /**
       * Whose meetings to look at: `"mine"` = everything the caller created,
       * whatever its visibility; `"org"` = everything shared with the org.
       * Narrows only — the server's tenancy clause applies regardless. Left
       * out of the query string when undefined.
       */
      scope?: "mine" | "org";
      cursor?: string;
      limit?: number;
    },
    init?: RequestInit
  ): Promise<{ results: MeetingSearchResult[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
      if (v != null && v !== "") params.set(k, String(v));
    }
    const qs = params.toString();
    return fetch(`/api/search${qs ? `?${qs}` : ""}`, {
      cache: "no-store",
      ...init,
    }).then(json<{ results: MeetingSearchResult[]; nextCursor: string | null }>);
  },

  /**
   * List people rolled up from meeting attendees. Empty `q` returns top by
   * meeting count; a `q` string routes to fuzzy match server-side.
   */
  people(
    opts: { q?: string; limit?: number; cursor?: string },
    init?: RequestInit
  ): Promise<{ people: PersonSummary[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    if (opts.q) params.set("q", opts.q);
    if (opts.limit) params.set("limit", String(opts.limit));
    if (opts.cursor) params.set("cursor", opts.cursor);
    const qs = params.toString();
    return fetch(`/api/people${qs ? `?${qs}` : ""}`, {
      cache: "no-store",
      ...init,
    }).then(json<{ people: PersonSummary[]; nextCursor: string | null }>);
  },

  /** Settings, Activity log: one page of this workspace's log, newest first; `before` is the page above's `next`. */
  activity(before: string | null): Promise<{ entries: ActivityView[]; next: string | null }> {
    const qs = before ? `?before=${encodeURIComponent(before)}` : "";
    return fetch(`/api/settings/activity${qs}`, { cache: "no-store" }).then(
      json<{ entries: ActivityView[]; next: string | null }>
    );
  },

  /**
   * Fetch a person's rollup detail by email. Returns `null` on 404 (nobody by
   * that email in the caller's org). Other non-OK responses reject via `json()`.
   */
  async personDetail(email: string, init?: RequestInit): Promise<PersonDetail | null> {
    const res = await fetch(`/api/people/${encodeURIComponent(email)}`, {
      cache: "no-store",
      ...init,
    });
    if (res.status === 404) return null;
    return json<PersonDetail>(res);
  },

  /**
   * On-demand calendar + photo sync. Returns the shape from
   * `/api/calendar/sync-now`: `needsAuth` when the caller has no calendar
   * connection (with `connectUrl` for the client to navigate to Google's
   * consent screen); otherwise `ok: true` with per-op summaries and an
   * optional `missing: ["directory"]` when photo scope was never granted.
   */
  syncNow(): Promise<{
    ok: boolean;
    needsAuth?: boolean;
    missing?: string[];
    connectUrl?: string;
    calendar: {
      created: number;
      updated: number;
      cancelled: number;
      dispatched: number;
      errors: number;
    };
    photos?: { imported?: number; source_breakdown?: Record<string, number>; error?: string };
    syncedAt: string;
  }> {
    return fetch("/api/calendar/sync-now", { method: "POST", cache: "no-store" }).then(
      json<{
        ok: boolean;
        needsAuth?: boolean;
        missing?: string[];
        connectUrl?: string;
        calendar: {
          created: number;
          updated: number;
          cancelled: number;
          dispatched: number;
          errors: number;
        };
        photos?: { imported?: number; source_breakdown?: Record<string, number>; error?: string };
        syncedAt: string;
      }>
    );
  },

  /**
   * Ask a question about a meeting. The server answers as plain text, read
   * as a stream (one flush today); `onChunk` receives each delta so the UI can
   * paint as it arrives. Errors
   * still come back as JSON — branch on content-type, not on ok alone.
   */
  async ask(
    id: string,
    question: string,
    history: AskTurn[] = [],
    onChunk?: (delta: string) => void
  ): Promise<string> {
    const res = await fetch(`/api/meetings/${id}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, history }),
    });
    const ct = res.headers.get("content-type") ?? "";
    if (!res.ok || ct.includes("application/json")) {
      const { answer } = await json<{ answer: string }>(res);
      return answer;
    }
    if (!res.body) return res.text();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const delta = decoder.decode(value, { stream: true });
      if (!delta) continue;
      full += delta;
      onChunk?.(delta);
    }
    // Flush any multi-byte character split across the final chunk boundary.
    const tail = decoder.decode();
    if (tail) {
      full += tail;
      onChunk?.(tail);
    }
    return full;
  },
};
