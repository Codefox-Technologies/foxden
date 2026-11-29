import {
  buildMeetingDeleted,
  buildMeetingEnhanced,
  deliverEvent,
  type CodefoxEvent,
  type DeliveryResult,
  type Destination,
  type MeetingDeleted,
  type MeetingEnhanced,
} from "@codefox/shared/contracts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import { publicAppUrl } from "@/lib/deployment";
import { displayedTranscriptLines, displayedTranscriptText, type DisplayedTranscriptLine } from "@/lib/speakers";
import { canViewMeeting, visibilityOf, type Meeting } from "@/lib/types";
// Erased at build: the outbox is server-only and is loaded lazily below.
import type { CrmOutboxKind, OutboxLane } from "./crm-outbox";
import type { LibraryAsked } from "./library-pairing";

/**
 * Arctic's meeting push to one CRM (Fennec, or AcmeCRM for Acme meet), and to
 * Library while it is paired (below), on the shared contract. One destination per box (CRM_WEBHOOK_URL /
 * CRM_WEBHOOK_SECRET) receives every org's org-shared meetings; a private
 * meeting is never exported, and this module refuses one before the builder
 * (which throws on it) gets that far.
 *
 * This module decides what the CRM should hear; `lib/crm-outbox.ts` makes sure
 * it does. Each intent is written to the outbox first and sent straight away
 * by a drain nobody waits for (an edit's push a minute later, gathering the
 * edits made in it), and a receiver that was down or slow hears it on a later
 * attempt. The event is rebuilt from the meeting at send time, so the outbox
 * never holds content. The bridge needs the database: without one it sends
 * nothing.
 *
 * Best-effort throughout: failures log and never block enhancement.
 */

/** Speaker-labelled plain text. `null` when the meeting has no segments. */
function transcriptText(lines: DisplayedTranscriptLine[]): string | null {
  if (lines.length === 0) return null;
  const text = displayedTranscriptText(lines).trim();
  return text.length > 0 ? text : null;
}

/**
 * The tenant this meeting belongs to.
 *
 * Legacy rows predate `org_id`, and a single-tenant install never had one. The
 * policy's default org is what every other backfill in this tree uses, so the
 * bridge agrees with the database rather than inventing a third answer.
 */
function orgIdFor(meeting: Pick<Meeting, "orgId">): string {
  return meeting.orgId || defaultOrgId(policyFromEnv());
}

/** The one configured destination, or `null` while the bridge is off. */
export function crmDestination(env: Record<string, string | undefined> = process.env): Destination | null {
  const url = env.CRM_WEBHOOK_URL;
  const secret = env.CRM_WEBHOOK_SECRET;
  return url && secret ? { url, secret } : null;
}

/** Where Library takes calls, on its origin (`products/library/app/api/suite/arctic`). */
export const LIBRARY_ARCTIC_PATH = "/api/suite/arctic";

/**
 * Library, paired, or `null` while it is not: Library's origin (`LIBRARY_ORIGIN`,
 * or the apex) and the pair's secret, `LIBRARY_ARCTIC_SECRET`, the same on both
 * boxes. An apex alone sends nothing: the secret is the switch.
 */
export function libraryDestination(env: Record<string, string | undefined> = process.env): Destination | null {
  const origin = originFor("library", env);
  const secret = env.LIBRARY_ARCTIC_SECRET?.trim();
  return origin && secret ? { url: `${origin}${LIBRARY_ARCTIC_PATH}`, secret } : null;
}

/**
 * The `meeting.enhanced` Library is sent: the CRM's, without the transcript or
 * its timed lines (they never leave Arctic for Library), and with the meeting's
 * written notes, which Library files with the summary. An org meeting, or one
 * not shared with the org that Library asked for (lib/library-pairing.ts), as a
 * scoped export naming who may read it in Arctic (`viewerEmails`, which the
 * contract requires and Library does not keep); the builder throws on a scoped
 * one without them.
 */
