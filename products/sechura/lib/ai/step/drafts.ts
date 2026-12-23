import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { isMachineChannel } from "@/lib/access/capabilities";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { cleanText } from "@/lib/ai/contract";
import { readableCard } from "@/lib/core/card/access";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { notAgentAddresses, peopleAddresses } from "@/lib/email/recipients";
import { sendMail } from "@/lib/email/transport";
import { isUuid } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { aiSecurityEvent } from "@/lib/ai/security-hook";

/**
 * Emails an ai_step drafted, held for a person to send. The model wrote the words; who it goes to is the
 * record's `to` field, read when a person sends it, as that person. Sending is a person's act in the app:
 * never a machine channel or an automation, so any routed model may draft.
 * held -> queued -> sending -> sent, uncertain or failed (at most once); held -> discarded.
 * Anyone who can read the record sees them. The portal never does.
 */

export interface HeldEmailView {
  id: Id;
  automation: string;
  createdAt: Date;
  subject: string;
  body: string;
  /** The field it goes to, and the addresses there now as the viewer reads them. */
  toField: string;
  to: string[];
  state: "held" | "queued" | "sending" | "sent" | "uncertain" | "failed" | "discarded";
  /** As the model answered; a person reviews it either way. */
  evaluated: boolean;
  edited: boolean;
  decidedBy: string | null;
  decidedAt: Date | null;
  recipients: number | null;
  error: string | null;
  /** The viewer may send or discard it (a person in the app who can change the record). */
  canDecide: boolean;
}

const ADDRESS = /^[^\s@<>,;"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;
const SUBJECT_MAX = 200;
const BODY_MAX = 20_000;
const LIST_MAX = 20;
const PEOPLE = new Set(["member", "guest"]);

interface Row {
  id: Id; record_id: Id; automation_name: string; created_at: unknown; subject: string; body: string; state: HeldEmailView["state"]; sent_to: string[] | null;
  evaluated: boolean; edited: boolean; decided_name: string | null; decided_by: Id | null; decided_at: unknown; recipients: number | null;
  error: string | null; to_key: string; to_name: string; to_type: string;
}

/**
 * The addresses in the record's `to` field, as `actor` reads it now (at most 20). `names` (a machine
 * credential): a person field's people by name, never their addresses; an email field is record data.
 */
async function addressesFor(tx: Tx, actor: Actor, recordId: Id, toKey: string, toType: string, opts: { names?: boolean } = {}): Promise<string[]> {
  const { rec } = await readableCard(tx, actor, recordId);
  const v = rec.row.values[toKey];
  const vals = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && !!x);
  // The same recipients an automation's send_email has: never an agent.
  if (toType === "email") return (await notAgentAddresses(tx, actor.principal.workspaceId, vals.filter((a) => ADDRESS.test(a)))).slice(0, 20);
  const p = (await peopleAddresses(tx, actor.principal.workspaceId, vals.filter(isUuid))).sort((x, y) => (x.email < y.email ? -1 : x.email > y.email ? 1 : 0));
  const ok = p.filter((x) => ADDRESS.test(x.email)).slice(0, 20);
  return opts.names ? ok.map((x) => x.name) : ok.map((x) => x.email);
}

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const x = new Set(a.map((s) => s.toLowerCase()));
  const y = new Set(b.map((s) => s.toLowerCase()));
  return x.size === y.size && [...x].every((s) => y.has(s));
};

const SELECT = sql`
  SELECT d.*, a.name AS automation_name, dp.name AS decided_name, f.key AS to_key, f.name AS to_name, f.type AS to_type
  FROM ai_email_draft d JOIN automation a ON a.id = d.automation_id JOIN field f ON f.id = d.to_field_id
  LEFT JOIN principal dp ON dp.id = d.decided_by`;

/** A person (member or guest) in the app: never a machine channel, an agent or an automation. */
function mayDecide(actor: Actor): boolean {
  return actor.channel === "ui" && !isMachineChannel(actor.channel) && PEOPLE.has(actor.principal.kind);
}

