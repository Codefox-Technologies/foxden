import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { auditEvents, forms, recipients, respondentSessions } from "@/lib/db/schema";
import type { FormSettings } from "@/lib/db/schema/forms";
import { renderInviteEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { newId } from "@/lib/ids";
import { hashToken } from "@/lib/responses/tokens";
import { deriveRecipientToken } from "./tokens";
import { orgName } from "@/lib/config/org";

export const RECIPIENT_STATUS_ORDER = ["created", "sent", "opened", "started", "submitted"] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUS_ORDER)[number];

const MAX_LINES = 1000;
const PREFILL_VALUE_MAX = 500;

/**
 * Forward-only status advance: created < sent < opened < started <
 * submitted. A resend never demotes an opened recipient, and 'expired'
 * (outside the ladder) is never touched. Returns true iff a row actually
 * flipped — recipient event emission keys off a REAL transition.
 */
export async function advanceRecipientStatus(
  dbx: DbOrTx,
  recipientId: string,
  to: RecipientStatus,
  now = new Date(),
): Promise<boolean> {
  const toIndex = RECIPIENT_STATUS_ORDER.indexOf(to);
  const rows = await dbx
    .update(recipients)
    .set({ status: to, updatedAt: now })
    .where(and(
      eq(recipients.id, recipientId),
      sql`${recipients.status} <> 'expired'`,
      sql`CASE ${recipients.status}
            WHEN 'created' THEN 0 WHEN 'sent' THEN 1 WHEN 'opened' THEN 2
            WHEN 'started' THEN 3 WHEN 'submitted' THEN 4 END < ${toIndex}`,
    ))
    .returning({ id: recipients.id });
  return rows.length > 0;
}

/**
 * One recipient per line: `email` or `email,name` (a quoted CSV name —
 * commas inside — is tolerated because only the FIRST comma splits).
 * Beyond 1000 lines everything lands in `invalid`.
 */
export function parseRecipientLines(input: string): { rows: Array<{ email: string; name?: string }>; invalid: string[] } {
  const rows: Array<{ email: string; name?: string }> = [];
  const invalid: string[] = [];
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  for (const [index, line] of lines.entries()) {
    if (index >= MAX_LINES) { invalid.push(line); continue; }
    const comma = line.indexOf(",");
    const email = (comma === -1 ? line : line.slice(0, comma)).trim();
    if (!isEmailAddress(email)) { invalid.push(line); continue; }
    let name = comma === -1 ? "" : line.slice(comma + 1).trim();
    if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
      name = name.slice(1, -1).replaceAll('""', '"').trim();
    }
    rows.push(name ? { email, name } : { email });
  }
  return { rows, invalid };
}

function capPrefill(prefill: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(prefill ?? {}).map(([key, value]) => [key, String(value).slice(0, PREFILL_VALUE_MAX)]),
  );
}

/**
 * Insert recipients with derived tokens at rest as sha256 only. Rows whose
 * email fails the format check are counted, not inserted. An address the
 * form already has, or one repeated in the batch (case ignored), is counted
 * into `duplicates` and skipped: pasting a list twice must not send everyone
 * a second invitation. One audit for the whole batch — ids and counts only,
 * never emails.
 */