export function buildLibraryEnhanced(meeting: Meeting, emittedAt: string, viewerEmails?: string[]): MeetingEnhanced {
  const base = publicAppUrl();
  return buildMeetingEnhanced({
    orgId: orgIdFor(meeting),
    meetingId: meeting.id,
    title: meeting.title,
    platform: meeting.platform ?? null,
    meetingUrl: meeting.meetingUrl ?? null,
    sourceUrl: base ? `${base}/?meeting=${encodeURIComponent(meeting.id)}` : null,
    startedAt: meeting.startedAt,
    durationSec: meeting.durationSec ?? 0,
    organizerEmail: meeting.organizerEmail ?? null,
    attendees: (meeting.invitedAttendees ?? []).map((a) => ({ email: a.email, name: a.displayName ?? null, external: !a.isOrgMember })),
    transcript: null,
    segments: null,
    notes: meeting.enhancedNotes ?? null,
    summary: meeting.summary
      ? { tldr: meeting.summary.tldr ?? "", decisions: meeting.summary.decisions ?? [], actionItems: meeting.summary.actionItems ?? [], topics: meeting.summary.topics ?? [] }
      : null,
    visibility: visibilityOf(meeting),
    ...(viewerEmails ? { allowScoped: true, viewerEmails } : {}),
    emittedAt,
  });
}

/** One POST of one event to Library, as {@link sendCrmEvent} is to the CRM. */
export function sendLibraryEvent(event: CodefoxEvent): Promise<DeliveryResult> {
  return deliverEvent({ event, resolveDestination: () => libraryDestination() });
}

/**
 * The `meeting.enhanced` the CRM is sent for this meeting, stamped `emittedAt`.
 * Throws when it cannot be built: in production with no public URL (a link to
 * localhost is worse than no push), or on a mapping bug.
 */
export function buildCrmEnhanced(meeting: Meeting, emittedAt: string, viewerEmails?: string[]): MeetingEnhanced {
  const base = publicAppUrl();
  const lines = displayedTranscriptLines(meeting);
  return buildMeetingEnhanced({
    orgId: orgIdFor(meeting),
    meetingId: meeting.id,
    title: meeting.title,
    platform: meeting.platform ?? null,
    meetingUrl: meeting.meetingUrl ?? null,
    sourceUrl: base ? `${base}/?meeting=${encodeURIComponent(meeting.id)}` : null,
    startedAt: meeting.startedAt,
    durationSec: meeting.durationSec ?? 0,
    organizerEmail: meeting.organizerEmail ?? null,
    attendees: (meeting.invitedAttendees ?? []).map((a) => ({
      email: a.email,
      name: a.displayName ?? null,
      external: !a.isOrgMember,
    })),
    // Full speaker-labelled transcript so the CRM has the meeting's content,
    // not only the summary (parity with a CloudTalk call's transcript), and
    // the same lines timed, so a receiver can link to one moment.
    transcript: transcriptText(lines),
    segments: lines,
    summary: meeting.summary
      ? {
          tldr: meeting.summary.tldr ?? "",
          decisions: meeting.summary.decisions ?? [],
          actionItems: meeting.summary.actionItems ?? [],
          topics: meeting.summary.topics ?? [],
        }
      : null,
    visibility: visibilityOf(meeting),
    ...(viewerEmails ? { allowScoped: true, viewerEmails } : {}),
    emittedAt,
  });
}

/** The withdrawal: the meeting's id and nothing else. */
export function buildCrmWithdrawn(meeting: Pick<Meeting, "id" | "orgId">, emittedAt: string): MeetingDeleted {
  return buildMeetingDeleted({ orgId: orgIdFor(meeting), meetingId: meeting.id, emittedAt });
}

/**
 * One POST of one event: 5 s, no retry (the outbox is the retry). Never
 * throws. Resolved at send time, so a bridge switched off since the event was
 * queued answers `skipped`.
 */
export function sendCrmEvent(event: CodefoxEvent): Promise<DeliveryResult> {
  return deliverEvent({
    event,
    // The lookup is handed the event's org and ignores it: one destination
    // serves every org on the box.
    resolveDestination: () => crmDestination(),
  });
}

/**
 * Whether the CRM is also told when a meeting stops being exportable: deleted,
 * or taken away from the org.
 *
 * On by default, because a CRM that serves meetings to the whole org (Fennec
 * puts one on every matched deal) must drop a meeting its owner deleted or made
 * private; without it the meeting stays where the push left it. Set
 * `CRM_WEBHOOK_FOLLOW_VISIBILITY` to 0, false, no or off for a receiver that
 * does not understand `meeting.deleted`. Pushes do not depend on it: sharing a
 * meeting with the org pushes it on every box.
 */
export function followsVisibility(env: Record<string, string | undefined> = process.env): boolean {
  return !/^(0|false|no|off)$/i.test(env.CRM_WEBHOOK_FOLLOW_VISIBILITY?.trim() ?? "");
}

