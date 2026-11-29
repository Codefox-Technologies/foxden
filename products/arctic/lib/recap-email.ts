import "server-only";
import type { Role } from "@codefox/shared/access";
import { dbConfigured, getDb } from "./db";
import { appBase } from "./deployment";
import { emailConfigured, sendMeetingShareEmail, validateEmail, type ShareEmailPayload } from "./email";
import { orgBrand } from "./org-brand";
import { canViewMeeting, visibilityOf, type Meeting } from "./types";
import { slugForMeeting } from "./utils";

/**
 * The opt-in recap email. The meeting's owner decides everything about it.
 *
 * Built on the on-demand sender (`lib/email.ts`, the same renderer and Resend
 * call the "Email notes…" sheet uses) and fired from the enhancement queue when
 * a meeting's notes land. Four rules:
 *
 *  - **The owner decides; an invitee is passive** (product owner).
 *    `users.recap_email` is the owner's own copy of their meetings'
 *    recap; `users.recap_invitees` is the owner's choice to also send it to the
 *    workspace members they invited. Both default to false, and an upgrade opts
 *    nobody in. An invitee has no switch: nothing they set, by accident or
 *    otherwise, pulls another person's notes into their inbox. The old
 *    `missed_summary_email` column (default on) is no longer read.
 *  - **Never mail someone who cannot open the meeting.** A recipient must be
 *    an active member of the meeting's org who passes the same `canViewMeeting`
 *    predicate the app uses, with the role the users table gives them. A
 *    `private` meeting is narrower still: its recap goes to the owner only,
 *    never to an invitee, because an email is a copy that outlives any later
 *    change to who may see the meeting.
 *  - **Exactly once per meeting per person.** `meeting_recap_sends` is keyed on
 *    (meeting, user); a send happens only after winning a claim on that row,
 *    and a sent row is never claimed again — so a re-enhance, an enhancement
 *    retry or two processes racing cannot double-send. Resend's
 *    `Idempotency-Key` covers the one gap the row cannot: a send that went out
 *    before its process died, ahead of the row being marked.
 *  - **Needs a mail transport and a database.** Without either, the setting is
 *    reported unavailable (Settings shows why) and nothing is attempted.
 *
 * Best-effort throughout: a failure logs ids only, never addresses or content,
 * and never touches the meeting or its enhancement state.
 */

/** A claim older than this is presumed dead (its process went away mid-send). */
const CLAIM_LEASE_MS = 10 * 60_000;
/** After this many failed attempts a (meeting, person) row stops being retried. */
const MAX_ATTEMPTS = 5;

export type RecapUnavailableReason = "no_transport" | "no_database";

export interface RecapAvailability {
  available: boolean;
  reason?: RecapUnavailableReason;
}

/** Whether recaps can be sent on this install at all. */
export function recapAvailability(): RecapAvailability {
  if (!emailConfigured()) return { available: false, reason: "no_transport" };
  if (!dbConfigured()) return { available: false, reason: "no_database" };
  return { available: true };
}

/** The recap's idempotency key, also sent to the provider. */
export function recapIdempotencyKey(meetingId: string, userId: string): string {
  return `arctic-recap/${meetingId}/${userId}`;
}

/** The owner's choice to send their meetings' recap to the workspace members they invite. */
export async function getInviteesRecapPreference(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db || !userId) return false;
  const rows = await db<Array<{ recap_invitees: boolean }>>`
    select recap_invitees from users where id = ${userId}`;
  return rows[0]?.recap_invitees === true;
}

/** Returns false when there is no such user (nothing was written). */
export async function setInviteesRecapPreference(userId: string, on: boolean): Promise<boolean> {
  const db = getDb();
  if (!db || !userId) return false;
  const rows = await db`update users set recap_invitees = ${on} where id = ${userId} returning id`;
  return rows.length > 0;
}

export async function getRecapPreference(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db || !userId) return false;
  const rows = await db<Array<{ recap_email: boolean }>>`
    select recap_email from users where id = ${userId}`;
  return rows[0]?.recap_email === true;
}

/** Returns false when there is no such user (nothing was written). */
export async function setRecapPreference(userId: string, on: boolean): Promise<boolean> {
  const db = getDb();
  if (!db || !userId) return false;
  const rows = await db`update users set recap_email = ${on} where id = ${userId} returning id`;
  return rows.length > 0;
}

export interface RecapCandidate {
  id: string;
  email: string;
  orgId: string;
  role: Role;
  /** Owner only: wants their own copy of their meetings' recap. */
  recapEmail: boolean;
  /** Owner only: sends their meetings' recap to the workspace members they invite. */
  recapInvitees: boolean;
  deactivated: boolean;
}

/**
 * Who of `candidates` gets this meeting's recap. Pure, so the privacy rules
 * are tested without a database. Only the owner's two switches count: the
 * owner gets it when they turned recaps on, an invitee only when the owner
 * sends to invitees. A recipient must also be active, in the meeting's org,
 * not have declined, and be able to open the meeting; a private meeting, and an
 * imported one, goes to its owner only.
 */
export type RecapReason = "opted_in" | "owner";
export type RecapRecipient = RecapCandidate & { reason: RecapReason };

