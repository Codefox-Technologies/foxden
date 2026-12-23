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
import { meetingFile } from "@codefox/shared/suite/app-messages.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { defaultOrgId, policyFromEnv } from "@codefox/shared/tenancy";
import { publicAppUrl } from "@/lib/deployment";
import { displayedTranscriptLines, displayedTranscriptText, type DisplayedTranscriptLine } from "@/lib/speakers";
import { canViewMeeting, visibilityOf, type Meeting } from "@/lib/types";
// Erased at build: the outbox is server-only and is loaded lazily below.
import type { CrmOutboxKind, OutboxLane } from "./crm-outbox";
import type { LibraryAsked } from "./library-pairing";

/**
 * Pushes meetings to one CRM (CRM_WEBHOOK_URL) and to Library while paired. A private meeting is never
 * exported, and is refused here before the builder. Each intent goes to the outbox first (`lib/crm-outbox.ts`)
 * and the event is built from the meeting when it is sent, so the outbox never holds content. Failures are
 * logged and never block the notes. Needs the database.
 */

/** `null` when the meeting has no segments. */
function transcriptText(lines: DisplayedTranscriptLine[]): string | null {
  if (lines.length === 0) return null;
  const text = displayedTranscriptText(lines).trim();
  return text.length > 0 ? text : null;
}

/** Old rows have no `org_id`: they belong to the policy's default org, as every backfill assumes. */
function orgIdFor(meeting: Pick<Meeting, "orgId">): string {
  return meeting.orgId || defaultOrgId(policyFromEnv());
}

/** null for any other receiver, or none. */
export function crmPostsToFennec(): string | null {
  const fennec = originFor("fennec", process.env);
  const crm = crmDestination();
  if (!fennec || !crm) return null;
  try {
    return new URL(crm.url).origin === new URL(fennec).origin ? fennec : null;
  } catch {
    return null;
  }
}

/** `null` while the bridge is off. */
export function crmDestination(env: Record<string, string | undefined> = process.env): Destination | null {
  const url = env.CRM_WEBHOOK_URL;
  const secret = env.CRM_WEBHOOK_SECRET;
  return url && secret ? { url, secret } : null;
}

/** `null` while not paired. An apex alone sends nothing: the secret is the switch. */
export function libraryDestination(env: Record<string, string | undefined> = process.env): Peer | null {
  const origin = originFor("library", env);
  const secret = env.LIBRARY_ARCTIC_SECRET?.trim();
  return origin && secret ? { origin, secret } : null;
}

/**
 * Without the transcript or its timed lines, which never leave Arctic for Library, and with the written notes.
 * A meeting not shared with the org names its readers (`viewerEmails`), and the builder throws without them.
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

const LIBRARY_TIMEOUT_MS = 5_000;

export async function sendLibraryEvent(event: CodefoxEvent): Promise<DeliveryResult> {
  const peer = libraryDestination();
  if (!peer) return { status: "skipped" };
  const said = await suiteCall(meetingFile, event, { from: "recall", to: "library", peer, timeoutMs: LIBRARY_TIMEOUT_MS });
  if (said.ok) return { status: "delivered", answer: said.data };
  return { status: "failed", reason: said.why === "refused" ? `http_${said.status}` : said.why };
}

/**
 * Throws when it cannot be built: in production with no public URL, because a link to localhost is worse than
 * no push.
 */
export function buildCrmEnhanced(meeting: Meeting, emittedAt: string, viewerEmails?: string[], bookingId?: string | null): MeetingEnhanced {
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
    // The full transcript, and the same lines timed, so a receiver can link to one moment.
    transcript: transcriptText(lines),
    segments: lines,
    ...(bookingId ? { bookingId } : {}),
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

/** The meeting's id and nothing else. */
export function buildCrmWithdrawn(meeting: Pick<Meeting, "id" | "orgId">, emittedAt: string): MeetingDeleted {
  return buildMeetingDeleted({ orgId: orgIdFor(meeting), meetingId: meeting.id, emittedAt });
}

/**
 * One POST, 5 s, no retry: the outbox is the retry. Never throws. `skipped` when the bridge was switched off
 * since.
 */
export function sendCrmEvent(event: CodefoxEvent): Promise<DeliveryResult> {
  return deliverEvent({
    event,
    // One destination serves every org on the box.
    resolveDestination: () => crmDestination(),
  });
}

/**
 * Whether the CRM is told when a meeting is deleted or taken away from the org. On by default, or the CRM
 * would keep showing it. `CRM_WEBHOOK_FOLLOW_VISIBILITY` turns it off for a receiver that does not know
 * `meeting.deleted`.
 */
export function followsVisibility(env: Record<string, string | undefined> = process.env): boolean {
  return !/^(0|false|no|off)$/i.test(env.CRM_WEBHOOK_FOLLOW_VISIBILITY?.trim() ?? "");
}

/**
 * Meetings not shared with the org, each naming who may read it. Off by default: only for a receiver that
 * enforces that list itself.
 */
export function scopedExportEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRM_WEBHOOK_SCOPED?.trim() === "1";
}

