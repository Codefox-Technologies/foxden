import "server-only";
import { isVisibility, VISIBILITY_ORDER } from "@codefox/shared/access";
import { clampLimit } from "@codefox/shared/list/params";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { disconnectCalendar } from "./calendar-org";
import { deleteMeeting, getMeeting, getTranscriptProtection, listMeetings, upsertMeeting } from "./db";
import { recordActivity } from "./activity";
import { stopBot } from "./bot";
import { deleteMeetingRecordings, readRecording } from "./recording-proxy";
import { publish } from "./live";
import {
  createMeetingLink,
  getMeetingLink,
  parseLinkExpiry,
  revokeMeetingLink,
  setMeetingLinkExpiry,
} from "./meeting-links";
import {
  CALENDAR_PROVIDERS,
  canViewMeeting,
  isActive,
  visibilityOf,
  type CalendarProvider,
} from "./types";
import { canEnhanceMeeting, canManageMeeting } from "./access-ui";
import { isUpcoming } from "./sidebar-groups";
import {
  dispatchNewMeeting,
  PASSCODE_MAX,
  redispatchMeeting,
  type DispatchResult,
} from "./meeting-dispatch";
import { EMAIL_NOTES_DISABLED, MAX_MESSAGE_LEN, MAX_RECIPIENTS } from "./email-notes";
import { checkRateLimit, emailConfigured } from "./email";
import { normalizeSharedWith, notifyNewShares, SHARED_WITH_MAX } from "./meeting-shares";
import { notifyShared } from "./notifications";
import { applySummaryPatch } from "./redact";
import { enqueueEnhance } from "./enhance-queue";
import { NOTHING_TO_ENHANCE } from "./enhance-readiness";
import { notifyCrmDeleted, notifyCrmUpdated } from "./crm-notify";
import { isNoteTemplateId, NOTE_TEMPLATES, noteTemplate } from "./note-templates";
import { ReminderError, addReminder, cancelReminder, listReminders } from "./reminders";
import { PLAYGROUND_PUBLIC_LINK_REFUSAL, PUBLIC_LINKS_OFF_REFUSAL, playgroundOn, publicLinksOff } from "./playground";
import { meetingSharedLinks } from "./links";
import { isSourceFilter, matchesSourceFilter, SOURCE_FILTERS } from "./import/origin";
import { getPerson, listPeople, searchMeetings, type SearchFilters } from "./search";
import { displayTranscriptSpeaker, inferredSpeakerLabels, speakerIndex } from "./speakers";
import { talkTime } from "./speaker-stats";
import { formatClock, slugForMeeting } from "./utils";
import type { ActionItem, DetectedParticipant, Meeting, MeetingStatus, MeetingSummary } from "./types";
import type { McpAuthCtx } from "./mcp-suite-token";
import { settingsToolset } from "./mcp-settings";
import { membersToolset } from "./mcp-members";
import { glossaryToolset } from "./mcp-glossary";
import { bookingToolset } from "./mcp-booking";
import { calendarToolset } from "./mcp-calendar";
import { meetingActionsToolset } from "./mcp-meeting-actions";
import { workspaceToolset } from "./mcp-workspace";
import { importsToolset } from "./mcp-imports";
import { patchMeetingRoute } from "./meeting-handlers";
import { transcriptProtectionState } from "./transcript-protection";
import { appBase } from "./deployment";
import type { McpToolResult, McpToolset } from "./mcp-server";
import type { SessionCtx } from "./auth";
import { shareLinkNote } from "./edge-gate";
import { errorResult, fromRoute, jsonResult, readMyCalendar, routeRequest, sessionOf, type Handler } from "./mcp-kit";
import { fileToolResult, MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";

/**
 * The Arctic MEETING tools behind /api/mcp. The settings and membership tools
 * that complete the endpoint live in `mcp-settings.ts` / `mcp-members.ts` and
 * are appended to the toolset at the bottom of this file.
 *
 * Every handler goes through the SAME data access the web app uses —
 * `listMeetings`/`getMeeting` (org + visibility scoped in SQL) and the search
 * executor (ctx-scoped) — so a connected Claude sees exactly what its user
 * would see in the browser: org-visible meetings plus their own private ones.
 *
 * The reminder tools (`remind_in_meeting`, `list_reminders`, `cancel_reminder`)
 * write only to the caller's own reminder list: text you want raised in your
 * next call, which the bot posts into that meeting's chat on join. They touch
 * no meeting record, and a reminder is only ever carried into a meeting the
 * caller's own account dispatched the bot to (see lib/reminders.ts).
 *
 * `enhance_meeting` was the first writer to touch a MEETING (the lifecycle
 * tools below — archive, delete, stop, link — came later, each behind the
 * guard its web route uses), and it is deliberately the narrowest write that
 * closes a real gap: it hands a meeting id to Arctic's own
 * enhancement queue and nothing else. It cannot supply the text — the summary
 * is still written by Arctic's pipeline, with Arctic's prompt, exactly as the
 * web app's "Enhance" button produces it; no tool puts words of the agent's
 * own into a meeting's notes, summary or transcript. It resolves
 * the meeting through the visibility-scoped `getMeeting` FIRST, because
 * `enqueueEnhance` takes an unscoped id (it is built for the server-internal
 * worker) and would otherwise enhance any meeting in any org.
 *
 * The meeting writers that came after it — dispatch and retry the bot, make a
 * link, email the notes, rename, re-share, tick an action item — are thin
 * wrappers over the code the web routes run (`lib/meeting-dispatch.ts`,
 * `lib/email-notes.ts`, `lib/meeting-shares.ts`, `lib/meeting-links.ts`,
 * `applySummaryPatch`), behind the same guard each route uses.
 *
 * Every failure says what to do next: which tool, which value, and whether
 * calling again can help.
 *
 * Output is JSON inside a text content block. Transcripts are deliberately
 * held back: `get_meeting` returns notes + summary by default and only
 * paginates raw transcript lines on request — the same "recap, not raw log"
 * posture as the share email.
 */

const LIST_DEFAULT = 25;
/**
 * A page of list_meetings. Was 100, which on a busy org (thirty in the room,
 * forty invited, a paragraph of TL;DR) ran past 20k tokens even with slim rows;
 * an agent asking for more is clamped and simply follows nextOffset.
 */
const LIST_CAP = 50;
const TRANSCRIPT_PAGE_SIZE = 200;
/** In-call chat lines carried by get_meeting; a busy call's chat can outgrow the notes. */
const CHAT_CAP = 200;
/** get_action_items' page: a mature org's open items outgrow a client's result budget. */
const ACTION_ITEMS_DEFAULT = 100;
const ACTION_ITEMS_CAP = 500;
/** Unsummarized meetings named in full; past this only the count is given. */
const UNSUMMARIZED_LISTED = 20;
/** list_meetings rows name this many participants/attendees; get_meeting has them all. */
const LIST_NAMES_SHOWN = 3;
/** list_meetings clips each TL;DR here; get_meeting has the full summary. */
const LIST_TLDR_MAX = 200;
const PEOPLE_DEFAULT = 8;
const PEOPLE_CAP = 50;
const SEARCH_DEFAULT = 10;
const SEARCH_CAP = 50;
const REMINDERS_DEFAULT = 50;
const REMINDERS_CAP = 200;

/**
 * Statuses for meetings that never took place — a calendar import the bot was
 * never dispatched for, or an event cancelled before it ran. They carry no
 * participants, transcript, or notes, so `list_meetings` leaves them out unless
 * asked for: a bare `from` used to return the whole forward calendar, newest
 * first, burying the meetings that actually happened underneath it.
 */
const NOT_HELD: readonly MeetingStatus[] = ["upcoming", "cancelled"];

/**
 * 'upcoming' is the web app's Upcoming chip (`isUpcoming`): still ahead and
 * not cancelled. It used to be "not held" by status alone, which also meant
 * every cancelled call and every stale import from months back.
 */
const heldFilter = (status: string, now: Date) => (m: Meeting) => {
  if (status === "all") return true;
  if (status === "upcoming") return isUpcoming(m, now);
  return !NOT_HELD.includes(m.status) && !isUpcoming(m, now);
};

const sessionCtxOf = (ctx: McpAuthCtx): SessionCtx => ({
  userId: ctx.userId,
  orgId: ctx.orgId,
  role: ctx.role,
  email: ctx.email,
});

const shareUrl = (m: Pick<Meeting, "id" | "title">) => `${appBase()}/m/${slugForMeeting(m)}`;

const meetingIdArg = (args: Record<string, unknown>) =>
  typeof args.meeting_id === "string" ? args.meeting_id.trim() : "";

const missingMeetingId = () =>
  errorResult("meeting_id is required: the id from list_meetings or search_meetings.");

/** Not found and not visible read the same on purpose: neither leaks the other. */
const notVisible = (id: string) =>
  errorResult(
    `Meeting not found (or not visible to you): ${id.slice(0, 40)}. Check the id with ` +
      "list_meetings or search_meetings; retrying the same id will not help."
  );

/** An owner-only refusal; nothing about it changes on a retry. */
const ownerOnly = (m: Meeting, what: string) =>
  errorResult(
    `Only the owner of "${m.title}" can ${what}: managers included cannot. ` +
      "Retrying will not help; ask the person who recorded it. (get_meeting → youOwn says " +
      "whether a meeting is yours.)"
  );

const offsetArg = (raw: unknown) => Math.max(Math.trunc(Number(raw) || 0), 0);

const clip = (text: string | undefined, max: number) =>
  text && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text || undefined;

/**
 * Parse a tool-supplied date bound. Accepts bare `YYYY-MM-DD` or full ISO;
 * `end` treats a bare date as inclusive (through end of that day).
 */
function parseBound(value: unknown, edge: "start" | "end"): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const s = value.trim();
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : s);
  if (Number.isNaN(ms)) return null;
  return edge === "end" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? ms + 24 * 3600_000 : ms;
}