export async function listHeldEmails(tx: Tx, actor: Actor, recordId: Id, opts: { names?: boolean } = {}): Promise<HeldEmailView[]> {
  if (actor.principal.kind === "client" || actor.principal.kind === "public") throw notFound();
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  let canChange = false;
  try { const v = recordAccessView(defs, rec.row); assertCanWrite(scope, "update", v, v); canChange = !rec.row.archivedAt; } catch { canChange = false; }
  const r = await rows<Row>(tx, sql`${SELECT} WHERE d.record_id = ${rec.row.id} AND d.workspace_id = ${actor.principal.workspaceId}
    ORDER BY d.created_at DESC, d.id DESC LIMIT ${LIST_MAX}`);
  const out: HeldEmailView[] = [];
  for (const d of r) {
    out.push({
      id: d.id, automation: d.automation_name, createdAt: toDate(d.created_at)!, subject: d.subject, body: d.body,
      toField: d.to_name, to: await addressesFor(tx, actor, rec.row.id, d.to_key, d.to_type, opts), state: d.state,
      evaluated: d.evaluated, edited: d.edited, decidedBy: d.decided_name, decidedAt: toDate(d.decided_at), recipients: d.recipients, error: d.error,
      canDecide: canChange && mayDecide(actor) && d.state === "held",
    });
  }
  return out;
}

/** One draft, locked, for a person who may decide on it. */
async function decidable(tx: Tx, actor: Actor, draftId: unknown): Promise<Row> {
  if (!isUuid(draftId)) throw notFound("email draft");
  const d = await one<Row>(tx, sql`${SELECT} WHERE d.id = ${draftId} AND d.workspace_id = ${actor.principal.workspaceId} FOR UPDATE OF d`);
  if (!d) throw notFound("email draft");
  const { scope, defs, rec } = await readableCard(tx, actor, d.record_id).catch((e) => { throw isDomainError(e) && e.code === "not_found" ? notFound("email draft") : e; });
  if (!mayDecide(actor)) throw new DomainError("forbidden", "Only a person, in the app, sends or discards an AI-drafted email.");
  const v = recordAccessView(defs, rec.row);
  assertCanWrite(scope, "update", v, v);
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  if (d.state !== "held") throw new DomainError("validation", d.state === "discarded" ? "That draft was discarded." : "That draft was already sent.");
  return d;
}

/**
 * `to` is the addresses the person saw: if the field no longer holds exactly those, nothing is queued and
 * they look again. The worker sends only to addresses still in the field, so a later edit can drop a
 * recipient, never add one.
 */
export async function sendHeldEmail(tx: Tx, actor: Actor, input: { draftId: unknown; subject?: unknown; body?: unknown; to: unknown }): Promise<{ queued: true; recipients: number }> {
  const d = await decidable(tx, actor, input.draftId);
  const subject = input.subject === undefined ? d.subject : cleanText(String(input.subject), SUBJECT_MAX).text.replace(/\s+/g, " ").trim();
  const body = input.body === undefined ? d.body : cleanText(String(input.body), BODY_MAX).text.trim();
  if (!subject) throw new DomainError("validation", "Give it a subject.", { field: "subject" });
  if (!body) throw new DomainError("validation", "The email is empty.", { field: "body" });
  const to = await addressesFor(tx, actor, d.record_id, d.to_key, d.to_type);
  if (!to.length) throw new DomainError("validation", `The record has no email address in ${d.to_name}.`);
  if (!(Array.isArray(input.to) && input.to.every((x) => typeof x === "string") && sameSet(input.to as string[], to))) {
    throw new DomainError("validation", `The addresses in ${d.to_name} changed since you opened this draft: check who it goes to, then send it again.`, { field: "to" });
  }
  await tx.execute(sql`
    UPDATE ai_email_draft SET state = 'queued', subject = ${subject}, body = ${body}, edited = ${subject !== d.subject || body !== d.body},
      decided_by = ${actor.principal.id}, decided_at = now(), recipients = ${to.length},
      sent_to = ARRAY[${sql.join(to.map((a) => sql`${a}`), sql`, `)}]::text[], updated_at = now()
    WHERE id = ${d.id}`);
  await enqueueJob(tx, "ai.email_send", { draftId: d.id }, { idempotencyKey: `ai.email_send:${d.id}` });
  await aiSecurityEvent(tx, { kind: "ai_email.sent", actor, subjectRef: d.id, detail: { recipients: to.length, edited: subject !== d.subject || body !== d.body } });
  return { queued: true, recipients: to.length };
}