/**
 * Every active member, invitee and share, put through `canViewMeeting`, the rule Arctic's own reads use. An
 * invitee who has never signed in counts; a deactivated member does not.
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

/** `dbConfigured`, read here because the store is server-only and this module's tests must not load it. */
function hasOutbox(): boolean {
  return !!process.env.DATABASE_URL?.trim();
}

/** The latest intent per meeting wins. `settleMs` holds it back that long. */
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

// Library has its own lane and rules: a meeting shared with the org and with notes, or one not shared only
// while its admin asked for every call matched to a company. Every edit is pushed again, and a meeting deleted
// or no longer asked for is always withdrawn, whatever CRM_WEBHOOK_FOLLOW_VISIBILITY says.

/** What the CRM's edit check reads, plus the notes and the summary. */
function libraryFields(m: Meeting): string {
  return JSON.stringify([editedFields(m), m.enhancedNotes ?? null, m.summary ?? null]);
}

/** Without someone from outside, no call can be matched to a company. */
export function hasOutsider(m: Pick<Meeting, "invitedAttendees">): boolean {
  return (m.invitedAttendees ?? []).some((a) => !a.isOrgMember);
}

/**
 * `withdraw`: not shared, with notes and an outsider, while Arctic cannot read what Library asked for: Library
 * must not keep a copy on a guess. `none`: a private meeting, and every unshared call while Library never
 * asked, so a private meeting's id never leaves the box for it.
 */
type LibraryStance = "send" | "withdraw" | "none";

async function libraryStance(m: Meeting, asked?: () => Promise<LibraryAsked>): Promise<LibraryStance> {
  if (!libraryDestination()) return "none";
  // Never a private meeting, nor one its organizer marked private, not even to be matched to a company. One
  // Library already holds is still withdrawn when it becomes one.
  if (visibilityOf(m) === "private" || m.organizerPrivate === true) return "none";
  if (visibilityOf(m) === "org") return "send";
  if (!hasOutsider(m)) return "none";
  const a = asked ? await asked() : await (await import("./library-pairing")).libraryAsked(orgIdFor(m));
  if (a === "matched") return "send";
  return a === "unknown" && m.summary ? "withdraw" : "none";
}

async function pushLibrary(meeting: Meeting, settleMs = 0): Promise<void> {
  // A summary written without AI quotes the transcript, which never leaves Arctic for Library.
  if (!meeting.summary || meeting.summary.local) return;
  const stance = await libraryStance(meeting);
  if (stance === "send") await dispatch(meeting, "enhanced", settleMs, "library");
  else if (stance === "withdraw") await withdrawFromLibrary(meeting);
}

async function withdrawFromLibrary(meeting: Meeting): Promise<void> {
  if (!libraryDestination()) return;
  await dispatch(meeting, "deleted", 0, "library");
}

async function libraryUpdated(before: Meeting, after: Meeting): Promise<void> {
  let asked: Promise<LibraryAsked> | undefined;
  const ask = () => (asked ??= import("./library-pairing").then(({ libraryAsked }) => libraryAsked(orgIdFor(after))));
  const was = await libraryStance(before, ask);
  const now = await libraryStance(after, ask);
  if (now === "send") {
    if (was !== "send") return pushLibrary(after);
    // Still asked for, but shared differently: Library files a call by that, so it hears at once.
    if (visibilityOf(before) !== visibilityOf(after)) await pushLibrary(after);
    else if (libraryFields(before) !== libraryFields(after)) await pushLibrary(after, EDIT_SETTLE_MS);
    return;
  }
  // No longer asked for, or the ask cannot be read.
  if (now === "withdraw" || was !== "none") await withdrawFromLibrary(after);
}