function meetingRow(m: Meeting) {
  return {
    id: m.id,
    title: m.title,
    startedAt: m.startedAt,
    durationMin: Math.round(m.durationSec / 60),
    status: m.status,
    platform: m.platform,
    visibility: m.visibility ?? "org",
    participants: m.participants,
    attendees: (m.invitedAttendees ?? []).map((a) => a.email),
    tldr: m.summary?.tldr || undefined,
    // No `hasNotes` here on purpose: `listMeetings` runs every row through
    // `stripHeavy`, which nulls `enhancedNotes`, so the flag could only ever
    // report false on the one path that emitted it. `summary`/`tldr` survive
    // the strip and are the honest signal that a meeting has been written up.
    url: shareUrl(m),
  };
}

/**
 * A list_meetings row: `meetingRow` slimmed so a full 100-row page stays well
 * under a client's result budget. A big recurring call carries dozens of
 * participants and invitees and a paragraph of TL;DR; a hundred of those ran to
 * ~40k tokens. The first few names plus the counts answer "who was there"; the
 * full lists and summary are one get_meeting away.
 */
function listRow(m: Meeting) {
  const attendees = (m.invitedAttendees ?? []).map((a) => a.email);
  return {
    ...meetingRow(m),
    participants: m.participants.slice(0, LIST_NAMES_SHOWN),
    participantCount: m.participants.length,
    attendees: attendees.slice(0, LIST_NAMES_SHOWN),
    attendeeCount: attendees.length,
    tldr: clip(m.summary?.tldr, LIST_TLDR_MAX),
  };
}

const listMeetingsTool: Handler = async (ctx, args) => {
  const from = parseBound(args.from, "start");
  const to = parseBound(args.to, "end");
  const status =
    args.status === "upcoming" || args.status === "all" ? (args.status as string) : "past";
  const limit = clampLimit(args.limit, { fallback: LIST_DEFAULT, max: LIST_CAP });
  const offset = offsetArg(args.offset);
  const source = isSourceFilter(args.source) ? args.source : undefined;
  const all = await listMeetings(ctx.orgId, ctx.userId, ctx.email, ctx.role);
  const held = heldFilter(status, new Date());
  const filtered = all.filter((m) => {
    if (!held(m)) return false;
    const t = Date.parse(m.startedAt);
    if (from !== null && t < from) return false;
    if (to !== null && t >= to) return false;
    if (source && !matchesSourceFilter(m, source)) return false;
    return true;
  });
  // `listMeetings` hands back newest-first, which is what you want looking
  // backwards. Looking forwards the useful end is the near one, so flip it —
  // "my next meeting" should not be the last row of a fortnight.
  if (status === "upcoming") filtered.reverse();
  const nextOffset = offset + limit < filtered.length ? offset + limit : undefined;
  return jsonResult({
    meetings: filtered.slice(offset, offset + limit).map(listRow),
    total: filtered.length,
    offset,
    nextOffset,
    truncated: nextOffset !== undefined || undefined,
  });
};

/** The search page's filters, tool parameter to `SearchFilters`; each only narrows. */
const SOURCE_PARAM =
  "Only meetings recorded by the notetaker, or imported ones (any, or by how: uploaded, recorded in Arctic, Google Drive, link)";
const PLATFORMS = ["google_meet", "zoom", "teams", "unknown"] as const;

const searchMeetingsTool: Handler = async (ctx, args) => {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const str = (k: string) => (typeof args[k] === "string" && (args[k] as string).trim() ? (args[k] as string).trim() : undefined);
  const filters: SearchFilters = {
    platform: (PLATFORMS as readonly string[]).includes(String(args.platform)) ? (args.platform as SearchFilters["platform"]) : undefined,
    source: isSourceFilter(args.source) ? args.source : undefined,
    fromISO: str("from"),
    toISO: str("to"),
    personEmail: str("person"),
    topic: str("topic"),
    visibility: isVisibility(args.visibility) ? args.visibility : undefined,
    scope: args.scope === "mine" || args.scope === "org" ? args.scope : undefined,
  };
  const filtered = Object.values(filters).some((v) => v !== undefined);
  if (!query && !filtered) {
    return errorResult(
      "query is required: a word, phrase, or topic to search for (or narrow by platform, source, from, to, person, " +
        "topic, visibility or scope). To browse without one, use list_meetings."
    );
  }
  for (const k of ["fromISO", "toISO"] as const) {
    if (filters[k] && Number.isNaN(new Date(filters[k]!).getTime())) {
      return errorResult(`${k === "fromISO" ? "from" : "to"} must be an ISO 8601 date (e.g. 2026-11-01).`);
    }
  }
  const limit = clampLimit(args.limit, { fallback: SEARCH_DEFAULT, max: SEARCH_CAP });
  const cursor = typeof args.cursor === "string" && args.cursor.trim() ? args.cursor.trim() : undefined;
  const { results, nextCursor } = await searchMeetings(sessionCtxOf(ctx), { q: query || undefined, ...filters, limit, cursor });
  return jsonResult({
    results: results.map((r) => ({
      id: r.meeting.id,
      title: r.meeting.title,
      startedAt: r.meeting.startedAt,
      tldr: r.meeting.summary?.tldr || undefined,
      snippet: r.snippet,
      url: shareUrl(r.meeting),
    })),
    // Absent on the last page, so a reader loops `while (nextCursor)`.
    nextCursor: nextCursor ?? undefined,
  });
};

const getMeetingTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);

  const payload: Record<string, unknown> = {
    ...meetingRow(m),
    attendees: (m.invitedAttendees ?? []).map((a) => ({
      email: a.email,
      name: a.displayName,
      rsvp: a.responseStatus,
    })),
    // Whether the owner-only tools (update_meeting's visibility and shared_with,
    // create/revoke_meeting_link, archive, delete) will work for this caller.
    youOwn: canManageMeeting(m, ctx.userId),
    sharedWith: m.sharedWith ?? [],
    notes: m.enhancedNotes || m.rawNotes || null,
    // Action items carry their position as `index` — what set_action_item_done takes.
    // The removal tombstones are hashes for Enhance's merge, not content.
    summary: m.summary
      ? {
          ...m.summary,
          removedActionItemIds: undefined,
          actionItems: (m.summary.actionItems ?? []).map((a, index) => ({ index, ...a })),
        }
      : null,
    recordings: (m.recordings ?? []).length,
    recordingAvailable: (m.recordings ?? []).length > 0,
    recordingSegments: (m.recordings ?? []).map((recording) => ({
      id: recording.id,
      startedAt: recording.startedAt,
      durationSec: recording.durationSec,
      sizeBytes: recording.sizeBytes,
    })),
    transcriptSegments: m.transcript.length,
  };
  delete payload.tldr; // superseded by the full summary

  // How the transcript is held at rest (the Transcript tab's badge): counts only, no text opened.
  const protection = await getTranscriptProtection(m.id);
  payload.transcriptProtection = {
    state: protection ? transcriptProtectionState(protection) : "none",
    lines: protection?.lines ?? 0,
    sealed: protection?.sealed ?? 0,
  };
  // The owner's public link, as the Share dialog shows it (the link route is owner-only too).
  if (m.createdBy === ctx.userId) {
    const link = await getMeetingLink(m.id);
    payload.publicLink = link
      ? { url: linkUrl(link.token), expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null }
      : null;
  }

  // Links pasted into the in-call chat (plus any spoken into the transcript) —
  // the headline value of chat capture (#502), so they ride along by default.
  // The chat itself does too: unlike the transcript it is low-volume, and
  // "what was shared in chat" is exactly what a caller can't reconstruct from
  // the notes.
  const links = meetingSharedLinks(m);
  if (links.length > 0) payload.links = links;
  const chat = m.chatMessages ?? [];
  payload.chatMessages = chat.length;
  if (chat.length > 0) {
    payload.chat = {
      lines: chat
        .slice(0, CHAT_CAP)
        .map((c) => `[${formatClock(c.t)}] ${c.sender ?? "Participant"}: ${c.text}`),
      ...(chat.length > CHAT_CAP
        ? { truncated: `First ${CHAT_CAP} of ${chat.length} chat lines; the rest are in the web app.` }
        : {}),
    };
  }

  // A recorded call whose enhancement never landed reads as an empty meeting:
  // notes null, summary null, and a transcript the caller has no reason to ask
  // for — the tool description tells it to prefer the summary. Say so plainly,
  // and name the two ways out, rather than letting it report "nothing here".
  const summarized = !!m.summary || !!m.enhancedNotes?.trim();
  payload.summaryAvailable = summarized;
  if (!summarized && m.transcript.length > 0) {
    payload.hint =
      m.enhancement?.state === "queued" || m.enhancement?.state === "running"
        ? `A summary is being generated (${m.enhancement.state}): check back shortly.`
        : "This meeting was recorded but never summarized. Call get_meeting again with " +
          "include_transcript=true to read what was said, or enhance_meeting to have " +
          "Arctic generate the summary and notes." +
          (m.enhancement?.state === "failed" && m.enhancement.error
            ? ` The last attempt failed: ${m.enhancement.error}`
            : "");
  }

  if (args.include_transcript === true) {
    const pageCount = Math.max(1, Math.ceil(m.transcript.length / TRANSCRIPT_PAGE_SIZE));
    const requested = Math.trunc(Number(args.transcript_page) || 1);
    if (requested > pageCount) {
      return errorResult(
        `transcript_page ${requested} is past the end: this transcript has ${pageCount} page(s). ` +
          `Send transcript_page between 1 and ${pageCount}.`
      );
    }
    const page = Math.max(requested, 1);
    const slice = m.transcript.slice(
      (page - 1) * TRANSCRIPT_PAGE_SIZE,
      page * TRANSCRIPT_PAGE_SIZE
    );
    payload.transcript = {
      page,
      pageCount,
      pageSize: TRANSCRIPT_PAGE_SIZE,
      // Absent on the last page, so a reader loops `while (nextPage)`.
      nextPage: page < pageCount ? page + 1 : undefined,
      lines: slice.map(
        (seg) => `[${formatClock(seg.t)}] ${displayTranscriptSpeaker(m, seg)}: ${seg.text}`
      ),
      // Each line's id, in the same order: what remove_meeting_part takes.
      segmentIds: slice.map((seg) => seg.id),
    };
  }
  return jsonResult(payload);
};

const downloadRecordingTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  // The same visibility-scoped read as get_meeting and the web app's recording
  // route: a meeting the caller cannot open has no recording they can download.
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  const recordings = m.recordings ?? [];
  if (recordings.length === 0 || !m.botId) {
    return errorResult(
      `"${m.title}" has no screen recording. get_meeting → recordingAvailable says whether a ` +
        "meeting has one; retrying will not help."
    );
  }
  const recId = typeof args.recording_id === "string" ? args.recording_id.trim() : "";
  const rec = recId ? recordings.find((r) => r.id === recId) : recordings[0];
  if (!rec) {
    return errorResult(
      `"${m.title}" has no recording ${recId.slice(0, 40)}. Its recordings are ` +
        `${recordings.map((r) => r.id).join(", ")} (get_meeting → recordingSegments).`
    );
  }

  const url = `${appBase()}/api/meetings/${encodeURIComponent(m.id)}/recording?rec=${encodeURIComponent(rec.id)}`;
  const file = { mimeType: "video/mp4", fileName: `${m.title} (${rec.id}).mp4`, url };
  const extra = { meetingId: m.id, recordingId: rec.id, startedAt: rec.startedAt, durationSec: rec.durationSec };
  // Most recordings are far over the inline cap; the stored size says so
  // without touching the bot-service, and the link is the whole answer.
  if (rec.sizeBytes > MCP_INLINE_FILE_MAX_BYTES) return fileToolResult({ ...file, size: rec.sizeBytes }, extra);
  const read = await readRecording(m, rec, MCP_INLINE_FILE_MAX_BYTES);
  if (!read) {
    return errorResult(
      `The recording of "${m.title}" could not be read from the notetaker that holds it. This is ` +
        `usually temporary, so retry in a moment; the signed-in link is ${url}.`
    );
  }
  return fileToolResult({ ...file, ...read }, extra);
};

const getActionItemsTool: Handler = async (ctx, args) => {
  const assignee =
    typeof args.assignee === "string" ? args.assignee.trim().toLowerCase() : "";
  const includeDone = args.include_done === true;
  const limit = clampLimit(args.limit, { fallback: ACTION_ITEMS_DEFAULT, max: ACTION_ITEMS_CAP });
  const offset = offsetArg(args.offset);
  const from = parseBound(args.from, "start");
  const to = parseBound(args.to, "end");

  const all = await listMeetings(ctx.orgId, ctx.userId, ctx.email, ctx.role);
  const items: Record<string, unknown>[] = [];
  // Action items exist only inside AI summaries, so a recorded-but-never-
  // summarized meeting contributes nothing and looks identical to a meeting
  // with no actions. Count those and say so — an incomplete list presented as
  // complete is how someone misses what they owe.
  const unsummarized: { id: string; title: string; date: string }[] = [];
  for (const m of all) {
    const t = Date.parse(m.startedAt);
    if (from !== null && t < from) continue;
    if (to !== null && t >= to) continue;
    if (!m.summary) {
      // `listMeetings` strips transcripts, so "was anything actually said" is
      // not knowable here — a call that took place and has no summary is
      // reported regardless, and enhance_meeting refuses the empty ones.
      if (!NOT_HELD.includes(m.status) && m.status !== "not_recorded") {
        unsummarized.push({ id: m.id, title: m.title, date: m.startedAt });
      }
      continue;
    }
    if (!m.summary.actionItems?.length) continue;
    for (const [index, item] of m.summary.actionItems.entries()) {
      if (!includeDone && item.done) continue;
      if (assignee && !(item.owner ?? "").toLowerCase().includes(assignee)) continue;
      items.push({
        // `index` + `meetingId` is what set_action_item_done takes.
        index,
        itemId: item.id,
        text: item.text,
        owner: item.owner,
        // Set only when the owner is one of the meeting's invitees.
        ownerEmail: item.ownerEmail,
        // The day the meeting named (YYYY-MM-DD): "before" a deadline, "on" a day.
        due: item.due,
        dueKind: item.dueKind,
        done: item.done,
        meetingId: m.id,
        meetingTitle: m.title,
        meetingDate: m.startedAt,
      });
    }
  }
  const nextOffset = offset + limit < items.length ? offset + limit : undefined;
  return jsonResult({
    items: items.slice(offset, offset + limit),
    total: items.length,
    offset,
    nextOffset,
    unsummarizedMeetings: unsummarized.length ? unsummarized.slice(0, UNSUMMARIZED_LISTED) : undefined,
    unsummarizedCount: unsummarized.length || undefined,
    coverageNote: unsummarized.length
      ? `${unsummarized.length} meeting(s) in this range have no summary yet, so any actions ` +
        "agreed in them are NOT in this list. Run enhance_meeting on them to include their actions."
      : undefined,
  });
};

const findPersonTool: Handler = async (ctx, args) => {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  // An empty query lists everyone, as the People view does before anything is typed.
  const session = sessionCtxOf(ctx);

  if (query.includes("@")) {
    const person = await getPerson(session, query.toLowerCase());
    if (!person) {
      return errorResult(
        `No meeting contact has the address ${query.slice(0, 80)} in meetings you can see. Try ` +
          "find_person with part of their name, or search_meetings for where they came up. " +
          "(Members of this organization who never met are in list_members, for managers.)"
      );
    }
    return jsonResult({
      person: {
        ...person,
        image: undefined,
        recentMeetings: person.recentMeetings.map((m) => ({
          id: m.id,
          title: m.title,
          startedAt: m.startedAt,
        })),
      },
    });
  }
  const limit = clampLimit(args.limit, { fallback: PEOPLE_DEFAULT, max: PEOPLE_CAP });
  const cursor = typeof args.cursor === "string" && args.cursor.trim() ? args.cursor.trim() : undefined;
  const { people, nextCursor } = await listPeople(session, { q: query || undefined, limit, cursor });
  return jsonResult({
    people: people.map((p) => ({ ...p, image: undefined })),
    // More matched than were returned; pass nextCursor for the next page.
    truncated: nextCursor ? true : undefined,
    nextCursor: nextCursor ?? undefined,
  });
};

/**
 * Wall-clock minutes a person was in the room, summed across every stretch they
 * were present. Legacy records predate interval tracking and carry only
 * first/last seen — treat those as one continuous stretch, which is what the
 * field meant before intervals existed.
 */
function minutesPresent(p: DetectedParticipant): number {
  const spans = p.intervals?.length
    ? p.intervals
    : [{ joinedAt: p.firstSeenAt, leftAt: p.lastSeenAt }];
  const ms = spans.reduce((total, span) => {
    const start = Date.parse(span.joinedAt);
    const end = Date.parse(span.leftAt ?? p.lastSeenAt);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return total;
    return total + (end - start);
  }, 0);
  return Math.round(ms / 60_000);
}

const getAttendanceTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);

  const detected = m.detectedParticipants ?? [];
  const invited = m.invitedAttendees ?? [];
  // The bot scrapes the roster (Google Meet, Teams and Zoom) only on runs where
  // it made it in-call. Without it we know who was INVITED but not who showed,
  // and reporting every invitee as a no-show would be a confident lie.
  const rosterAvailable = detected.length > 0;

  const seenByEmail = new Map<string, DetectedParticipant>();
  for (const d of detected) {
    if (d.matchedEmail) seenByEmail.set(d.matchedEmail.toLowerCase(), d);
  }

  const attendees = invited.map((a) => {
    const seen = seenByEmail.get(a.email.toLowerCase());
    return {
      email: a.email,
      name: a.displayName,
      rsvp: a.responseStatus,
      isOrgMember: a.isOrgMember,
      attended: rosterAvailable ? !!seen : undefined,
      minutesPresent: seen ? minutesPresent(seen) : undefined,
      firstSeenAt: seen?.firstSeenAt,
      lastSeenAt: seen?.lastSeenAt,
      // >1 stretch means they dropped and came back.
      rejoins: seen?.intervals && seen.intervals.length > 1 ? seen.intervals.length - 1 : undefined,
    };
  });

  // Present in the room but not on the invite — forwarded invites, dial-ins,
  // anyone the organizer never added.
  const dropIns = detected
    .filter((d) => !d.matchedEmail)
    .map((d) => ({
      name: d.name,
      minutesPresent: minutesPresent(d),
      firstSeenAt: d.firstSeenAt,
      matchConfidence: d.matchConfidence,
    }));

  const noShows = rosterAvailable
    ? attendees
        .filter((a) => !a.attended)
        .map((a) => ({ email: a.email, name: a.name, rsvp: a.rsvp }))
    : undefined;

  // Who actually talked: present-but-silent is a different fact from absent,
  // and only the transcript carries it. `turns` counts transcript lines, not
  // turns as the web app folds them; clients already read it, so it keeps that
  // meaning. Talk time is added only when every line has a measured end, and
  // then it is the order, because the most lines is not the most speech.
  const inferred = inferredSpeakerLabels(m.transcript);
  const index = speakerIndex(m.transcript);
  const names = m.transcript.map((seg) => displayTranscriptSpeaker(m, seg, inferred, index));
  const lines = new Map<string, number>();
  for (const name of names) lines.set(name, (lines.get(name) ?? 0) + 1);
  const talk = talkTime(m.transcript, (_, i) => names[i]);
  const speakers = [...lines]
    .map(([name, count]) => ({ name, turns: count, ...talk?.get(name) }))
    .sort((a, b) => (b.talkSec ?? 0) - (a.talkSec ?? 0) || b.turns - a.turns);

  return jsonResult({
    meeting: {
      id: m.id,
      title: m.title,
      startedAt: m.startedAt,
      durationMin: Math.round(m.durationSec / 60),
      status: m.status,
      url: shareUrl(m),
    },
    organizer: m.organizerEmail
      ? { email: m.organizerEmail, isYou: m.organizerSelf || undefined }
      : undefined,
    counts: {
      invited: invited.length,
      accepted: invited.filter((a) => a.responseStatus === "accepted").length,
      declined: invited.filter((a) => a.responseStatus === "declined").length,
      noReply: invited.filter((a) => a.responseStatus === "needsAction").length,
      attended: rosterAvailable ? attendees.filter((a) => a.attended).length : undefined,
      dropIns: dropIns.length || undefined,
    },
    attendees,
    noShows,
    dropIns: dropIns.length ? dropIns : undefined,
    speakers,
    rosterAvailable,
    note: rosterAvailable
      ? undefined
      : invited.length
        ? "No live roster for this meeting (the bot reads it only once it is in the call), " +
          "so RSVPs are known but actual attendance is not. `speakers` below is " +
          "evidence of who was present and talking."
        : "This meeting has no calendar invite attached (dispatched manually or imported before " +
          "attendee capture), so there is no invite list to compare against.",
  });
};

const enhanceMeetingTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  // Visibility check BEFORE the queue: enqueueEnhance is the server-internal
  // entry point and takes an unscoped id, so this is the only thing standing
  // between a bearer token and any meeting in any org.
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  const templateArg = typeof args.template_id === "string" ? args.template_id.trim() : args.template_id;
  if (templateArg != null && !isNoteTemplateId(templateArg)) {
    return errorResult(
      `Unknown template_id ${JSON.stringify(args.template_id)}. Call list_note_templates for the ids ` +
        `(${NOTE_TEMPLATES.map((t) => t.id).join(", ")}), or leave it out.`
    );
  }
  const templateId = isNoteTemplateId(templateArg) ? templateArg : undefined;

  const state = m.enhancement?.state;
  if (state === "queued" || state === "running") {
    return jsonResult({
      meetingId: m.id,
      title: m.title,
      state,
      message:
        "Already being summarized: call get_meeting in about a minute to read it. Do not call " +
        "enhance_meeting again; it is already queued.",
    });
  }
  // Before the force check, so a caller who could never re-run it is not told
  // to try force=true. Same predicate as the web route and the Enhance button.
  if (!canEnhanceMeeting(m, ctx.userId)) return ownerOnly(m, "regenerate its summary");
  if ((m.summary || m.enhancedNotes?.trim()) && args.force !== true) {
    return errorResult(
      templateId
        ? `"${m.title}" already has notes. Pass force=true with template_id to rewrite them in ` +
            "that template: it REPLACES the enhanced notes, and keeps the summary and action items."
        : `"${m.title}" already has a summary: read it with get_meeting. Pass force=true to ` +
            "regenerate it, which REPLACES the existing summary and enhanced notes."
    );
  }

  // A template on written-up notes rewrites the notes only, as in the web app.
  const queued = templateId
    ? await enqueueEnhance(m.id, { templateId, notesOnly: true })
    : await enqueueEnhance(m.id);
  if (!queued) {
    return errorResult(
      `"${m.title}": ${NOTHING_TO_ENHANCE} (${m.transcript.length} segments recorded.) ` +
        "Retrying will not help until the meeting has a transcript."
    );
  }
  const template = noteTemplate(templateId)?.title;
  return jsonResult({
    meetingId: m.id,
    title: m.title,
    state: queued.enhancement?.state ?? "queued",
    transcriptSegments: m.transcript.length,
    template,
    url: shareUrl(m),
    message:
      queued.enhancement?.scope === "notes"
        ? `Queued. The notes are being rewritten in the "${template}" template; the summary, ` +
          "decisions and action items stay as they are. Call get_meeting in a minute to read them."
        : `Queued. The summary and notes are being generated: call get_meeting in a minute to ` +
          "read them. They will also appear in the web app.",
  });
};

/** The built-in note templates, for enhance_meeting's template_id. */
const listNoteTemplatesTool: Handler = async () =>
  jsonResult({
    templates: NOTE_TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      sections: t.sections.map((s) => s.title),
    })),
    note:
      "Pass an id as enhance_meeting's template_id. A meeting with no template of its own is " +
      "written in the one its owner last used for the same recurring meeting, else standard.",
  });

const reminderRow = (r: Awaited<ReturnType<typeof listReminders>>[number]) => ({
  id: r.id,
  text: r.text,
  match: r.match ?? undefined,
  createdAt: r.createdAt,
  deliveredAt: r.deliveredAt ?? undefined,
  deliveredMeetingId: r.deliveredMeetingId ?? undefined,
});

const remindInMeetingTool: Handler = async (ctx, args) => {
  const text = typeof args.text === "string" ? args.text : "";
  const match = typeof args.meeting_title_contains === "string" ? args.meeting_title_contains : null;
  try {
    const r = await addReminder({ userId: ctx.userId, orgId: ctx.orgId }, text, match);
    return jsonResult({
      reminder: reminderRow(r),
      message: r.match
        ? `Saved. The notetaker will post this in the chat of your next call whose title contains "${r.match}".`
        : "Saved. The notetaker will post this in the chat of the next call it joins for you. " +
          "Pass meeting_title_contains to hold it for a specific recurring meeting (e.g. 'daily').",
    });
  } catch (err) {
    if (err instanceof ReminderError) return errorResult(err.message);
    throw err;
  }
};

const listRemindersTool: Handler = async (ctx, args) => {
  const reminders = await listReminders(ctx.userId, {
    includeDelivered: args.include_delivered === true,
  });
  const limit = clampLimit(args.limit, { fallback: REMINDERS_DEFAULT, max: REMINDERS_CAP });
  const offset = offsetArg(args.offset);
  const nextOffset = offset + limit < reminders.length ? offset + limit : undefined;
  return jsonResult({
    reminders: reminders.slice(offset, offset + limit).map(reminderRow),
    total: reminders.length,
    offset,
    nextOffset,
  });
};

const cancelReminderTool: Handler = async (ctx, args) => {
  const id = typeof args.reminder_id === "string" ? args.reminder_id.trim() : "";
  if (!id) return errorResult("reminder_id is required: the id from list_reminders.");
  const removed = await cancelReminder(ctx.userId, id);
  if (!removed) {
    return errorResult(
      `No pending reminder ${id.slice(0, 40)}: it may already have been posted (a posted one ` +
        "cannot be cancelled), or it isn't yours. list_reminders shows your pending ones; " +
        "include_delivered=true shows the posted ones too."
    );
  }
  return jsonResult({ cancelled: id });
};

// ---- Meeting lifecycle ---------------------------------------------------------
//
// The archive / delete / stop / link and connection doors the web app already
// has, each behind the guard its route uses. Archive and delete are owner-only
// with no admin rung, so no role is consulted here at all.

const setMeetingArchivedTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  if (typeof args.archived !== "boolean") {
    return errorResult("archived must be a boolean: true archives, false restores.");
  }
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  if (!canManageMeeting(m, ctx.userId)) return ownerOnly(m, "archive it");
  // Merge onto a fresh read, as the PATCH route does, so a status flip from the
  // dispatch sweep between the two reads is not written back over.
  const fresh = (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? m;
  const archivedAt = args.archived ? (fresh.archivedAt ?? new Date().toISOString()) : undefined;
  await upsertMeeting({ ...fresh, archivedAt });
  publish(ctx.orgId, { topic: "meeting", id });
  return jsonResult({ meetingId: id, title: m.title, archived: args.archived, archivedAt: archivedAt ?? null });
};

const deleteMeetingTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  if (!canManageMeeting(m, ctx.userId)) return ownerOnly(m, "delete it");
  // A live bot would keep writing segments into a meeting that no longer exists.
  if (isActive(m.status)) {
    return errorResult(
      `"${m.title}" is live: stop the bot first (stop_meeting_bot with this meeting_id), then ` +
        "call delete_meeting again. Nothing was deleted."
    );
  }
  await deleteMeeting(id, ctx.orgId);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "meeting.deleted", subjectType: "meeting", subjectId: id });
  await deleteMeetingRecordings(m);
  publish(ctx.orgId, { topic: "meetings" });
  // The CRM drops its copy, when this box tells it (CRM_WEBHOOK_FOLLOW_VISIBILITY).
  void notifyCrmDeleted(m).catch(() => {});
  return jsonResult({ deleted: id, title: m.title });
};

const stopMeetingBotTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  // Idempotent, like the route: an already-finished bot satisfies the intent.
  if (!isActive(m.status)) {
    return jsonResult({ meetingId: id, title: m.title, status: m.status, alreadyFinished: true });
  }
  if (m.botId) await stopBot(m.botId, m.botOrigin);
  const recorded = m.transcript.length > 0;
  const stopped = await upsertMeeting({
    ...m,
    status: recorded ? "done" : "failed",
    failureReason: recorded ? m.failureReason : "Stopped before the bot joined.",
  });
  publish(ctx.orgId, { topic: "meeting", id });
  return jsonResult({ meetingId: id, title: m.title, status: stopped.status });
};

const revokeMeetingLinkTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  // Owner-only, exactly like the link route's requireOwner — not admins.
  if (m.createdBy !== ctx.userId) return ownerOnly(m, "revoke its public link");
  const hadLink = (await getMeetingLink(id)) !== null;
  await revokeMeetingLink(id);
  return jsonResult({
    meetingId: id,
    title: m.title,
    revoked: hadLink,
    message: hadLink
      ? "The public link is revoked: its URL no longer opens the meeting."
      : "This meeting had no public link; nothing changed. create_meeting_link makes one.",
  });
};

