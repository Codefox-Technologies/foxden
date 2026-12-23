import type { ActivityView } from "./activity-actions";
import type { OwnEvent } from "./calendar-items";
import type {
  CreateImportsRequest,
  CreateImportsResponse,
  ListImportsResponse,
} from "./import/contract";
import type { MeetingSearchResult, PersonSummary } from "./search";
import type { FennecPersonView } from "./fennec-people";
import type { LibraryFiledLink } from "./library-filed";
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

/** `seq` is the monotonic row cursor the delta endpoint pages from. */
export type SeqSegment = TranscriptSegment & { seq: number };

/**
 * `authConfigured`: whether sign-in is set up at all, so no surface infers it from an empty session.
 * `autoShareRule`: `null` means never asked, which is not `"none"`: only `null` prompts.
 */
export interface CalendarStatus {
  oauthConfigured: boolean;
  connected: boolean;
  /** `null` exactly when `connected` is false. */
  provider: CalendarProvider | null;
  /** Absent from an older image (a tab left open across a deploy): readers must default it. */
  providers?: Record<CalendarProvider, boolean>;
  /** Provisioned by the org calendar, not connected by this person. Absent from an older image: read as false. */
  managed?: boolean;
  googleEmail: string | null;
  autoJoinRule: AutoJoinRule;
  autoShareRule: AutoShareRule | null;
  authConfigured: boolean;
  /** null when never synced. */
  lastSyncedAt: string | null;
  /** The provider refused this connection; sync stops until it is reconnected.
   *  Absent from an older image: read it as false. */
  needsReconnect?: boolean;
  /** Where to reconnect; null while the connection works. */
  reconnectUrl?: string | null;
  /** When a connection that still stands was last read, once that is over an hour ago. */
  unreadSince?: string | null;
  /**
   * What the provider actually granted. Empty on an old connection: a missing scope means "not granted" and
   * sends the user back through consent.
   */
  grantedScopes: string[];
}

/**
 * `autoJoinOverride` also accepts `null` on the wire, which clears the override; a stored `Meeting` never
 * holds null.
 */