export async function addRecipients(
  formId: string,
  actor: Actor,
  rows: Array<{ email: string; name?: string }>,
  opts: { authMode: "link" | "otp"; singleUse: boolean; expiresAt?: Date; prefill?: Record<string, string> },
): Promise<{ created: number; invalid: number; duplicates: number }> {
  const valid = rows.filter((row) => isEmailAddress(row.email));
  const invalid = rows.length - valid.length;
  if (valid.length === 0) return { created: 0, invalid, duplicates: 0 };

  const known = await db
    .select({ email: sql<string>`lower(${recipients.email})` })
    .from(recipients)
    .where(and(eq(recipients.formId, formId), isNull(recipients.deletedAt), inArray(sql`lower(${recipients.email})`, valid.map((row) => row.email.toLowerCase()))));
  const seen = new Set(known.map((row) => row.email));
  const fresh = valid.filter((row) => {
    const key = row.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const duplicates = valid.length - fresh.length;
  if (fresh.length === 0) return { created: 0, invalid, duplicates };

  const prefill = capPrefill(opts.prefill);
  const values = fresh.map((row) => {
    const id = newId("rcp");
    return {
      id,
      formId,
      email: row.email,
      name: row.name,
      tokenHash: hashToken(deriveRecipientToken(id)),
      authMode: opts.authMode,
      singleUse: opts.singleUse,
      expiresAt: opts.expiresAt,
      prefill,
    };
  });

  await db.transaction(async (tx) => {
    await tx.insert(recipients).values(values);
    await writeAudit(tx, {
      actor,
      action: "recipient.add",
      targetType: "form",
      targetId: formId,
      meta: { formId, count: values.length },
    });
  });
  return { created: values.length, invalid, duplicates };
}

/**
 * Delete (withdraw) a recipient: a soft delete. The row stays, stamped
 * `deleted_at`, so a response it already submitted keeps its sender (admin
 * list and detail, exports, destinations, the rights page) and the invitation
 * itself is dead: the link, an unfinished draft and its resume link answer
 * `recipient_withdrawn`, the recipient leaves the lists, and no invite or
 * reminder goes to it. Sessions are revoked in the same transaction (§4's
 * revocable-session hook). Deleting twice is a no-op.
 */
export async function deleteRecipient(
  formId: string,
  actor: Actor,
  recipientId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(respondentSessions)
      .set({ revokedAt: new Date() })
      .where(eq(respondentSessions.recipientId, recipientId));
    const rows = await tx
      .update(recipients)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(recipients.id, recipientId), eq(recipients.formId, formId), isNull(recipients.deletedAt)))
      .returning({ id: recipients.id });
    if (rows.length === 0) return;
    await writeAudit(tx, {
      actor,
      action: "recipient.delete",
      targetType: "recipient",
      targetId: recipientId,
      meta: { formId, recipientId },
    });
  });
}

export async function listRecipients(formId: string) {
  return db
    .select({
      id: recipients.id,
      email: recipients.email,
      name: recipients.name,
      authMode: recipients.authMode,
      singleUse: recipients.singleUse,
      status: recipients.status,
      reminderCount: recipients.reminderCount,
      lastRemindedAt: recipients.lastRemindedAt,
      remindersStopped: recipients.remindersStopped,
      expiresAt: recipients.expiresAt,
      prefill: recipients.prefill,
    })
    .from(recipients)
    .where(and(eq(recipients.formId, formId), isNull(recipients.deletedAt)))
    .orderBy(desc(recipients.createdAt));
}

/**
 * The form's stored link template (its own site, `{token}` in the address), and whether personal links use it: only
 * an https address with `{token}`, on one of the form's allowed origins. No screen or tool sets one any more; a form
 * that has one keeps it until someone clears it on Share. Null: the form has none.
 */
export function linkTemplateOf(form: { settings: FormSettings | null; allowedOrigins: string[] }): { template: string; used: boolean } | null {
  const template = form.settings?.respondentLinkTemplate;
  if (!template) return null;
  const url = template.includes("{token}") && URL.canParse(template) ? new URL(template) : null;
  return { template, used: url?.protocol === "https:" && form.allowedOrigins.includes(url.origin) };
}

/** The link a recipient token rides in: the form's own link template when it is used, else the hosted `/r/{token}`, which works either way. */
export function recipientLinkFor(form: { settings: FormSettings | null; allowedOrigins: string[] }, token: string): string {
  const own = linkTemplateOf(form);
  return own?.used ? own.template.replace("{token}", token) : `${env().FORMS_ORIGIN}/r/${token}`;
}

/**
 * This many failed sends in a row end a run: the mail service is then the likelier fault, and every further try
 * could wait out a timeout. The people behind them come first in the next run (`recentSendFailures`).
 */
export const SEND_FAILURES_STOP = 5;
/** How long a failed send counts against its recipient. */
export const SEND_FAILURES_KEPT_MS = 30 * 86_400_000;

const SEND_FAILED = "recipient.send_failed";

/**
 * An invite or a reminder that could not be sent, as an activity entry: ids and the mail service's code only. Its
 * words are left out, since they often quote the address and would outlive the recipient's erasure.
 */