const disconnectCalendarTool: Handler = async (ctx, args) => {
  const provider = args.provider as CalendarProvider;
  const known: readonly string[] = [...CALENDAR_PROVIDERS, "ics"];
  if (!known.includes(provider)) {
    return errorResult(`provider must be one of: ${known.join(", ")} (get_settings → myCalendar.provider).`);
  }
  // Own user only, like app/api/calendar/disconnect — there is no way to name anyone else.
  const calendar = await readMyCalendar(ctx);
  if (!calendar.ok) return errorResult(calendar.error);
  const connection = calendar.connection;
  if (!connection) {
    return errorResult("No calendar is connected to your account, so there is nothing to disconnect.");
  }
  const connected = connection.provider ?? "google";
  if (connected !== provider) {
    return errorResult(
      `Your connected calendar is ${connected}, not ${provider}. Call again with provider ` +
        `"${connected}" (and confirm "${connected}") if that is the one to disconnect.`
    );
  }
  await disconnectCalendar(ctx.userId);
  return jsonResult({
    disconnected: provider,
    message:
      "Calendar disconnected: the notetaker stops joining its meetings on its own and the stored " +
      "tokens are gone. Meetings already imported or recorded are untouched.",
  });
};

// ---- Sending the notetaker ----------------------------------------------------
//
// The two doors the web app has — "New meeting" (POST /api/bots) and the
// banner's "Send bot again" (POST /api/meetings/[id]/bot) — through the same
// lib/meeting-dispatch.ts the routes call, so validation, the org's default
// sharing level, the rejoin window and the fleet's capacity refusal are
// identical. Both reach the bot service, so both are open-world.

/** A dispatch refusal as the next step an agent can take. */
function dispatchFailure(
  r: Extract<DispatchResult, { ok: false }>,
  retry?: { hadBot: boolean }
): McpToolResult {
  const nothing = retry ? "No new bot was sent" : "Nothing was dispatched and no meeting was created";
  const stoppedNote = retry?.hadBot ? " The meeting's previous bot was already stopped." : "";
  switch (r.reason) {
    case "invalid_url":
      return errorResult(
        `${r.error} Send the full join link (Google Meet, Zoom or Teams), a Meet code like ` +
          "abc-defg-hij, or a Zoom meeting ID. Nothing was dispatched."
      );
    case "invalid_visibility":
      return errorResult(
        `visibility must be one of: ${VISIBILITY_ORDER.join(", ")}, or omitted for the organization's ` +
          "default. Nothing was dispatched."
      );
    case "invalid_passcode":
      return errorResult(`passcode must be ${PASSCODE_MAX} characters or fewer. Nothing was dispatched.`);
    case "demo":
      return errorResult(
        "This install has no bot service configured (demo mode), so no bot can be sent to a real " +
          "call. Retrying will not help."
      );
    case "not_organizer":
      return errorResult(`${r.error} ${nothing}. Retrying is refused the same way.`);
    case "imported":
      return errorResult(`${r.error} It has no call to send a bot into. ${nothing}.`);
    case "too_late":
      return errorResult(
        `${r.error} Nothing was dispatched. If the call is in fact still running, ` +
          "dispatch_meeting_bot with its join link starts a new meeting record for it."
      );
    case "already_dispatching":
      return errorResult(
        `${r.error} Do not retry: call get_meeting with this meeting_id in a minute to follow it.`
      );
    case "knocking":
      return errorResult(
        `${r.error} ${nothing}. Do not retry: tell the host to admit the bot, and follow it with ` +
          "get_meeting."
      );
    case "cooling_down":
      return errorResult(`${r.error} ${nothing}. Retrying before then is refused the same way.`);
    case "capacity":
      return errorResult(
        `${r.error} ${nothing}.${stoppedNote} Calling again ` +
          "is safe but only helps once a bot frees up: wait a few minutes. A manager can see free " +
          "slots with get_fleet_health."
      );
    case "playground_limit":
      return errorResult(
        `${r.error} ${nothing}. Calling again is refused the same way until that notetaker has left: ` +
          "stop_meeting_bot on the meeting it is in frees it now."
      );
    case "bot_service":
      return errorResult(
        `The bot service refused the dispatch: ${r.error.replace(/\.$/, "")}. ${nothing}.${stoppedNote} Calling again ` +
          "is safe but will fail the same way until the " +
          "cause is fixed; a manager can check get_fleet_health."
      );
  }
}

const dispatchMeetingBotTool: Handler = async (ctx, args) => {
  const url = typeof args.url === "string" ? args.url.trim() : "";
  if (!url) {
    return errorResult(
      "url is required: the meeting's join link (Google Meet, Zoom or Teams) or a Meet code like abc-defg-hij."
    );
  }
  if (args.title !== undefined && typeof args.title !== "string") {
    return errorResult("title must be a string, or omitted to name the meeting after its platform.");
  }
  const result = await dispatchNewMeeting(ctx, {
    meetingUrl: url,
    title: args.title,
    visibility: args.visibility,
  });
  if (!result.ok) return dispatchFailure(result);
  const m = result.meeting;
  return jsonResult({
    meetingId: m.id,
    title: m.title,
    status: m.status,
    platform: m.platform,
    meetingUrl: m.meetingUrl,
    visibility: visibilityOf(m),
    simulated: result.simulated || undefined,
    url: shareUrl(m),
    message: result.simulated
      ? "This install has no bot service (demo mode): a simulated meeting with a short canned " +
        "transcript was created instead. Call get_meeting with this meetingId to read it."
      : "The notetaker is on its way. Call get_meeting with this meetingId to follow it: status goes " +
        "scheduled → joining → (waiting_admission →) in_call/recording → done, or failed with a " +
        "reason. Do not call dispatch_meeting_bot again for this call: that sends a second bot; " +
        "use retry_meeting_bot with this meetingId instead.",
  });
};

const retryMeetingBotTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  if (args.passcode !== undefined && typeof args.passcode !== "string") {
    return errorResult("passcode must be a string (the Zoom passcode), or omitted.");
  }
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  const result = await redispatchMeeting(ctx, m, args.passcode);
  if (!result.ok) return dispatchFailure(result, { hadBot: !!m.botId && (result.reason === "capacity" || result.reason === "bot_service") });
  return jsonResult({
    meetingId: m.id,
    title: m.title,
    status: result.meeting.status,
    replacedPreviousBot: !!m.botId || undefined,
    message:
      "A fresh notetaker is on its way; anything already transcribed is kept and added to. Call " +
      "get_meeting with this meeting_id to follow it.",
  });
};

function linkUrl(token: string): string {
  return `${appBase()}/s/${token}`;
}

const createMeetingLinkTool: Handler = async (ctx, args) => {
  if (playgroundOn()) return errorResult(`${PLAYGROUND_PUBLIC_LINK_REFUSAL} Nothing was changed; retrying will not help.`);
  if (publicLinksOff()) return errorResult(`${PUBLIC_LINKS_OFF_REFUSAL} Nothing was changed; retrying will not help.`);
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  if (args.rotate !== undefined && typeof args.rotate !== "boolean") {
    return errorResult("rotate must be a boolean: true replaces the link with a new URL.");
  }
  const expiry = args.expires_at === undefined ? undefined : parseLinkExpiry(args.expires_at);
  if (expiry && typeof expiry === "object") {
    return errorResult(
      `expires_at: ${expiry.error}. Send a future ISO 8601 date (e.g. 2026-12-31T23:59:59Z), or null ` +
        "for a link that never expires. Nothing was changed."
    );
  }
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  // Owner-only, exactly like the link route's requireOwner — not admins.
  if (m.createdBy !== ctx.userId) return ownerOnly(m, "manage its public link");

  const existing = await getMeetingLink(id);
  // An existing link is handed back, not silently replaced: rotating kills the
  // URL everyone already holds, so it takes an explicit rotate=true (and the
  // confirm echo; see confirmValue in mcp-server.ts).
  if (existing && args.rotate !== true) {
    if (expiry !== undefined) await setMeetingLinkExpiry(id, expiry);
    const expiresAt = expiry !== undefined ? expiry : existing.expiresAt ? new Date(existing.expiresAt).toISOString() : null;
    return jsonResult({
      meetingId: id,
      title: m.title,
      url: linkUrl(existing.token),
      expiresAt,
      created: false,
      message:
        (expiry !== undefined ? "Kept the existing link and updated its expiry. " : "This meeting already has a public link; here it is. ") +
        "Anyone with it can view the meeting. rotate=true replaces it with a new URL (the old one " +
        "stops working); revoke_meeting_link removes it.",
    });
  }

  const link = await createMeetingLink(id, ctx.userId, expiry ?? null);
  if (!link) {
    return errorResult(
      "This install has no database for link storage, so public links are unavailable here. " +
        "Retrying will not help."
    );
  }
  return jsonResult({
    meetingId: id,
    title: m.title,
    url: linkUrl(link.token),
    expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
    created: true,
    rotated: existing ? true : undefined,
    message:
      (existing ? "Rotated: the previous URL no longer opens the meeting. " : "") +
      `${shareLinkNote()} revoke_meeting_link removes it.`,
  });
};

// Switched off for good (lib/email-notes.ts). The name stays: a client caches tools/list.
const emailMeetingNotesTool: Handler = async () =>
  errorResult(`${EMAIL_NOTES_DISABLED} Nothing was sent; do not retry. To let someone open the meeting, use update_meeting with shared_with (owner only) or create_meeting_link.`);

/**
 * Title, visibility and per-person shares — the fields PATCH /api/meetings/[id]
 * takes, behind the same guards: only the owner may change its title, move its
 * visibility or change who it is shared with (an unchanged title still passes).
 */
/**
 * The rest of what the meeting page saves (speaker names, the invite list, the
 * calendar popover's "Record this meeting", the share nudge's dismissal) goes
 * through the PATCH route's own code, `patchMeetingRoute`, in one write with
 * whichever of title, visibility and shared_with came too. The owner's own
 * notes are not among them: no tool puts words of the agent's own into a
 * meeting's notes (the header above), so they are typed by a person.
 */
const PAGE_FIELDS = ["speaker_names", "invited_attendees", "auto_join", "dismiss_share_nudge"] as const;