export async function discardHeldEmail(tx: Tx, actor: Actor, draftId: unknown): Promise<void> {
  const d = await decidable(tx, actor, draftId);
  await tx.execute(sql`UPDATE ai_email_draft SET state = 'discarded', decided_by = ${actor.principal.id}, decided_at = now(), updated_at = now() WHERE id = ${d.id}`);
  await aiSecurityEvent(tx, { kind: "ai_email.discarded", actor, subjectRef: d.id });
}

/** Test-only: a worker dying after SMTP answered, before the outcome commits. */
export const heldEmailFaults: { afterSend?: () => Promise<void> | void } = {};

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Resolves the addresses as the person who pressed Send, who must still read the record. A worker that
 * dies after `sending` leaves the draft `uncertain`, never sent twice.
 */
export async function runHeldEmailJob(payload: Record<string, unknown>): Promise<void> {
  const id = String(payload.draftId);
  const claimed = await withCommandTx(async (tx) => {
    const d = await one<Row>(tx, sql`${SELECT} WHERE d.id = ${id} FOR UPDATE OF d`);
    if (!d) return null;
    if (d.state === "sending") {
      await tx.execute(sql`UPDATE ai_email_draft SET state = 'uncertain', error = 'The worker stopped mid-send: it may have been sent.', updated_at = now() WHERE id = ${id}`);
      return null;
    }
    if (d.state !== "queued" || !d.decided_by) return null;
    let to: string[];
    try {
      const who = await loadActor(tx, d.decided_by, { channel: "ui" });
      // Never an address added since the person sent it.
      const seen = new Set((d.sent_to ?? []).map((a) => a.toLowerCase()));
      to = (await addressesFor(tx, who, d.record_id, d.to_key, d.to_type)).filter((a) => seen.has(a.toLowerCase()));
      if (!to.length) throw new DomainError("validation", `The addresses in ${d.to_name} changed after Send was pressed, so it wasn't sent.`);
    } catch (e) {
      if (!isDomainError(e)) throw e;
      await tx.execute(sql`UPDATE ai_email_draft SET state = 'failed', error = ${(e.code === "not_found" ? "Whoever sent it can't read the record any more." : e.message).slice(0, 500)}, updated_at = now() WHERE id = ${id}`);
      return null;
    }
    await tx.execute(sql`UPDATE ai_email_draft SET state = 'sending', recipients = ${to.length}, updated_at = now() WHERE id = ${id}`);
    return { to, subject: oneLine(d.subject), body: d.body };
  });
  if (!claimed) return;
  let sent = 0;
  let outcome: { state: "sent" | "failed" | "uncertain" | "queued"; error: string | null };
  try {
    for (const to of claimed.to) {
      const result = await sendMail({ to, subject: claimed.subject, text: claimed.body, html: `<div style="white-space:pre-wrap">${escapeHtml(claimed.body)}</div>`, emailType: "ai_draft" });
      if (!result.sent) break;
      sent++;
    }
    outcome = sent === claimed.to.length ? { state: "sent", error: null } : { state: "failed", error: MAIL_OFF_COPY };
  } catch (e) {
    const err = e as { responseCode?: number; code?: string; command?: string };
    if (sent > 0) outcome = { state: "uncertain", error: `Sent to ${sent} of ${claimed.to.length}; the rest may not have been.` };
    else if (typeof err.responseCode === "number" && err.responseCode >= 500) outcome = { state: "failed", error: `The mail server refused it (${err.responseCode}).` };
    else if ((typeof err.responseCode === "number" && err.responseCode >= 400) || err.code === "EDNS" || (err.command === "CONN" && (err.code === "ECONNECTION" || err.code === "ETIMEDOUT"))) outcome = { state: "queued", error: "The mail server couldn't take it yet." };
    else outcome = { state: "uncertain", error: "The mail server stopped answering mid-send; it may have been sent." };
  }
  await heldEmailFaults.afterSend?.();
  await withCommandTx((tx) => tx.execute(sql`
    UPDATE ai_email_draft SET state = ${outcome.state}, error = ${outcome.error}, updated_at = now() WHERE id = ${id} AND state = 'sending'`));
  if (outcome.state === "queued") throw new Error(`retryable: ${outcome.error}`); // nothing went out: the outbox retries
}