/**
 * Whether the CRM also receives meetings not shared with the whole org, each
 * naming who may read it. Only for a receiver that enforces that list itself:
 * off by default, and off is today's behaviour.
 */
export function scopedExportEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRM_WEBHOOK_SCOPED?.trim() === "1";
}

/**
 * Who may read this meeting in Arctic, as addresses: every active member of its
 * org, and every invitee or share, put through `canViewMeeting`, the rule Arctic's
 * own reads use. Not a second opinion on access.
 *
 * An invitee who has never signed in to Arctic has no member row yet, and Arctic
 * shows them the meeting the moment they do, so the address counts from now. A
 * deactivated member's does not.
 */
export async function viewerEmailsFor(meeting: Meeting): Promise<string[]> {
  const { listMembers } = await import("@/lib/members");
  const norm = (e: string) => e.trim().toLowerCase();
  const emails = new Set<string>();
  const deactivated = new Set<string>();
  for (const m of await listMembers(orgIdFor(meeting))) {
    if (m.status !== "active") {
      deactivated.add(norm(m.email));
    } else if (canViewMeeting(meeting, m.id, m.email, m.role)) {
      emails.add(norm(m.email));
    }
  }
  const participants = [...(meeting.invitedAttendees ?? []).map((a) => a.email), ...(meeting.sharedWith ?? [])];
  for (const email of participants) {
    if (!deactivated.has(norm(email)) && canViewMeeting(meeting, undefined, email)) emails.add(norm(email));
  }
  return [...emails];
}

/**
 * Whether this box has a database to hold the outbox: lib/db.ts
 * `dbConfigured`, read here rather than imported because the store is
 * server-only and this module's tests must not load it.
 */
function hasOutbox(): boolean {
  return !!process.env.DATABASE_URL?.trim();
}

/**
 * Hand one intent to the CRM: queued (latest intent per meeting wins) and a
 * drain is started that this does not wait for. `settleMs` holds a queued
 * intent back that long, for the outbox's minute loop to send once it is due.
 */
async function dispatch(meeting: Meeting, kind: CrmOutboxKind, settleMs = 0, lane: OutboxLane = "crm"): Promise<void> {
  if (!hasOutbox()) {
    console.warn(`[crm-notify] skipped ${kind} for meeting ${meeting.id}: the CRM bridge needs DATABASE_URL`);
    return;
  }
  try {
    const { enqueueCrm, kickCrmDrain } = await import("./crm-outbox");
    await enqueueCrm(meeting.id, orgIdFor(meeting), kind, new Date(), settleMs, lane);
    if (settleMs === 0) kickCrmDrain();
  } catch (err) {
    // The bound values are ids and a kind, so the driver's message is safe to log.
    console.error(
      `[crm-notify] could not queue ${kind} for meeting ${meeting.id}: ${err instanceof Error ? err.message : "failed"}`,
    );
  }
}

export async function notifyCrm(meeting: Meeting): Promise<void> {
  await pushEnhanced(meeting);
  await pushLibrary(meeting);
}

// ── Library (its brain files a call shared with the org) ──────────────────
//
// Library hears the same two events as the CRM, on its own lane of the
// outbox, with its own rules: a meeting shared with the whole org and with
// notes written, and one not shared only while Library's admin asked for every
// call matched to a company and it has someone from outside on it
// (lib/library-pairing.ts; an org with no such ask hears what it always did);
// every re-push (an edit, a redaction, notes written again), since Library
// keeps only what Arctic still holds; and a meeting deleted, or no longer one
// Library asked for, is always withdrawn there, whatever
// CRM_WEBHOOK_FOLLOW_VISIBILITY says for the CRM.

/** What Library files: everything the CRM's edit check reads, plus the notes and the summary. */
function libraryFields(m: Meeting): string {
  return JSON.stringify([editedFields(m), m.enhancedNotes ?? null, m.summary ?? null]);
}

/** Someone on the invite who is not a member of the org: without one, no call can be matched to a company. */
export function hasOutsider(m: Pick<Meeting, "invitedAttendees">): boolean {
  return (m.invitedAttendees ?? []).some((a) => !a.isOrgMember);
}

