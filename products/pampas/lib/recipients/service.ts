import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { forms, recipients, respondentSessions } from "@/lib/db/schema";
import type { FormSettings } from "@/lib/db/schema/forms";
import { renderInviteEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { newId } from "@/lib/ids";
import { hashToken } from "@/lib/responses/tokens";
import { deriveRecipientToken } from "./tokens";
import { orgName } from "@/lib/config/org";

export const RECIPIENT_STATUS_ORDER = ["created", "sent", "opened", "started", "submitted"] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUS_ORDER)[number];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX = 254; // the longest an address can be; EMAIL is slow on a much longer string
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
    if (email.length > EMAIL_MAX || !EMAIL.test(email)) { invalid.push(line); continue; }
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
  const valid = rows.filter((row) => row.email.length <= EMAIL_MAX && EMAIL.test(row.email));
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

/** Replace a recipient's prefill (values coerced + capped). Meta carries ids only — never keys or values. */
export async function updateRecipientPrefill(
  formId: string,
  actor: Actor,
  recipientId: string,
  prefill: Record<string, string>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(recipients)
      .set({ prefill: capPrefill(prefill), updatedAt: new Date() })
      .where(and(eq(recipients.id, recipientId), eq(recipients.formId, formId)))
      .returning({ id: recipients.id });
    if (rows.length === 0) return;
    await writeAudit(tx, {
      actor,
      action: "recipient.prefill",
      targetType: "recipient",
      targetId: recipientId,
      meta: { formId, recipientId },
    });
  });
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

/** Why a candidate respondentLinkTemplate is unusable, or null when it is fine. */
export function linkTemplateError(
  template: string,
  allowedOrigins: string[],
): "template_invalid" | "origin_not_allowed" | null {
  if (!template.includes("{token}")) return "template_invalid";
  let url: URL;
  try {
    url = new URL(template);
  } catch {
    return "template_invalid";
  }
  if (url.protocol !== "https:") return "template_invalid";
  if (!allowedOrigins.includes(url.origin)) return "origin_not_allowed";
  return null;
}

/**
 * The link a recipient token rides in (§7): the form's respondentLinkTemplate
 * when it is valid (https, `{token}` present, origin allowed), else the
 * hosted `/r/{token}` fallback — which keeps working either way.
 */
export function recipientLinkFor(
  form: { settings: FormSettings | null; allowedOrigins: string[] },
  token: string,
): string {
  const template = form.settings?.respondentLinkTemplate;
  if (template && linkTemplateError(template, form.allowedOrigins) === null) {
    return template.replace("{token}", token);
  }
  return `${env().FORMS_ORIGIN}/r/${token}`;
}

/**
 * Send (or resend) the invite email. On acceptance the status advances to
 * 'sent' — forward-only, so a resend never demotes opened/started/submitted.
 * With no mail service set up it answers `mail_off` and the recipient stays
 * 'created' (not sent): its personal link still works, shared by hand.
 */
export async function sendInvite(
  formId: string,
  actor: Actor,
  recipientId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "email_limited" | "mail_off" | "recipient_not_found" }> {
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
  const sent = await sendRespondentEmail({ to: row.email, emailType: "invite", ...rendered }, now);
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