async function patchThroughRoute(ctx: McpAuthCtx, id: string, args: Record<string, unknown>): Promise<McpToolResult> {
  const patch: Record<string, unknown> = {};
  if (args.title !== undefined) patch.title = typeof args.title === "string" ? args.title.trim() : args.title;
  if (args.visibility !== undefined) patch.visibility = args.visibility;
  if (args.shared_with !== undefined) patch.sharedWith = args.shared_with;
  if (args.speaker_names !== undefined) patch.speakerNames = args.speaker_names;
  if (args.invited_attendees !== undefined) {
    patch.invitedAttendees = Array.isArray(args.invited_attendees)
      ? args.invited_attendees.map((a) =>
          a && typeof a === "object"
            ? {
                email: (a as Record<string, unknown>).email,
                displayName: (a as Record<string, unknown>).name,
                responseStatus: (a as Record<string, unknown>).rsvp,
              }
            : a,
        )
      : args.invited_attendees;
  }
  if (args.auto_join !== undefined) patch.autoJoinOverride = args.auto_join === "default" ? null : args.auto_join;
  if (args.dismiss_share_nudge === true) patch.shareNudgeDismissedAt = new Date().toISOString();
  const res = await patchMeetingRoute(sessionOf(ctx), routeRequest("PATCH", `/api/meetings/${encodeURIComponent(id)}`, { body: patch }), id);
  if (!res.ok) return fromRoute(res);
  const { meeting } = (await res.json()) as { meeting: Meeting };
  return jsonResult({
    meetingId: id,
    title: meeting.title,
    visibility: visibilityOf(meeting),
    sharedWith: meeting.sharedWith ?? [],
    invitedAttendees: (meeting.invitedAttendees ?? []).map((a) => a.email),
    speakerNames: meeting.speakerNames ?? {},
    autoJoin: meeting.autoJoinOverride ?? "default",
    saved: ["title", "visibility", "shared_with", ...PAGE_FIELDS].filter((k) => args[k] !== undefined),
  });
}

const updateMeetingTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  const has = (k: string) => args[k] !== undefined;
  if (!has("title") && !has("visibility") && !has("shared_with") && !PAGE_FIELDS.some(has)) {
    return errorResult(
      "Nothing to update: send title, visibility, shared_with, speaker_names, invited_attendees, " +
        "auto_join, dismiss_share_nudge, or any combination."
    );
  }
  if (has("title") && (typeof args.title !== "string" || !args.title.trim())) {
    return errorResult("title must be a non-empty string. Nothing was saved.");
  }
  if (has("visibility") && !isVisibility(args.visibility)) {
    return errorResult(`visibility must be one of: ${VISIBILITY_ORDER.join(", ")}. Nothing was saved.`);
  }
  if (has("shared_with") && !Array.isArray(args.shared_with)) {
    return errorResult(
      "shared_with must be a list of email addresses: the complete list (get_meeting → sharedWith " +
        "is the current one), or [] to share with nobody. Nothing was saved."
    );
  }

  if (has("speaker_names") && (typeof args.speaker_names !== "object" || args.speaker_names === null || Array.isArray(args.speaker_names))) {
    return errorResult("speaker_names must be an object mapping a transcript speaker label to a name. Nothing was saved.");
  }
  if (has("auto_join") && !["join", "skip", "default"].includes(String(args.auto_join))) {
    return errorResult('auto_join must be "join", "skip" or "default" (follow your calendar rule). Nothing was saved.');
  }

  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  const isOwner = m.createdBy === ctx.userId;
  if (has("visibility") && !isOwner) return ownerOnly(m, "change its visibility");
  if (PAGE_FIELDS.some(has)) return patchThroughRoute(ctx, id, args);
  if (has("title") && !canManageMeeting(m, ctx.userId) && (args.title as string).trim() !== m.title) {
    return ownerOnly(m, "rename it");
  }

  let sharedWith: string[] | undefined;
  let addedShares: string[] = [];
  let dropped: string[] = [];
  if (has("shared_with")) {
    sharedWith = normalizeSharedWith(args.shared_with);
    const changed =
      JSON.stringify([...(m.sharedWith ?? [])].sort()) !== JSON.stringify([...sharedWith].sort());
    if (!isOwner && changed) return ownerOnly(m, "change who it is shared with");
    const kept = new Set(sharedWith);
    dropped = (args.shared_with as unknown[])
      .map((e) => (typeof e === "string" ? e.trim().toLowerCase() : String(e)))
      .filter((e) => !kept.has(e));
    const before = new Set((m.sharedWith ?? []).map((e) => e.toLowerCase()));
    addedShares = sharedWith.filter((e) => !before.has(e) && e !== ctx.email.toLowerCase());
  }

  // Merge onto a fresh read, as the PATCH route does, so a status flip from the
  // dispatch sweep between the two reads is not written back over.
  const fresh = (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? m;
  const visibility = has("visibility") ? (args.visibility as Meeting["visibility"]) : undefined;
  const visibilityChanged = visibility !== undefined && visibilityOf(fresh) !== visibility;
  const updated: Meeting = {
    ...fresh,
    ...(has("title") ? { title: (args.title as string).trim() } : {}),
    ...(visibility !== undefined ? { visibility } : {}),
    ...(visibilityChanged ? { visibilitySource: "user" as const } : {}),
    ...(sharedWith !== undefined ? { sharedWith } : {}),
  };
  await upsertMeeting(updated);
  publish(ctx.orgId, { topic: "meeting", id });
  void notifyCrmUpdated(fresh, updated).catch(() => {});

  // Best-effort, exactly as the route: the grant is saved whatever the email does.
  if (addedShares.length > 0) void notifyShared(updated, addedShares, ctx);
  const notify = addedShares.length > 0 && emailConfigured() && checkRateLimit(ctx.userId).ok;
  if (notify) void notifyNewShares(updated, addedShares, ctx).catch(() => {});

  return jsonResult({
    meetingId: id,
    title: updated.title,
    visibility: visibilityOf(updated),
    sharedWith: updated.sharedWith ?? [],
    saved: ["title", "visibility", "shared_with"].filter(has),
    newlyShared: addedShares.length ? addedShares : undefined,
    notified: addedShares.length ? notify : undefined,
    droppedFromSharedWith: dropped.length
      ? { entries: dropped.slice(0, 20), why: `not a valid address, a duplicate, or past the ${SHARED_WITH_MAX}-address cap` }
      : undefined,
  });
};

const setActionItemDoneTool: Handler = async (ctx, args) => {
  const id = meetingIdArg(args);
  if (!id) return missingMeetingId();
  if (typeof args.done !== "boolean") {
    return errorResult("done must be a boolean: true marks the item done, false re-opens it.");
  }
  const m = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return notVisible(id);
  const items: ActionItem[] = m.summary?.actionItems ?? [];
  if (!m.summary || items.length === 0) {
    return errorResult(
      `"${m.title}" has no action items${m.summary ? "" : " (it has no summary yet: enhance_meeting writes one)"}. ` +
        "Nothing was changed."
    );
  }
  const itemId = typeof args.item_id === "string" ? args.item_id.trim() : "";
  const index = itemId ? items.findIndex((a) => a.id === itemId) : Number(args.index);
  if (!Number.isInteger(index) || index < 0 || index >= items.length) {
    return errorResult(
      (itemId ? `No action item ${itemId.slice(0, 40)} in "${m.title}". ` : "") +
        `index must be an integer from 0 to ${items.length - 1}: the item's index from ` +
        "get_action_items or get_meeting → summary.actionItems. Nothing was changed."
    );
  }
  const item = items[index];

  // The web app's own tick path: PATCH /api/meetings/[id] with a summary runs
  // `applySummaryPatch`, which takes only `done` per item id, onto a fresh read.
  const fresh = (await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role)) ?? m;
  const patch = { actionItems: [{ id: item.id, done: args.done }] } as unknown as MeetingSummary;
  const summary = applySummaryPatch(fresh.summary, patch);
  const after = summary?.actionItems.find((a) => a.id === item.id);
  if (!after || after.done !== args.done) {
    return errorResult(
      `The summary of "${m.title}" changed while this ran (it was regenerated), so the item is ` +
        "gone. Nothing was changed; read the items again with get_meeting and pick the new index."
    );
  }
  if (item.done !== args.done) {
    await upsertMeeting({ ...fresh, summary });
    publish(ctx.orgId, { topic: "meeting", id });
  }
  return jsonResult({
    meetingId: id,
    index,
    itemId: item.id,
    text: item.text,
    owner: item.owner,
    done: args.done,
    changed: item.done !== args.done,
  });
};

/**
 * A read whose answer holds words from the call: anyone in a meeting can say or
 * type them, and a calendar invite's author writes its title. The suite's note
 * rides beside the payload, on success only.
 */
const outsideText =
  (handler: Handler): Handler =>
  async (ctx, args) => {
    const result = await handler(ctx, args);
    return result.isError ? result : withUntrustedNote(result);
  };