/**
 * What Library should hear of this meeting, notes aside:
 *
 *  - `send`: one it asked for: shared with the org; or not, while Library's admin asked for every call matched to a
 *    company and someone from outside is on it.
 *  - `withdraw`: one not shared, with notes and an outsider, when Arctic cannot read what Library asked for: Library
 *    may hold it, and must not keep it, or keep an old copy of it, on a guess.
 *  - `none`: anything else, and every not-shared call while Library never asked (no `library_wants` row: Arctic never
 *    deletes one), so for a Library that never chose, a private meeting's id never leaves the box.
 *
 * Never anything while Library is unpaired, and the ask is read only for a meeting it could change.
 */
type LibraryStance = "send" | "withdraw" | "none";

async function libraryStance(m: Meeting, asked?: () => Promise<LibraryAsked>): Promise<LibraryStance> {
  if (!libraryDestination()) return "none";
  if (visibilityOf(m) === "org") return "send";
  if (!hasOutsider(m)) return "none";
  const a = asked ? await asked() : await (await import("./library-pairing")).libraryAsked(orgIdFor(m));
  if (a === "matched") return "send";
  return a === "unknown" && m.summary ? "withdraw" : "none";
}

async function pushLibrary(meeting: Meeting, settleMs = 0): Promise<void> {
  // A placeholder written without AI quotes the transcript, which never leaves Arctic for Library: nothing is filed
  // until a run with AI writes the recap.
  if (!meeting.summary || meeting.summary.local) return;
  const stance = await libraryStance(meeting);
  if (stance === "send") await dispatch(meeting, "enhanced", settleMs, "library");
  else if (stance === "withdraw") await withdrawFromLibrary(meeting);
}

async function withdrawFromLibrary(meeting: Meeting): Promise<void> {
  if (!libraryDestination()) return;
  await dispatch(meeting, "deleted", 0, "library");
}

/** A person updated a meeting: Library's half of {@link notifyCrmUpdated}. */
async function libraryUpdated(before: Meeting, after: Meeting): Promise<void> {
  // The ask is read once for the pair, and only if either side needs it.
  let asked: Promise<LibraryAsked> | undefined;
  const ask = () => (asked ??= import("./library-pairing").then(({ libraryAsked }) => libraryAsked(orgIdFor(after))));
  const was = await libraryStance(before, ask);
  const now = await libraryStance(after, ask);
  if (now === "send") {
    if (was !== "send") return pushLibrary(after);
    // Still asked for, but no longer shared the same way: Library files a call by that (never in its space for calls
    // with no company once it is not shared), so it hears at once.
    if (visibilityOf(before) !== visibilityOf(after)) await pushLibrary(after);
    else if (libraryFields(before) !== libraryFields(after)) await pushLibrary(after, EDIT_SETTLE_MS);
    return;
  }
  // No longer asked for (taken from the org, its last outsider gone), or the ask cannot be read: withdrawn.
  if (now === "withdraw" || was !== "none") await withdrawFromLibrary(after);
}

/** {@link notifyCrm}, the queued push held back `settleMs`. */
async function pushEnhanced(meeting: Meeting, settleMs = 0): Promise<void> {
  // Refused here, not just in the builder: an export path that can be called
  // for a private meeting will eventually be called for one, and the builder
  // throwing would surface as a logged error rather than a deliberate skip.
  if (visibilityOf(meeting) !== "org" && !scopedExportEnabled()) return;
  if (!crmDestination()) return;
  await dispatch(meeting, "enhanced", settleMs);
}

/**
 * Tell the CRM to drop its copy: the meeting was deleted, or is no longer
 * shared with the whole org. Only the id travels. Best-effort, like the push.
 */
async function notifyCrmWithdrawn(meeting: Meeting): Promise<void> {
  if (!crmDestination()) return;
  await dispatch(meeting, "deleted");
}

/**
 * A person moved a meeting's visibility. Shared with the org after its notes
 * were written: push it, on every box, since the enhancement-time push skipped
 * it. Taken away from the org: withdraw it (unless the box switched that off).
 * Any other move changes nothing the CRM holds.
 */
async function notifyCrmVisibilityChange(before: Meeting, after: Meeting): Promise<void> {
  const was = visibilityOf(before);
  const now = visibilityOf(after);
  if (was === now) return;
  if (now === "org") {
    if (after.summary) await notifyCrm(after);
    return;
  }
  if (was === "org" && followsVisibility()) await notifyCrmWithdrawn(after);
}

/**
 * A meeting was deleted. Withdrawn only when it was shared with the org, the
 * one case the CRM could hold it: a private meeting's id never leaves the box.
 */