export type MeetingPatch = Partial<Omit<Meeting, "autoJoinOverride" | "archivedAt">> & {
  autoJoinOverride?: AutoJoinOverride | null;
  /** `true` archives (the server stamps the time), `false` unarchives. */
  archived?: boolean;
};

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** A route answers 404, never 403, for a meeting the caller cannot see, so an id's existence is not confirmed. */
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
   * `after` is a monotonic row cursor; 0 means from the beginning. Only new segments, so an append does not cost
   * the whole transcript. `complete` is false when the page was capped: fetch again from `lastSeq`.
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
    /** Omitted, the server uses the org's default. Send it only from a control the user actually saw. */
    visibility?: MeetingVisibility;
    /** `${eventId}:${startISO}`, from the calendar popover. */
    calendarEventId?: string;
    /** Whether the sender organizes the event, from the calendar popover. */
    organizerSelf?: boolean;
    /** The invite list as it was, from the calendar popover. */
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

  async listImports(init?: RequestInit): Promise<ListImportsResponse> {
    return json<ListImportsResponse>(await fetch("/api/meetings/import", { cache: "no-store", ...init }));
  },

  /** One meeting per item. An upload stays `uploading` until its chunks arrive. */
  async createImports(input: CreateImportsRequest): Promise<CreateImportsResponse> {
    return json<CreateImportsResponse>(
      await fetch("/api/meetings/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    );
  },

  async retryImport(meetingId: string): Promise<void> {
    await json<unknown>(await fetch(`/api/meetings/import/${encodeURIComponent(meetingId)}/retry`, { method: "POST" }));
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

  /** On written-up notes `templateId` rewrites the notes only. */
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

  /** Owner only, finished calls only. */
  async arabic(id: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(await fetch(`/api/meetings/${id}/arabic`, { method: "POST" }));
    return meeting;
  },

  async stopBot(id: string): Promise<Meeting> {
    const { meeting } = await json<{ meeting: Meeting }>(
      await fetch(`/api/meetings/${id}/bot`, { method: "DELETE" })
    );
    return meeting;
  },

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
   * The mp4 and the status change arrive over the realtime stream; this returns the bot-service's note, or
   * throws its message.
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

  setAutoJoinRule(rule: AutoJoinRule): Promise<{ ok: true; autoJoinRule: AutoJoinRule }> {
    return fetch("/api/calendar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoJoinRule: rule }),
    }).then(json<{ ok: true; autoJoinRule: AutoJoinRule }>);
  },

  /**
   * Sends only this field: the route also accepts `autoJoinRule`, and sending both would make the two pickers
   * overwrite each other.
   */
  setAutoShareRule(rule: AutoShareRule): Promise<{ ok: true; autoShareRule: AutoShareRule }> {
    return fetch("/api/calendar", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoShareRule: rule }),
    }).then(json<{ ok: true; autoShareRule: AutoShareRule }>);
  },

  search(q: string, init?: RequestInit): Promise<{ results: MeetingSearchResult[] }> {
    return fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: "no-store", ...init }).then(
      json<{ results: MeetingSearchResult[] }>,
    );
  },

  /** An empty `q` returns the top people by meeting count. */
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

  /** Newest first; `before` is the previous page's `next`. */
  activity(before: string | null): Promise<{ entries: ActivityView[]; next: string | null }> {
    const qs = before ? `?before=${encodeURIComponent(before)}` : "";
    return fetch(`/api/settings/activity${qs}`, { cache: "no-store" }).then(
      json<{ entries: ActivityView[]; next: string | null }>
    );
  },

  /** Only people Fennec has a record for. A failed read is nobody, so a screen never breaks over Fennec. */
  fennecPeople(emails: string[], init?: RequestInit): Promise<Record<string, FennecPersonView>> {
    return fetch("/api/people/fennec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emails }),
      cache: "no-store",
      ...init,
    })
      .then(json<{ people: Record<string, FennecPersonView> }>)
      .then((r) => r.people ?? {})
      .catch(() => ({}));
  },

  worthKnowing(emails: string[]): Promise<Record<string, string[]>> {
    return fetch("/api/people/fennec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ emails, about: "know" }),
      cache: "no-store",
    })
      .then(json<{ know: Record<string, string[]> }>)
      .then((r) => r.know ?? {})
      .catch(() => ({}));
  },

  /** null: nothing filed yet, Library not paired, or a failed read. */
  libraryFiled(id: string, init?: RequestInit): Promise<LibraryFiledLink | null> {
    return fetch(`/api/meetings/${encodeURIComponent(id)}/library`, { cache: "no-store", ...init })
      .then(json<{ filed: LibraryFiledLink | null }>)
      .then((r) => r.filed ?? null)
      .catch(() => null);
  },

  ownEvents(): Promise<OwnEvent[]> {
    return fetch("/api/calendar/events", { cache: "no-store" })
      .then(json<{ events: OwnEvent[] }>)
      .then((r) => r.events);
  },

  syncNow(): Promise<{
    ok: boolean;
    needsAuth?: boolean;
    connectUrl?: string;
    calendar: {
      created: number;
      updated: number;
      cancelled: number;
      dispatched: number;
      errors: number;
    };
    syncedAt: string;
  }> {
    return fetch("/api/calendar/sync-now", { method: "POST", cache: "no-store" }).then(
      json<{
        ok: boolean;
        needsAuth?: boolean;
        connectUrl?: string;
        calendar: {
          created: number;
          updated: number;
          cancelled: number;
          dispatched: number;
          errors: number;
        };
        syncedAt: string;
      }>
    );
  },

  /**
   * The answer is plain text, read as a stream; errors come back as JSON, so branch on content-type, not on ok
   * alone.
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
    // Flushes a multi-byte character split across the last chunk boundary.
    const tail = decoder.decode();
    if (tail) {
      full += tail;
      onChunk?.(tail);
    }
    return full;
  },
};