export function recapRecipients(meeting: Meeting, candidates: RecapCandidate[]): RecapRecipient[] {
  if (!meeting.orgId || !meeting.createdBy) return [];
  const ownerRow = candidates.find(
    (c) => c.id === meeting.createdBy && c.orgId === meeting.orgId && !c.deactivated,
  );
  if (!ownerRow) return [];
  const invitees = new Set(
    (meeting.invitedAttendees ?? [])
      .filter((a) => a.responseStatus !== "declined")
      .map((a) => a.email.trim().toLowerCase()),
  );
  // An imported recording is an old meeting, often one of a folder's worth: its recap is its owner's alone,
  // never one email per meeting to every colleague who was in it.
  const toInvitees = meeting.source !== "import" && ownerRow.recapInvitees && visibilityOf(meeting) !== "private";
  const seen = new Set<string>();
  const out: RecapRecipient[] = [];
  for (const c of candidates) {
    if (c.deactivated) continue;
    if (c.orgId !== meeting.orgId) continue;
    if (seen.has(c.id)) continue;
    const email = c.email.trim().toLowerCase();
    if (!validateEmail(email)) continue;
    const isOwner = c.id === ownerRow.id;
    if (isOwner ? !ownerRow.recapEmail : !(toInvitees && invitees.has(email))) continue;
    if (!canViewMeeting(meeting, c.id, email, c.role)) continue;
    seen.add(c.id);
    out.push({ ...c, email, reason: isOwner ? "opted_in" : "owner" });
  }
  return out;
}

async function loadCandidates(meeting: Meeting): Promise<RecapCandidate[]> {
  const db = getDb();
  if (!db || !meeting.orgId) return [];
  const emails = Array.from(
    new Set((meeting.invitedAttendees ?? []).map((a) => a.email.trim().toLowerCase()).filter(Boolean)),
  );
  const owner = meeting.createdBy ?? "";
  if (!owner) return [];
  // `in ${db([""])}` keeps the clause valid when nobody is invited.
  const rows = await db<
    Array<{
      id: string;
      email: string;
      org_id: string;
      role: string;
      recap_email: boolean;
      recap_invitees: boolean;
      deactivated_at: string | null;
    }>
  >`
    select id, email, org_id, role, recap_email, recap_invitees, deactivated_at from users
    where org_id = ${meeting.orgId}
      and deactivated_at is null
      and (id = ${owner} or lower(email) in ${db(emails.length ? emails : [""])})`;
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    orgId: r.org_id,
    role: r.role === "admin" ? "admin" : "member",
    recapEmail: r.recap_email,
    recapInvitees: r.recap_invitees,
    deactivated: r.deactivated_at !== null,
  }));
}

/** Win the right to send this (meeting, person) recap. False: sent, in flight, or given up. */
async function claim(meetingId: string, userId: string, orgId: string, now: Date): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const leaseCutoff = new Date(now.getTime() - CLAIM_LEASE_MS).toISOString();
  const nowIso = now.toISOString();
  const rows = await db`
    insert into meeting_recap_sends (meeting_id, user_id, org_id, claimed_at, attempts)
    values (${meetingId}, ${userId}, ${orgId}, ${nowIso}, 1)
    on conflict (meeting_id, user_id) do update
      set claimed_at = ${nowIso},
          attempts = meeting_recap_sends.attempts + 1,
          updated_at = ${nowIso}
      where meeting_recap_sends.sent_at is null
        and (meeting_recap_sends.claimed_at is null or meeting_recap_sends.claimed_at < ${leaseCutoff})
        and meeting_recap_sends.attempts < ${MAX_ATTEMPTS}
    returning meeting_id`;
  return rows.length > 0;
}

async function markSent(meetingId: string, userId: string, providerId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    update meeting_recap_sends
    set sent_at = arctic_now(), provider_id = ${providerId || null}, claimed_at = null,
        last_error = null, updated_at = arctic_now()
    where meeting_id = ${meetingId} and user_id = ${userId}`;
}

async function markFailed(meetingId: string, userId: string, error: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    update meeting_recap_sends
    set claimed_at = null, last_error = ${error.slice(0, 500)}, updated_at = arctic_now()
    where meeting_id = ${meetingId} and user_id = ${userId} and sent_at is null`;
}

export interface RecapRunResult {
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Send this meeting's recap to everyone entitled to one who has not had it.
 * Called when a meeting's notes finish; safe to call any number of times.
 */
export async function sendMeetingRecaps(meeting: Meeting, now: Date = new Date()): Promise<RecapRunResult> {
  const result: RecapRunResult = { sent: 0, skipped: 0, failed: 0 };
  if (!recapAvailability().available) return result;
  // Nothing to recap without the summary the notes produce.
  if (!meeting.summary || !meeting.orgId) return result;

  const recipients = recapRecipients(meeting, await loadCandidates(meeting));
  if (recipients.length === 0) return result;

  const base = appBase();
  const path = `/m/${slugForMeeting(meeting)}`;
  const brand = await orgBrand(meeting.orgId);

  for (const r of recipients) {
    if (!(await claim(meeting.id, r.id, meeting.orgId, now))) {
      result.skipped += 1;
      continue;
    }
    const payload: ShareEmailPayload = {
      meeting,
      recipients: [r.email],
      fromName: brand.name,
      fromEmail: "",
      include: { summary: true, notes: false, transcript: false, recording: false },
      shareUrl: base ? `${base}${path}` : path,
      settingsUrl: base ? `${base}/settings/email` : "/settings/email",
      brand,
      kind: "recap",
      reason: r.reason,
    };
    try {
      const sent = await sendMeetingShareEmail(payload, {
        idempotencyKey: recapIdempotencyKey(meeting.id, r.id),
      });
      if ("error" in sent) {
        result.failed += 1;
        console.error(`[recap] provider error for meeting=${meeting.id} user=${r.id}: ${sent.error}`);
        await markFailed(meeting.id, r.id, sent.error);
        continue;
      }
      await markSent(meeting.id, r.id, sent.id);
      result.sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "send failed";
      result.failed += 1;
      console.error(`[recap] send threw for meeting=${meeting.id} user=${r.id}: ${msg}`);
      await markFailed(meeting.id, r.id, msg).catch(() => {});
    }
  }
  return result;
}