export async function notifyCrmDeleted(meeting: Meeting): Promise<void> {
  // Library holds only a meeting it asked for; one that stopped being one was withdrawn then. Where Arctic cannot read
  // what Library asked for, a call Library may hold is withdrawn anyway; where Library never asked, nothing leaves.
  if ((await libraryStance(meeting)) !== "none") await withdrawFromLibrary(meeting);
  // A scoped receiver may hold a meeting at any rung.
  if (scopedExportEnabled()) {
    await notifyCrmWithdrawn(meeting);
    return;
  }
  if (!followsVisibility() || visibilityOf(meeting) !== "org") return;
  await notifyCrmWithdrawn(meeting);
}

/**
 * What a person can edit that the event carries: the title, the attendees, and
 * the speaker names, which re-label every transcript line. Entries sorted, so
 * the same names sent back in another order are no change.
 */
function editedFields(m: Meeting): string {
  return JSON.stringify([
    m.title,
    Object.entries(m.speakerNames ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    // As the PATCH route stores them (lower-cased address, trimmed name):
    // calendar sync keeps the provider's casing, so the autosave's echo of the
    // same people must not read as an edit and push the meeting again.
    (m.invitedAttendees ?? []).map((a) => [
      a.email.trim().toLowerCase(),
      a.displayName?.trim() || null,
      !!a.isOrgMember,
    ]),
  ]);
}

/**
 * How long an edit's push is held back, gathering the edits made meanwhile.
 * The autosave sends a title being typed every 600 ms of quiet, and speakers
 * are renamed one at a time; a receiver that files each changed copy
 * (AcmeCRM files it to its wiki under a new id) should get the result, not
 * every step. The push is rebuilt from the meeting when it goes, so it carries
 * every edit made before it.
 */
const EDIT_SETTLE_MS = 60_000;

/**
 * A person edited a meeting (the meeting route's PATCH, the MCP
 * update_meeting tool). A meeting the CRM holds (shared with the org, notes
 * written) is pushed again when something the event carries changed: a
 * speaker renamed after the notes were written reaches the receiver too. The
 * autosave echoes unchanged fields on every keystroke, and that sends nothing.
 * Queued, the push goes {@link EDIT_SETTLE_MS} after the first edit it
 * carries, with every edit made by then.
 */
async function notifyCrmEdited(before: Meeting, after: Meeting): Promise<void> {
  if (!after.summary || editedFields(before) === editedFields(after)) return;
  await pushEnhanced(after, EDIT_SETTLE_MS);
}

/** What decides who may read a meeting: its rung, its shares and its invitees. */
function scopeKey(m: Meeting): string {
  const norm = (xs: string[]) => [...new Set(xs.map((e) => e.trim().toLowerCase()))].sort();
  return JSON.stringify([
    visibilityOf(m),
    norm(m.sharedWith ?? []),
    norm((m.invitedAttendees ?? []).map((a) => a.email)),
  ]);
}

/**
 * A person updated a meeting (the meeting route's PATCH, the MCP
 * update_meeting tool): a visibility move when the visibility changed,
 * otherwise an edit. A share with the org pushes the meeting as it is now,
 * so an edit made in the same update travels with it.
 */
export async function notifyCrmUpdated(before: Meeting, after: Meeting): Promise<void> {
  await libraryUpdated(before, after);
  // Scoped: the rung, shares or invitees moved, so the receiver's list is stale.
  // Pushed now, not after the edit delay: it may be taking access away.
  if (scopedExportEnabled() && scopeKey(before) !== scopeKey(after)) {
    if (after.summary) await pushEnhanced(after);
    return;
  }
  if (visibilityOf(before) !== visibilityOf(after)) await notifyCrmVisibilityChange(before, after);
  else await notifyCrmEdited(before, after);
}

/**
 * Part of a meeting was removed for good (app/api/meetings/[id]/redact). A
 * meeting the CRM holds (shared with the org, notes written) is pushed again,
 * so a receiver that keeps the latest push (AcmeCRM) replaces its copy and
 * the removed text leaves it too. Fennec keys a delivery by meeting id and
 * keeps the first, so its copy is not replaced. One it never got stays where
 * it is.
 */
export async function notifyCrmRedacted(meeting: Meeting): Promise<void> {
  if (!meeting.summary) return;
  await notifyCrm(meeting);
}