async function pushEnhanced(meeting: Meeting, settleMs = 0): Promise<void> {
  // Refused here, not only in the builder, so it is a deliberate skip and not a logged error.
  if (visibilityOf(meeting) !== "org" && !scopedExportEnabled()) return;
  // Fennec enforces no per-person access, so a private meeting is never pushed to it, scoped export or not. A
  // withdrawal still goes.
  if (visibilityOf(meeting) === "private" && crmPostsToFennec()) return;
  if (!crmDestination()) return;
  await dispatch(meeting, "enhanced", settleMs);
}

/** Only the id travels. */
async function notifyCrmWithdrawn(meeting: Meeting): Promise<void> {
  if (!crmDestination()) return;
  await dispatch(meeting, "deleted");
}

/**
 * Shared with the org after its notes were written: pushed. Taken away from the org: withdrawn, unless the box
 * switched that off.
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

/** Withdrawn only when the CRM could hold it: a private meeting's id never leaves the box. */
export async function notifyCrmDeleted(meeting: Meeting): Promise<void> {
  // Where Arctic cannot read what Library asked for, it is withdrawn anyway; where Library never asked, nothing
  // leaves.
  if ((await libraryStance(meeting)) !== "none") await withdrawFromLibrary(meeting);
  // A scoped receiver may hold a meeting at any rung.
  if (scopedExportEnabled()) {
    await notifyCrmWithdrawn(meeting);
    return;
  }
  if (!followsVisibility() || visibilityOf(meeting) !== "org") return;
  await notifyCrmWithdrawn(meeting);
}

/** What a person can edit that the event carries. Sorted, so another order is no change. */
function editedFields(m: Meeting): string {
  return JSON.stringify([
    m.title,
    Object.entries(m.speakerNames ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    // As the PATCH route stores them: the calendar keeps the provider's casing, and the autosave's echo must not
    // read as an edit.
    (m.invitedAttendees ?? []).map((a) => [
      a.email.trim().toLowerCase(),
      a.displayName?.trim() || null,
      !!a.isOrgMember,
    ]),
  ]);
}

/**
 * Gathers the edits made meanwhile, because the autosave sends a title as it is typed and a receiver may file
 * every copy.
 */
const EDIT_SETTLE_MS = 60_000;

/** Pushed again only when something the event carries changed: the autosave echoes unchanged fields. */
async function notifyCrmEdited(before: Meeting, after: Meeting): Promise<void> {
  if (!after.summary || editedFields(before) === editedFields(after)) return;
  await pushEnhanced(after, EDIT_SETTLE_MS);
}

/** Its rung, its shares and its invitees. */
function scopeKey(m: Meeting): string {
  const norm = (xs: string[]) => [...new Set(xs.map((e) => e.trim().toLowerCase()))].sort();
  return JSON.stringify([
    visibilityOf(m),
    norm(m.sharedWith ?? []),
    norm((m.invitedAttendees ?? []).map((a) => a.email)),
  ]);
}

/**
 * A visibility move when the visibility changed, otherwise an edit. A share pushes the meeting as it is now,
 * so an edit in the same update travels with it.
 */
export async function notifyCrmUpdated(before: Meeting, after: Meeting): Promise<void> {
  await libraryUpdated(before, after);
  // The receiver's list of readers is stale. Pushed now, not after the edit delay: it may be taking access away.
  if (scopedExportEnabled() && scopeKey(before) !== scopeKey(after)) {
    if (after.summary) await pushEnhanced(after);
    return;
  }
  if (visibilityOf(before) !== visibilityOf(after)) await notifyCrmVisibilityChange(before, after);
  else await notifyCrmEdited(before, after);
}

/**
 * Pushed again so a receiver that keeps the latest copy loses the removed text too. Fennec keeps the first
 * delivery, so its copy is not replaced.
 */
export async function notifyCrmRedacted(meeting: Meeting): Promise<void> {
  if (!meeting.summary) return;
  await notifyCrm(meeting);
}