export const recallToolset: McpToolset = [
  {
    def: {
      name: "list_meetings",
      title: "List meetings held this week or in any period, and who attended",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List which meetings were held this week or between two dates, and who attended, by email (to " +
        "match a meeting to a deal's contact): calls the notetaker recorded or will join, visible to " +
        "you (org-shared plus your own private ones). By default only meetings that took place, " +
        "newest first; status='upcoming' for the forward calendar, 'all' for both. Each row: id, " +
        "title, time, status, the first 3 participants and attendees with counts, and the TL;DR " +
        "clipped to 200 chars (get_meeting has the rest). from/to (YYYY-MM-DD or ISO) narrow the " +
        "range; limit (default 25, max 50) and offset page.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "Earliest meeting date: YYYY-MM-DD (a UTC day) or ISO 8601" },
          to: { type: "string", description: "Latest meeting date, inclusive: YYYY-MM-DD (a UTC day) or ISO 8601" },
          status: {
            type: "string",
            enum: ["past", "upcoming", "all"],
            description:
              "'past' (default) = meetings that happened; 'upcoming' = scheduled but not yet " +
              "held, soonest first; 'all' = both",
          },
          limit: { type: "integer", minimum: 1, maximum: 50, description: "Max meetings to return, 1-50 (default 25; more is clamped to 50)" },
          offset: { type: "integer", minimum: 0, description: "Zero-based result offset; pass the previous page's nextOffset" },
          source: { type: "string", enum: [...SOURCE_FILTERS], description: SOURCE_PARAM },
        },
      },
    },
    handler: outsideText(listMeetingsTool),
  },
  {
    def: {
      name: "search_meetings",
      title: "Search meetings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Full-text search across meeting titles, summaries, notes, attendees, transcripts, and " +
        "in-call chat messages. " +
        "Returns matching meetings with a highlighted snippet of the best match, best first. " +
        "Narrow it as the search page does by platform, source, dates, a person, a topic, sharing level or " +
        "scope (a filter alone, without query, also works). " +
        "Use get_meeting with a result id for the full notes. Pages: pass nextCursor back as " +
        "cursor until it is absent.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words or phrase to search for (may be left out when a filter is given)" },
          limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results, 1-50 (default 10)" },
          cursor: { type: "string", description: "The previous page's nextCursor, to read the next page" },
          platform: { type: "string", enum: [...PLATFORMS], description: "Only meetings on this platform" },
          source: { type: "string", enum: [...SOURCE_FILTERS], description: SOURCE_PARAM },
          from: { type: "string", description: "Only meetings on or after this ISO 8601 date" },
          to: { type: "string", description: "Only meetings before this ISO 8601 date" },
          person: { type: "string", description: "Only meetings with this person, by email address" },
          topic: { type: "string", description: "Only meetings whose summary lists this topic" },
          visibility: { type: "string", enum: [...VISIBILITY_ORDER], description: "Only meetings at this sharing level" },
          scope: { type: "string", enum: ["mine", "org"], description: "mine: meetings you recorded; org: meetings shared with the organization" },
        },
      },
    },
    handler: outsideText(searchMeetingsTool),
  },
  {
    def: {
      name: "get_meeting",
      title: "Get meeting details",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Fetch one meeting: attendees, AI summary (TL;DR, decisions, action items with their " +
        "`index`, topics), notes, links shared in the call, in-call chat (first 200 lines), " +
        "`sharedWith`, and `youOwn` (whether owner-only tools will work). The raw transcript only " +
        "with include_transcript=true, 200 lines a page: follow transcript.nextPage until absent. " +
        "Prefer the notes/summary unless exact wording matters.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          include_transcript: {
            type: "boolean",
            description: "Include a page of raw transcript lines (default false)",
          },
          transcript_page: { type: "integer", minimum: 1, description: "Transcript page number, 1-based (default 1)" },
        },
        required: ["meeting_id"],
      },
    },
    handler: outsideText(getMeetingTool),
  },
  {
    def: {
      name: "download_recording",
      title: "Download a meeting recording",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Download a meeting's screen recording (MP4) as a file in the result, with the signed-in " +
        "link a person opens. A recording over 10 MB comes back as the link only, which is most " +
        "of them. A meeting can have several recordings: pass recording_id from get_meeting → " +
        "recordingSegments, or leave it out for the first.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          recording_id: {
            type: "string",
            description: "Recording id from get_meeting → recordingSegments (default the first)",
          },
        },
        required: ["meeting_id"],
      },
    },
    handler: downloadRecordingTool,
  },
  {
    def: {
      name: "get_action_items",
      title: "Get action items",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Aggregate action items from the AI summaries of every meeting you can see, with the " +
        "meeting each item came from. Open items only by default; include_done=true adds " +
        "completed ones. Filter with assignee (name substring) and from/to dates. " +
        "Items live only inside summaries, so meetings that were never summarized are listed " +
        "separately in `unsummarizedMeetings` (the first 20; `unsummarizedCount` is the total): " +
        "report that gap rather than presenting the list as complete. Each item has meetingId + " +
        "index + itemId, which set_action_item_done takes. Pages of up to 500 (default 100); " +
        "follow nextOffset.",
      inputSchema: {
        type: "object",
        properties: {
          assignee: { type: "string", description: "Only items whose owner matches this name (substring)" },
          include_done: { type: "boolean", description: "Also return completed items (default false)" },
          limit: { type: "integer", minimum: 1, maximum: 500, description: "Max items to return, 1-500 (default 100)" },
          offset: { type: "integer", minimum: 0, description: "Zero-based item offset; pass the previous page's nextOffset" },
          from: { type: "string", description: "Earliest meeting date: YYYY-MM-DD (a UTC day) or ISO 8601" },
          to: { type: "string", description: "Latest meeting date, inclusive: YYYY-MM-DD (a UTC day) or ISO 8601" },
        },
      },
    },
    handler: outsideText(getActionItemsTool),
  },
  {
    def: {
      name: "find_person",
      title: "Find a person",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Look up people you meet with (meeting contacts, not organization members: that is " +
        "list_members). A name query returns matching people with meeting counts, `limit` at a " +
        "time (default 8); `truncated` means more matched: pass nextCursor as cursor. An email " +
        "query returns that person's profile: topics discussed together and recent shared meetings. " +
        "An empty query lists everyone you have met, as the People view does.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "A person's name or email address; empty lists everyone" },
          limit: { type: "integer", minimum: 1, maximum: 50, description: "Max people for a name query, 1-50 (default 8)" },
          cursor: { type: "string", description: "The previous page's nextCursor, to read the next page" },
        },
        required: ["query"],
      },
    },
    handler: outsideText(findPersonTool),
  },
  {
    def: {
      name: "get_attendance",
      title: "Get meeting attendance",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get a meeting's attendance: who was invited, how they RSVP'd, and who actually turned up: with " +
        "minutes present, rejoins, no-shows, and drop-ins who were never on the invite. " +
        "`speakers` counts each speaker's transcript lines (`turns`), so present-but-silent is " +
        "distinguishable from absent; a timed transcript adds `talkSec` and `share` of speech, " +
        "ranked by it. Live attendance comes from the bot's roster scrape, which exists only " +
        "for calls the bot joined: when `rosterAvailable` is false, RSVPs are known " +
        "but actual attendance is NOT: say so rather than treating invitees as no-shows.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: {
            type: "string",
            description: "Meeting id from list_meetings or search_meetings",
          },
        },
        required: ["meeting_id"],
      },
    },
    handler: outsideText(getAttendanceTool),
  },
  {
    def: {
      name: "list_note_templates",
      title: "List note templates",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "The note templates enhance_meeting can write a meeting's notes in (stand-up, sales " +
        "discovery, one-to-one and more), each with its id and section headings. Pass an id as " +
        "template_id. A meeting with no template of its own uses the one its owner last used for " +
        'the same recurring meeting; "standard" is free-form notes.',
      inputSchema: { type: "object", properties: {} },
    },
    handler: listNoteTemplatesTool,
  },
  {
    def: {
      name: "enhance_meeting",
      title: "Generate a meeting summary",
      // Destructive only with force=true (it replaces a summary); the confirm
      // echo is asked for exactly then — see `confirmValue` in mcp-server.ts.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Summarize a recorded meeting that has no summary yet: the same job the " +
        "web app's Enhance button runs, writing the TL;DR, decisions, action items and enhanced " +
        "notes onto the meeting for everyone who can see it. Use it when get_meeting reports " +
        "summaryAvailable=false; it writes from the transcript. Runs in the background: call " +
        "get_meeting again in a minute. template_id (list_note_templates) shapes the notes. " +
        "Refuses if a summary exists unless force=true (owner only), which REPLACES the summary " +
        "and notes (with template_id, only the notes); only then must confirm repeat the meeting_id.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: {
            type: "string",
            description: "Meeting id from list_meetings or search_meetings",
          },
          force: {
            type: "boolean",
            description:
              "Regenerate even if a summary already exists, replacing it (default false)",
          },
          template_id: {
            type: "string",
            description:
              "A note template id from list_note_templates. Saved on the meeting. On a meeting " +
              "that already has notes it rewrites only the notes (with force=true); the summary, " +
              "decisions and action items stay.",
          },
        },
        required: ["meeting_id"],
      },
    },
    handler: enhanceMeetingTool,
  },
  {
    def: {
      name: "remind_in_meeting",
      title: "Raise this in my next meeting",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Queue a reminder to be raised in an upcoming call. The notetaker posts it into the meeting " +
        "chat when it joins the next call dispatched from your account, so everyone in the room " +
        "sees it: it is NOT a private note. Use meeting_title_contains to hold it for a " +
        "specific recurring meeting ('daily', 'standup', 'retro') instead of whichever call " +
        "happens first. Delivered once, then it stops. Keep it short: it goes into a chat.",
      inputSchema: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "What to raise, as it should appear in the meeting chat (max 400 chars)",
          },
          meeting_title_contains: {
            type: "string",
            description:
              "Only deliver to a meeting whose title contains this text, case-insensitive " +
              "(e.g. 'daily'). Omit for the next call of any kind.",
          },
        },
        required: ["text"],
      },
    },
    handler: remindInMeetingTool,
  },
  {
    def: {
      name: "list_reminders",
      title: "List meeting reminders",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List your queued reminders that haven't been posted into a call yet, newest first; the " +
        "id is what cancel_reminder takes. include_delivered=true also returns ones already " +
        "posted, with the meeting they went to. Pages with limit/offset; follow nextOffset.",
      inputSchema: {
        type: "object",
        properties: {
          include_delivered: {
            type: "boolean",
            description: "Also return reminders already posted (default false)",
          },
          limit: { type: "integer", minimum: 1, maximum: 200, description: "Max reminders, 1-200 (default 50)" },
          offset: { type: "integer", minimum: 0, description: "Zero-based offset; pass the previous page's nextOffset" },
        },
      },
    },
    handler: listRemindersTool,
  },
  {
    def: {
      name: "cancel_reminder",
      title: "Cancel a meeting reminder",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "reminder_id" },
      description:
        "Cancel a queued reminder before it is posted into a call. Ids come from list_reminders; " +
        "one already delivered cannot be cancelled.",
      inputSchema: {
        type: "object",
        properties: {
          reminder_id: { type: "string", description: "Reminder id from list_reminders" },
        },
        required: ["reminder_id"],
      },
    },
    handler: cancelReminderTool,
  },
  {
    def: {
      name: "set_meeting_archived",
      title: "Archive or unarchive a meeting",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Archive a meeting (takes it off everyone's meeting list, under Archived) or bring it " +
        "back with archived=false. Nothing is deleted and it is fully reversible. The meeting's " +
        "owner only: a manager who does not own it is refused, as in the web app.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          archived: { type: "boolean", description: "true archives, false restores" },
        },
        required: ["meeting_id", "archived"],
      },
    },
    handler: setMeetingArchivedTool,
  },
  {
    def: {
      name: "delete_meeting",
      title: "Delete a meeting",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Permanently delete a meeting with its notes, summary and transcript, for everyone. " +
        "Cannot be undone: prefer set_meeting_archived unless the user asked for deletion. The " +
        "meeting's owner only (not managers). Refused while the bot is still in the " +
        "call; stop it with stop_meeting_bot first.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
        },
        required: ["meeting_id"],
      },
    },
    handler: deleteMeetingTool,
  },
  {
    def: {
      name: "stop_meeting_bot",
      title: "Stop the notetaker in a meeting",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      confirm: { arg: "meeting_id" },
      description:
        "Pull the notetaker out of a live call and settle the meeting: done if it recorded " +
        "anything, failed if it never got in. Recording stops for everyone in the call. Anyone " +
        "who can see the meeting may stop it, as in the web app. A bot that already finished is " +
        "reported as alreadyFinished, not as an error.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
        },
        required: ["meeting_id"],
      },
    },
    handler: stopMeetingBotTool,
  },
  {
    def: {
      name: "revoke_meeting_link",
      title: "Revoke a meeting's public link",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Revoke the 'anyone with the link can view' link of a meeting, so its URL stops opening " +
        "the meeting. The meeting's owner only. A new link can be made in the web app, but it " +
        "will be a different URL (create_meeting_link).",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
        },
        required: ["meeting_id"],
      },
    },
    handler: revokeMeetingLinkTool,
  },
  {
    def: {
      name: "dispatch_meeting_bot",
      title: "Send the notetaker into a meeting",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Send the notetaker into a call by its join link (Google Meet, Zoom or Teams, or a Meet " +
        "code), creating a new meeting you own: the web app's New meeting. Returns meetingId and " +
        "status; follow it with get_meeting. Each call sends another bot, so never repeat it for " +
        "the same call: use retry_meeting_bot on the meetingId. visibility defaults to the " +
        "organization's default sharing level.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "The meeting's join link, or a Meet code like abc-defg-hij" },
          title: { type: "string", description: "Meeting title (default: named after the platform)" },
          visibility: {
            type: "string",
            enum: [...VISIBILITY_ORDER],
            description: "Who can see it: org, admins (managers only) or private (default: the organization's default)",
          },
        },
        required: ["url"],
      },
    },
    handler: dispatchMeetingBotTool,
  },
  {
    def: {
      name: "retry_meeting_bot",
      title: "Send the notetaker again",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Send a fresh notetaker into an existing meeting's call: when the bot failed to get in, " +
        "wedged in the waiting room, or was told to leave. Any bot still assigned is stopped " +
        "first; the transcript so far is kept and added to. Refused for a call that ended hours " +
        "ago. Anyone who can see the meeting may do it. Returns the new status; follow it with " +
        "get_meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          passcode: { type: "string", description: "Zoom passcode, if the last attempt failed for want of one" },
        },
        required: ["meeting_id"],
      },
    },
    handler: retryMeetingBotTool,
  },
  {
    def: {
      name: "create_meeting_link",
      title: "Get a meeting's public link",
      // Destructive only with rotate=true (the old URL stops working); the
      // confirm echo is asked for exactly then — see confirmValue in mcp-server.ts.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Get the 'anyone with the link can view' URL of a meeting you own, creating it if there is " +
        "none. An existing link is returned unchanged (expires_at updates its expiry); " +
        "rotate=true replaces it with a new URL and the old one stops working: only then must " +
        "confirm repeat the meeting_id. Owner only. revoke_meeting_link removes it.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          expires_at: {
            type: ["string", "null"],
            description: "Future ISO 8601 date the link stops working, or null for never (default: never)",
          },
          rotate: { type: "boolean", description: "Replace an existing link with a new URL (default false)" },
        },
        required: ["meeting_id"],
      },
    },
    handler: createMeetingLinkTool,
  },
  {
    def: {
      name: "email_meeting_notes",
      title: "Email a meeting's notes (turned off)",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      confirm: { arg: "meeting_id" },
      description:
        "Turned off: meeting notes are never sent by email, to anyone. Every call is refused and " +
        "nothing is sent. To let someone open a meeting, use update_meeting with shared_with " +
        "(owner only) or create_meeting_link.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          recipients: {
            type: "array",
            items: { type: "string" },
            description: `Email addresses of invited attendees or workspace members, 1-${MAX_RECIPIENTS}`,
          },
          include: {
            type: "array",
            items: { type: "string", enum: ["summary", "notes", "transcript", "recording"] },
            description: 'Sections to include (default ["notes"]); recording sends a link',
          },
          message: { type: "string", description: `Optional note above the notes, max ${MAX_MESSAGE_LEN} chars` },
        },
        required: ["meeting_id", "recipients"],
      },
    },
    handler: emailMeetingNotesTool,
  },
  {
    def: {
      name: "update_meeting",
      title: "Update a meeting",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Change what the meeting page edits: its title, visibility or shared_with (owner only), speaker " +
        "names, the invite list, whether the notetaker joins an upcoming one (auto_join), or dismiss the " +
        "share prompt. " +
        "shared_with is the COMPLETE list of addresses that may view it: start from get_meeting → " +
        "sharedWith; [] removes everyone. Newly added addresses get a short 'you now have access' " +
        "email. Fields you leave out are untouched. Returns what was saved.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          title: { type: "string", description: "New title" },
          visibility: {
            type: "string",
            enum: [...VISIBILITY_ORDER],
            description: "org (everyone in the organization), admins (managers only), or private (owner and shared_with only)",
          },
          shared_with: {
            type: "array",
            items: { type: "string" },
            description: `The complete list of email addresses it is shared with (max ${SHARED_WITH_MAX})`,
          },
          speaker_names: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "Rename transcript speakers: a speaker's label as the transcript shows it, to the person's name",
          },
          invited_attendees: {
            type: "array",
            description: "The complete invite list (get_meeting → attendees). Owner only to change who is on it.",
            items: {
              type: "object",
              properties: {
                email: { type: "string", description: "The invitee's email address" },
                name: { type: "string", description: "Their name, optional" },
                rsvp: { type: "string", enum: ["accepted", "declined", "tentative", "needsAction"], description: "Their reply, optional" },
              },
              required: ["email"],
            },
          },
          auto_join: {
            type: "string",
            enum: ["join", "skip", "default"],
            description: "For an upcoming calendar meeting: join or skip it whatever your rule says, or default to follow your rule. Owner only.",
          },
          dismiss_share_nudge: { type: "boolean", description: "true dismisses the meeting page's 'share this meeting' prompt" },
        },
        required: ["meeting_id"],
      },
    },
    handler: updateMeetingTool,
  },
  {
    def: {
      name: "set_action_item_done",
      title: "Tick an action item",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Mark one action item in a meeting's summary done, or re-open it with done=false: the " +
        "web app's checkbox. Name it by meeting_id + index (from get_action_items, or get_meeting " +
        "→ summary.actionItems), and pass the item's id as item_id too: it stays the same when " +
        "Enhance re-runs, so the tick cannot land on another item. The result echoes the item's " +
        "text so you can check it was the right one. Anyone who can see the meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "Meeting id from list_meetings or search_meetings" },
          index: { type: "integer", minimum: 0, description: "The item's index from get_action_items or get_meeting" },
          done: { type: "boolean", description: "true marks it done, false re-opens it" },
          item_id: { type: "string", description: "Optional itemId from get_action_items; when given it wins over index" },
        },
        required: ["meeting_id", "index", "done"],
      },
    },
    handler: setActionItemDoneTool,
  },
  {
    def: {
      name: "disconnect_calendar",
      title: "Disconnect my calendar",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      confirm: { arg: "provider" },
      description:
        "Disconnect YOUR calendar from Arctic: the notetaker stops joining its meetings on its " +
        "own and the stored tokens are deleted. Meetings already imported or recorded stay. " +
        "connect_calendar reconnects one. Name the connected provider " +
        "(get_settings → myCalendar.provider).",
      inputSchema: {
        type: "object",
        properties: {
          provider: {
            type: "string",
            enum: [...CALENDAR_PROVIDERS, "ics"],
            description: "The connected calendar's provider",
          },
        },
        required: ["provider"],
      },
    },
    handler: disconnectCalendarTool,
  },
  // The settings surface (lib/mcp-settings.ts) — one read of how this install
  // is configured, and the writes that configure it. Kept in its own module
  // because it shares nothing with the meeting tools above: different data,
  // different validators, and an admin gate none of these have.
  ...settingsToolset,
  // Membership (lib/mcp-members.ts) — who can sign in and what they can do.
  // Separate from the settings surface for the same reason that one is separate
  // from the meeting tools: it is a different kind of thing. Configuration is a
  // value this org chose; membership is an invariant-bearing set of rows, and
  // every write below can be refused by the last-admin rule in
  // packages/shared/src/access/. Note `find_person` above is a MEETING contact,
  // not a member of this organization — the two vocabularies stay apart on
  // purpose so a client cannot mistake one question for the other.
  ...membersToolset,
  // The meeting glossary (lib/mcp-glossary.ts): read it, and decide the terms
  // the meeting scans proposed.
  ...glossaryToolset,
  // Everything else a screen does (packages/shared/src/mcp/AGENTS.md, "Everything a screen does, a tool
  // does"; mcp-parity.json names the tool for each page, route and button): the meeting page's other
  // buttons, booking links, your calendar, and the rest of the workspace.
  ...meetingActionsToolset,
  ...bookingToolset,
  ...calendarToolset,
  ...workspaceToolset,
  // Import recordings: past meetings from files, Drive and links.
  ...importsToolset,
];
