import "server-only";
import { isEmailAddress } from "@codefox/shared/email/address.ts";
import type { Role } from "@codefox/shared/access";
import { runEvery } from "@codefox/shared/jobs/every";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry";
import { dbConfigured, getDb, getMeetingById } from "./db";
import { appBase } from "./deployment";
import { emailConfigured, sendMeetingShareEmail, type RecapPayload } from "./email";
import { orgBrand } from "./org-brand";
import { canViewMeeting, visibilityOf, type Meeting } from "./types";
import { slugForMeeting } from "./utils";
import { companyBrand } from "./workspace-profile";

/**
 * Rules: only the owner's two switches count, both off by default, and an invitee has none. Never mail someone
 * who cannot open the meeting (`canViewMeeting`); a private meeting's recap goes to its owner only, because an
 * email outlives any later change of access. Once per meeting and person: a send needs a claim on its
 * `meeting_recap_sends` row, and the provider's idempotency key covers a crash between sending and marking. A
 * failure logs ids only, never addresses or content.
 */

/** An older claim's process went away mid-send. */
const CLAIM_LEASE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
/** A quarter of an hour, an hour, four hours, sixteen. */
const RETRY: RetryPolicy = { baseMs: 15 * 60_000, factor: 4 };
/** So a deleted meeting's row is not asked about for ever. */
const RETRY_WITHIN_MS = 48 * 60 * 60_000;
const RETRY_EVERY_MS = 5 * 60_000;

type RecapUnavailableReason = "no_transport" | "no_database";

export interface RecapAvailability {
  available: boolean;
  reason?: RecapUnavailableReason;
}

export function recapAvailability(): RecapAvailability {
  if (!emailConfigured()) return { available: false, reason: "no_transport" };
  if (!dbConfigured()) return { available: false, reason: "no_database" };
  return { available: true };
}

/** Also sent to the provider. */
function recapIdempotencyKey(meetingId: string, userId: string): string {
  return `arctic-recap/${meetingId}/${userId}`;
}

/** To the workspace members they invite. */
export async function getInviteesRecapPreference(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db || !userId) return false;
  const rows = await db<Array<{ recap_invitees: boolean }>>`
    select recap_invitees from users where id = ${userId}`;
  return rows[0]?.recap_invitees === true;
}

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
  recapEmail: boolean;
  /** Also to the workspace members they invite. */
  recapInvitees: boolean;
  deactivated: boolean;
}

/**
 * The owner when they turned recaps on; an invitee only when the owner sends to invitees. A recipient must
 * also be active, in the org, not have declined, and able to open the meeting. A private or imported meeting
 * goes to its owner only.
 */
type RecapReason = "opted_in" | "owner";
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
  // An import is often one of a folder's worth: never one email per old meeting to everyone who was in it.
  const toInvitees = meeting.source !== "import" && ownerRow.recapInvitees && visibilityOf(meeting) !== "private";
  const seen = new Set<string>();
  const out: RecapRecipient[] = [];
  for (const c of candidates) {
    if (c.deactivated) continue;
    if (c.orgId !== meeting.orgId) continue;
    if (seen.has(c.id)) continue;
    const email = c.email.trim().toLowerCase();
    if (!isEmailAddress(email)) continue;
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

/** False: sent, in flight, or given up. */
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
 * Safe to call any number of times. `only` narrows it: a retry is for who was owed one then, not for whoever
 * turned recaps on since.
 */
export async function sendMeetingRecaps(
  meeting: Meeting,
  now: Date = new Date(),
  only?: ReadonlySet<string>,
): Promise<RecapRunResult> {
  const result: RecapRunResult = { sent: 0, skipped: 0, failed: 0 };
  if (!recapAvailability().available) return result;
  if (!meeting.summary || !meeting.orgId) return result;

  const recipients = recapRecipients(meeting, await loadCandidates(meeting)).filter((r) => !only || only.has(r.id));
  if (recipients.length === 0) return result;

  const base = appBase();
  const path = `/m/${slugForMeeting(meeting)}`;
  const brand = await orgBrand(meeting.orgId);
  const company = companyBrand(meeting.orgId);

  for (const r of recipients) {
    if (!(await claim(meeting.id, r.id, meeting.orgId, now))) {
      result.skipped += 1;
      continue;
    }
    const payload: RecapPayload = {
      meeting,
      recipients: [r.email],
      shareUrl: base ? `${base}${path}` : path,
      settingsUrl: base ? `${base}/settings/notifications` : "/settings/notifications",
      brand,
      company,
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

export async function retryRecaps(now: Date = new Date()): Promise<RecapRunResult> {
  const total: RecapRunResult = { sent: 0, skipped: 0, failed: 0 };
  const db = getDb();
  if (!db || !recapAvailability().available) return total;
  const rows = await db<Array<{ meeting_id: string; user_id: string; attempts: number; updated_at: string }>>`
    select meeting_id, user_id, attempts, updated_at from meeting_recap_sends
     where sent_at is null and attempts < ${MAX_ATTEMPTS}
       and created_at > ${new Date(now.getTime() - RETRY_WITHIN_MS).toISOString()}
       and (claimed_at is null or claimed_at < ${new Date(now.getTime() - CLAIM_LEASE_MS).toISOString()})`;
  const due = new Map<string, Set<string>>();
  for (const r of rows) {
    if (Date.parse(r.updated_at) + retryDelayMs(RETRY, r.attempts) > now.getTime()) continue;
    due.set(r.meeting_id, (due.get(r.meeting_id) ?? new Set()).add(r.user_id));
  }
  for (const [meetingId, people] of due) {
    const meeting = await getMeetingById(meetingId);
    if (!meeting) continue;
    const one = await sendMeetingRecaps(meeting, now, people);
    total.sent += one.sent;
    total.skipped += one.skipped;
    total.failed += one.failed;
  }
  return total;
}

let retrying = false;

/** Does nothing on a second call. */
export function startRecapRetryLoop(): void {
  if (retrying) return;
  retrying = true;
  runEvery(() => retryRecaps(), {
    everyMs: RETRY_EVERY_MS,
    unref: true,
    onError: (err) => console.error(`[recap] retry failed: ${err instanceof Error ? err.message : err}`),
  });
}
