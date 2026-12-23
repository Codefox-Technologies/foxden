import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { messageIdFor } from "../engine/keys";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { principalCanRead, readableCard } from "@/lib/core/card/access";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
export { messageIdFor } from "../engine/keys";
import { notAgentAddresses, peopleAddresses } from "@/lib/email/recipients";
import { sendMail } from "@/lib/email/transport";
import { emailTemplate } from "@/lib/inbound/endpoints";
import { isUuid, newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import type { ActionT, EffectAdapter, EffectContext, EffectGuarantee, EffectOutcome } from "../contract";
import { LOCAL_ADAPTERS, notifyInApp, recipients, recipientView, toldBySla } from "./local";
import { adapterFor, registerEffectAdapter } from "../engine/adapters";
import { contextFor, loadPlan, readRemoteContext, serviceActorOf } from "../engine/run";
import { getRun } from "../engine/runs";
import { locate } from "../engine/plan";
import { readRecordAs } from "../engine/subject";
import { assertAiTextMayLeave } from "@/lib/ai/step/leave";

/**
 * Email effects, AT MOST ONCE. The effect is committed `sending` before SMTP and its outcome after; a
 * worker that dies between leaves it `uncertain` on retry, never a second automatic send. A person resends
 * with one click, at most once too.
 * Not uncertain: a 5xx is failed for good; a 4xx or a connection that never opened is retried.
 * The Message-ID is derived from the effect id, so resends collapse in mail clients and a reply's
 * In-Reply-To finds this effect (lib/inbound/email).
 */

type SendEmail = Extract<ActionT, { kind: "send_email" }>;
type Notify = Extract<ActionT, { kind: "notify" }>;

const ADDRESS = /^[^\s@<>,;"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const htmlOf = (text: string) => `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`;

/** One message per recipient, each rendered from what THAT recipient may read. */
interface Mail { to: string; subject: string; text: string }
interface Rendered { mails: Mail[]; messageId: string }

/** The record whose fields a send addresses and quotes: the for_each item if it is a record, else the trigger record. */
const subjectId = (ctx: EffectContext): Id | null => (ctx.subject.item?.kind === "record" ? ctx.subject.item.id : ctx.subject.recordId);

/** Never an agent's: agents get no email, even one that has an address. */
const emailsOf = (ctx: EffectContext, ids: Id[]) => peopleAddresses(ctx.tx, ctx.workspaceId, ids);

/** Addresses typed into an email field, less any that belong to an agent of this workspace. */
const notAgents = (ctx: EffectContext, addresses: string[]) => notAgentAddresses(ctx.tx, ctx.workspaceId, addresses);

async function addresseesIn(ctx: EffectContext, recordId: Id, fieldKey: string): Promise<Array<{ address: string; principal: Id | null }>> {
  const r = await readRecordAs(ctx.tx, ctx.actor, recordId);
  const f = r.defs.fields.find((x) => x.key === fieldKey);
  if (!f || !["email", "person", "people"].includes(f.type)) {
    throw new DomainError("validation", `"${fieldKey}" isn't an email or person field of this record.`);
  }
  const v = r.object[fieldKey];
  const vals = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && !!x);
  if (f.type === "email") return (await notAgents(ctx, vals.filter((a) => ADDRESS.test(a)))).map((address) => ({ address, principal: null }));
  return (await emailsOf(ctx, vals.filter(isUuid))).filter((p) => ADDRESS.test(p.email)).map((p) => ({ address: p.email, principal: p.id }));
}

/**
 * A workspace person gets their own view of the records (values they can't read are blank); a record
 * contact, outside the workspace, gets the automation's view: what the publisher approved sending.
 */
async function render(ctx: EffectContext, principal: Id | null, v: string): Promise<string> {
  return String((await ctx.expr(v, principal ? await recipientView(ctx, principal) : undefined)) ?? "");
}

async function renderSendEmail(ctx: EffectContext, a: SendEmail, resendOf?: { effectCreatedAt: unknown }): Promise<Rendered> {
  // Checked in the snapshot this renders from: a send, a retry and a resend alike.
  await assertAiTextMayLeave(ctx.tx, ctx, a);
  const t = await emailTemplate(ctx.tx, ctx.workspaceId, a.template);
  if (!t) throw new DomainError("validation", "That email template doesn't exist or was archived.");
  const rid = subjectId(ctx);
  if (!rid) throw new DomainError("validation", "Sending an email needs a record to address it from.");
  // To the same people: if the address field changed since, whoever changed it would choose who gets the
  // message.
  if (resendOf) {
    const moved = await one(ctx.tx, sql`
      SELECT 1 FROM record_event e JOIN record_event_field f ON f.event_id = e.id JOIN field fd ON fd.id = f.field_id
      WHERE e.record_id = ${rid} AND fd.key = ${a.to} AND e.created_at >= ${toDate(resendOf.effectCreatedAt)!.toISOString()}::timestamptz LIMIT 1`);
    if (moved) throw new DomainError("validation", `"${a.to}" changed after the first send, so this can't be resent; run the automation again instead.`);
  }
  const to = (await addresseesIn(ctx, rid, a.to)).slice(0, 20);
  if (!to.length) throw new DomainError("validation", `The record has no email address in "${a.to}".`);
  const mails: Mail[] = [];
  let told = 0;
  for (const r of to) {
    // Only a workspace person the SLA told: an address outside always gets it, and so does a resend a person asked for.
    if (r.principal && !resendOf && (await toldBySla(ctx, r.principal))) { told++; continue; }
    const subject = oneLine(await render(ctx, r.principal, t.subject)).slice(0, 500);
    const text = (await render(ctx, r.principal, t.body)).slice(0, 100_000);
    if (subject && text.trim()) mails.push({ to: r.address, subject, text });
  }
  if (!mails.length && told < to.length) throw new DomainError("validation", "The email is empty.");
  return { mails, messageId: messageIdFor(ctx.effectId) };
}

/** Recipients who can read every record the message may quote, each with their own rendering. */
async function renderNotifyEmail(ctx: EffectContext, a: Notify, resend = false): Promise<Rendered> {
  const rid = subjectId(ctx);
  if (!rid) throw new DomainError("validation", "An email notice needs a record.");
  const checks: Array<{ defs: Awaited<ReturnType<typeof loadTypeDefs>>; row: NonNullable<Awaited<ReturnType<typeof loadRecords>>[number]>["row"] }> = [];
  for (const id of new Set([rid, ...(ctx.subject.recordId ? [ctx.subject.recordId] : [])])) {
    const tId = await typeOfRecord(ctx.tx, ctx.workspaceId, id);
    if (!tId) throw notFound();
    const defs = await loadTypeDefs(ctx.tx, tId);
    const [rec] = await loadRecords(ctx.tx, defs, [id]);
    if (!rec) throw notFound();
    await readableCard(ctx.tx, ctx.actor, id); // the automation must be able to read it too
    checks.push({ defs, row: rec.row });
  }
  if (!oneLine(String((await ctx.expr(a.message)) ?? ""))) throw new DomainError("validation", "The notice is empty.");
  const who: Id[] = [];
  for (const p of await recipients(ctx, rid, a.to)) {
    let ok = true;
    for (const c of checks) if (ok && !(await principalCanRead(ctx.tx, c.defs, c.row, p))) ok = false;
    if (ok && (resend || !(await toldBySla(ctx, p)))) who.push(p);
  }
  const mails: Mail[] = [];
  for (const p of await emailsOf(ctx, who)) {
    if (!ADDRESS.test(p.email)) continue;
    const message = oneLine(await render(ctx, p.id, a.message)).slice(0, 1000);
    if (message) mails.push({ to: p.email, subject: message.slice(0, 120), text: message });
  }
  return { mails, messageId: messageIdFor(ctx.effectId) };
}

/** Only a connection that never opened, or a 4xx, is "definitely not sent". */
async function deliver(r: Rendered, emailType: string): Promise<EffectOutcome> {
  let sent = 0;
  try {
    for (const m of r.mails) {
      // One message per recipient: one address never sees another's.
      const result = await sendMail({ to: m.to, subject: m.subject, text: m.text, html: htmlOf(m.text), emailType, messageId: `<${r.messageId}>` });
      if (!result.sent) return { state: "failed", error: MAIL_OFF_COPY, retryable: false };
      sent++;
    }
    return { state: "sent", remoteRef: r.messageId, output: { correlation: `email:${r.messageId}`, recipients: r.mails.length } };
  } catch (e) {
    // Someone already got it: retrying would send them a second copy.
    if (sent > 0) return { state: "uncertain", reason: `Sent to ${sent} of ${r.mails.length}; the rest may not have been.` };
    const err = e as { responseCode?: number; code?: string; command?: string };
    if (typeof err.responseCode === "number" && err.responseCode >= 500) return { state: "failed", error: `The mail server refused it (${err.responseCode}).`, retryable: false };
    if (typeof err.responseCode === "number" && err.responseCode >= 400) return { state: "failed", error: `The mail server deferred it (${err.responseCode}).`, retryable: true };
    // Only a failure while connecting is "never sent"; a socket lost later may have delivered.
    if (err.code === "EDNS" || (err.command === "CONN" && (err.code === "ECONNECTION" || err.code === "ETIMEDOUT"))) return { state: "failed", error: "The mail server couldn't be reached.", retryable: true };
    return { state: "uncertain", reason: "The mail server stopped answering mid-send; it may have been sent." };
  }
}

export const emailAdapter: EffectAdapter<"send_email"> = {
  kinds: ["send_email"],
  guarantee: "at_most_once_uncertain",
  async execute(ctx, a) {
    // A remote adapter holds no engine transaction: render in one short snapshot, then send.
    const r = await readRemoteContext(ctx, (c) => renderSendEmail(c, a));
    if (!r.mails.length) return { state: "succeeded", output: { recordId: subjectId(ctx), notified: 0 } };
    return deliver(r, "automation_email");
  },
};

export const notifyAdapter: EffectAdapter<"notify"> & { guaranteeFor(a: ActionT): EffectGuarantee } = {
  kinds: ["notify"],
  guarantee: "exactly_once",
  guaranteeFor: (a) => (a.kind === "notify" && a.channel === "email" ? "at_most_once_uncertain" : "exactly_once"),
  async execute(ctx, a) {
    if (a.channel === "in_app") return notifyInApp(ctx, a);
    const r = await readRemoteContext(ctx, (c) => renderNotifyEmail(c, a));
    if (!r.mails.length) return { state: "succeeded", output: { recordId: subjectId(ctx), notified: 0 } };
    return deliver(r, "automation_notice");
  },
};

/**
 * Never replaces an adapter someone else registered (test fakes), except the in-app notify, which this one
 * extends.
 */
export function registerEmailAdapters(): void {
  if (!adapterFor("send_email")) registerEffectAdapter(emailAdapter as EffectAdapter);
  const cur = adapterFor("notify");
  if (!cur || LOCAL_ADAPTERS.includes(cur)) registerEffectAdapter(notifyAdapter as EffectAdapter);
}

const EMAIL_KINDS = new Set(["send_email", "notify"]);

/**
 * Only for an `uncertain` effect. Anyone who can see the run (else `not_found`, the same bytes as an id
 * that never existed) AND can change its trigger record (or an admin, for a run without one).
 */
export async function requestResend(tx: Tx, actor: Actor, effectId: string): Promise<{ resendId: Id }> {
  const runId = typeof effectId === "string" ? effectId.split(":")[0] : "";
  if (!isUuid(runId)) throw notFound("email");
  const run = await getRun(tx, actor, runId).catch((e) => { throw isDomainError(e) && e.code === "not_found" ? notFound("email") : e; });
  const fx = await one<{ id: string; action_kind: string; state: string; guarantee: string; workspace_id: Id }>(tx, sql`
    SELECT id, action_kind, state, guarantee, workspace_id FROM effect WHERE id = ${effectId} AND run_id = ${runId} FOR UPDATE`);
  if (!fx || !EMAIL_KINDS.has(fx.action_kind) || fx.guarantee !== "at_most_once_uncertain") throw notFound("email");
  if (run.recordId) {
    const { defs, rec } = await readableCard(tx, actor, run.recordId);
    const scope = await loadAccessScope(tx, actor);
    const v = recordAccessView(defs, rec.row);
    assertCanWrite(scope, "update", v, v);
  } else if (!capabilitiesOf(actor).has("config.approve")) {
    throw new DomainError("forbidden", "Only a manager can resend this.");
  }
  if (fx.state !== "uncertain") throw new DomainError("validation", "Only an email that may not have been sent can be resent.");
  const id = newId();
  const ins = await rows(tx, sql`
    INSERT INTO email_resend (id, workspace_id, effect_id, requested_by, state)
    VALUES (${id}, ${fx.workspace_id}, ${effectId}, ${actor.principal.id}, 'pending')
    ON CONFLICT (effect_id) WHERE state IN ('pending','sending') DO NOTHING RETURNING id`);
  if (!ins.length) throw new DomainError("validation", "That email is already being resent.");
  await enqueueJob(tx, "email.resend", { resendId: id }, { idempotencyKey: `email.resend:${id}` });
  return { resendId: id };
}

/** Test-only. */
export const resendFaults: { afterSend?: () => Promise<void> | void } = {};

/** Renders as the automation NOW. */
export async function runResendJob(payload: Record<string, unknown>): Promise<void> {
  const resendId = String(payload.resendId);
  const claimed = await withCommandTx(async (tx): Promise<Rendered | null> => {
    const r = await one<{ effect_id: string; state: string }>(tx, sql`SELECT effect_id, state FROM email_resend WHERE id = ${resendId} FOR UPDATE`);
    if (!r) return null;
    if (r.state === "sending") {
      // An earlier attempt died between SMTP and its outcome: never a second automatic send.
      await tx.execute(sql`UPDATE email_resend SET state = 'uncertain', updated_at = now() WHERE id = ${resendId}`);
      return null;
    }
    if (r.state !== "pending") return null;
    const [runId, nodeId, iter] = r.effect_id.split(":") as [string, string, string];
    const fxRow = await one<{ created_at: unknown }>(tx, sql`SELECT created_at FROM effect WHERE id = ${r.effect_id}`);
    const run = await one<Parameters<typeof contextFor>[2]>(tx, sql`SELECT * FROM automation_run WHERE id = ${runId}`);
    const plan = await loadPlan(tx, run!.automation_id, run!.version);
    const node = locate(plan, nodeId)?.node;
    let rendered: Rendered;
    try {
      const actor = await serviceActorOf(tx, run!.automation_id);
      const ctx = await contextFor(tx, undefined, run!, actor, plan, node!, Number(iter));
      const a = node!.action;
      rendered = a.kind === "send_email" ? await renderSendEmail(ctx, a, { effectCreatedAt: fxRow!.created_at }) : await renderNotifyEmail(ctx, a as Notify, true);
      if (!rendered.mails.length) throw new DomainError("validation", "Nobody can receive it any more.");
    } catch (e) {
      if (!isDomainError(e)) throw e;
      await tx.execute(sql`UPDATE email_resend SET state = 'failed', error = ${e.message}, updated_at = now() WHERE id = ${resendId}`);
      return null;
    }
    await tx.execute(sql`UPDATE email_resend SET state = 'sending', updated_at = now() WHERE id = ${resendId}`);
    return rendered;
  });
  if (!claimed) return;
  const out = await deliver(claimed, "automation_email");
  await resendFaults.afterSend?.();
  if (out.state === "failed" && out.retryable) {
    await withCommandTx((tx) => tx.execute(sql`UPDATE email_resend SET state = 'pending', updated_at = now() WHERE id = ${resendId} AND state = 'sending'`));
    throw new Error(`retryable: ${out.error}`);
  }
  await withCommandTx(async (tx) => {
    const state = out.state === "sent" ? "sent" : out.state === "failed" ? "failed" : "uncertain";
    await tx.execute(sql`
      UPDATE email_resend SET state = ${state}, error = ${out.state === "failed" ? out.error : out.state === "uncertain" ? out.reason : null}, updated_at = now()
      WHERE id = ${resendId} AND state = 'sending'`);
    if (state === "sent") {
      const r = await one<{ effect_id: string }>(tx, sql`SELECT effect_id FROM email_resend WHERE id = ${resendId}`);
      await tx.execute(sql`UPDATE effect SET state = 'sent', attempts = attempts + 1, updated_at = now() WHERE id = ${r!.effect_id} AND state = 'uncertain'`);
    }
  });
}