export async function recordSendFailed(actor: Actor, formId: string, recipientId: string, email: "invite" | "reminder", err: unknown): Promise<void> {
  const { responseCode, code } = (err ?? {}) as { responseCode?: unknown; code?: unknown };
  const reason = typeof responseCode === "number" ? String(responseCode) : typeof code === "string" ? code.slice(0, 40) : null;
  await writeAudit(db, { actor, action: SEND_FAILED, targetType: "recipient", targetId: recipientId, meta: { formId, email, reason } });
}

/** How many sends to the `recipients` row of the surrounding query have failed since `since`. */
export function recentSendFailures(since: Date) {
  return sql<number>`(select count(*)::int from ${auditEvents} where ${auditEvents.action} = ${SEND_FAILED} and ${auditEvents.at} > ${since.toISOString()}::timestamptz and ${auditEvents.targetId} = ${recipients.id})`;
}

/**
 * Send (or resend) the invite email. On acceptance the status advances to
 * 'sent' — forward-only, so a resend never demotes opened/started/submitted.
 * With no mail service set up it answers `mail_off` and the recipient stays
 * 'created' (not sent): its personal link still works, shared by hand.
 * A message the mail service refuses, or one that never reached it, answers
 * `send_failed` (recorded), so a loop over many people goes on to the next.
 */
export async function sendInvite(
  formId: string,
  actor: Actor,
  recipientId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "email_limited" | "mail_off" | "recipient_not_found" | "send_failed" }> {
  const [row] = await db
    .select({
      email: recipients.email,
      formName: forms.name,
      settings: forms.settings,
      allowedOrigins: forms.allowedOrigins,
    })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .where(and(eq(recipients.id, recipientId), eq(recipients.formId, formId), isNull(recipients.deletedAt)))
    .limit(1);
  if (!row || !row.email) return { ok: false, code: "recipient_not_found" };

  const link = recipientLinkFor(row, deriveRecipientToken(recipientId));
  const rendered = renderInviteEmail({ formName: row.formName, orgName: orgName(), link });
  let sent: Awaited<ReturnType<typeof sendRespondentEmail>>;
  try {
    sent = await sendRespondentEmail({ to: row.email, emailType: "invite", ...rendered }, now);
  } catch (err) {
    await recordSendFailed(actor, formId, recipientId, "invite", err);
    return { ok: false, code: "send_failed" };
  }
  if (!sent.ok) return sent;

  await advanceRecipientStatus(db, recipientId, "sent", now);
  await writeAudit(db, {
    actor,
    action: "recipient.invite",
    targetType: "recipient",
    targetId: recipientId,
    meta: { formId, recipientId },
  });
  return { ok: true };
}

/**
 * Invite everyone of the form still 'created', oldest first with the people an email failed for before last. One
 * failure moves on to the next person; SEND_FAILURES_STOP in a row end the run, as the daily ceiling and a missing
 * mail service do. `notTried` counts who was left when it stopped.
 */
export async function sendUnsentInvites(
  formId: string,
  actor: Actor,
): Promise<{ attempted: number; sent: number; failed: number; missing: number; notTried: number; stopped: "email_limited" | "mail_off" | "send_failed" | null }> {
  const unsent = await db
    .select({ id: recipients.id })
    .from(recipients)
    .where(and(eq(recipients.formId, formId), eq(recipients.status, "created"), isNull(recipients.deletedAt)))
    .orderBy(asc(recentSendFailures(new Date(Date.now() - SEND_FAILURES_KEPT_MS))), asc(recipients.createdAt));
  const tally = { attempted: unsent.length, sent: 0, failed: 0, missing: 0 };
  let failedInARow = 0;
  // Sequential on purpose: sendInvite draws on the instance-wide outbound
  // email ceiling, and a burst of parallel sends would race past it.
  for (const [index, row] of unsent.entries()) {
    const result = await sendInvite(formId, actor, row.id);
    if (result.ok) {
      tally.sent += 1;
      failedInARow = 0;
    } else if (result.code === "send_failed") {
      tally.failed += 1;
      failedInARow += 1;
      if (failedInARow >= SEND_FAILURES_STOP) return { ...tally, notTried: unsent.length - index - 1, stopped: "send_failed" };
    } else if (result.code === "recipient_not_found") {
      tally.missing += 1;
    } else {
      // No mail service, or the ceiling of the UTC day: no later send can go out either.
      return { ...tally, notTried: unsent.length - index, stopped: result.code };
    }
  }
  return { ...tally, notTried: 0, stopped: null };
}
