import { and, desc, eq, sql } from "drizzle-orm";
import {
  type CulpeoWhatsAppEvent,
  type GrowthWhatsAppTemplatesResponse,
} from "@codefox/shared/contracts/growth-culpeo.ts";
import { whatsAppSend, whatsAppTemplates } from "@codefox/shared/suite/growth-messages.ts";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, outreachMailboxes, outreachMessages, sequences, sequenceVersions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { replyActivity } from "../activity";
import { withdrawAgreement } from "../agreements";
import { practiceSeeding } from "../practice-cape";
import { askCulpeoDoor } from "../culpeo-ask";
import { culpeoLink, practiceQueued, practiceReported, practiceReportsDue, practiceTried } from "../practice-culpeo";
import { latestAgreement } from "../ask";
import type { WhatsappStep } from "../definition";
import { valuesFor } from "../enrol";
import { fillFields } from "../merge";
import { WHATSAPP_WORDS } from "../words";
import { moveOn } from "./advance";
import { stopFor } from "./stop";

/**
 * Meta's rules, unchanged: only through Culpeo's one number, only an approved template, only to someone
 * who agreed to hear from the company on WhatsApp. Without that agreement, or with a template that is
 * not approved, the step is skipped and the sequence moves on.
 * The number is Culpeo's to read from Fennec: Growth's request carries none. Before each try Culpeo asks
 * `whatsAppStepStillOn` and sends only on yes, so a queued template never goes after the person stopped.
 * A reply stops the enrolment; an opt-out withdraws their WhatsApp agreement and stops it.
 */

/**
 * A template accepted by Culpeo with no report after this long has gone as far as anyone will hear: move
 * on.
 */
const IN_CULPEO_MS = 24 * 3_600_000;
/**
 * Culpeo queues a template once per reference: the first try is the step row's id, a later one
 * `<id>:<n>` (`outcome.culpeoTries`). So a step put back really goes again, instead of Culpeo answering
 * the dead delivery as a replay.
 */
export function culpeoRef(stepRowId: string, tryNumber: number): string {
  return tryNumber <= 1 ? stepRowId : `${stepRowId}:${tryNumber}`;
}
export function readCulpeoRef(ref: string): { stepRowId: string; tryNumber: number } {
  const m = /^(.+):(\d+)$/.exec(ref);
  return m ? { stepRowId: m[1]!, tryNumber: Number(m[2]) } : { stepRowId: ref, tryNumber: 1 };
}
const triesOf = (outcome: Record<string, unknown> | null): number => Number(outcome?.culpeoTries ?? 0);

/** Meta's per-person marketing limit (error 131049): the step is tried again a day later. */
const MARKETING_LIMIT_MS = 24 * 3_600_000;
/** A paused template: the step looks again in an hour. */
const PAUSED_WAIT_MS = 3_600_000;

export async function culpeoTemplates(): Promise<GrowthWhatsAppTemplatesResponse | null> {
  const asked = await askCulpeoDoor(whatsAppTemplates, {});
  return asked.ok ? asked.data : null;
}

/** Either way, the sequence moves on at its next step's day. */
async function settle(db: Db, stepRowId: string, patch: { state: "skipped" | "sent" | "failed"; skipReason?: string | null; outcome?: Record<string, unknown> }, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(enrolmentSteps).where(eq(enrolmentSteps.id, stepRowId)).for("update");
    if (!row || (row.state !== "due" && row.state !== "claimed")) return;
    const [e] = await tx.select().from(enrolments).where(eq(enrolments.id, row.enrolmentId)).for("update");
    await tx
      .update(enrolmentSteps)
      .set({ state: patch.state, skipReason: patch.skipReason ?? null, doneAt: now, doneVia: "system", claimedUntil: null, outcome: { ...(row.outcome ?? {}), ...(patch.outcome ?? {}) } })
      .where(eq(enrolmentSteps.id, stepRowId));
    if (!e || (e.state !== "active" && e.state !== "paused") || e.stepId !== row.stepId) return;
    const [s] = await tx.select({ zone: sequences.timeZone, definition: sequenceVersions.definition }).from(sequences).innerJoin(sequenceVersions, eq(sequenceVersions.id, e.versionId)).where(eq(sequences.id, e.sequenceId));
    if (s) await moveOn(tx, e, s.definition, s.zone, now);
  });
}

export async function runWhatsAppPass(db: Db, now: Date = new Date()): Promise<{ sent: number; skipped: number; waiting: number }> {
  const link = culpeoLink();
  // The demo's seed is writing the practice Culpeo's story: this pass leaves it alone.
  if (link?.practice && practiceSeeding(link.practice)) return { sent: 0, skipped: 0, waiting: 0 };
  const out = await sendDue(db, link, now);
  if (link?.practice) await runPracticeCulpeo(db, link.practice, now);
  return out;
}

/**
 * As Culpeo does: it asks whether the step is still on before a queued template goes, and reports
 * through `culpeoEvent`, the handler Culpeo's signed door calls.
 */
export async function runPracticeCulpeo(db: Db, dir: string, now: Date): Promise<number> {
  for (const q of practiceQueued(dir, now)) practiceTried(dir, q.ref, await whatsAppStepStillOn(db, q.ref), new Date(q.delivery.queuedAt));
  const due = practiceReportsDue(dir, now);
  for (const r of due) {
    await culpeoEvent(db, r.event, r.at);
    practiceReported(dir, r.ref);
  }
  return due.length;
}

async function sendDue(db: Db, link: ReturnType<typeof culpeoLink>, now: Date): Promise<{ sent: number; skipped: number; waiting: number }> {
  const out = { sent: 0, skipped: 0, waiting: 0 };
  // A step the practice Culpeo holds, with the practice Culpeo off: no real Culpeo is waited on for it,
  // and it says so.
  const held = sql`coalesce((${enrolmentSteps.outcome} ->> 'practice') = 'true', false) = ${link?.practice != null}`;
  if (!link?.practice) {
    await db.update(enrolmentSteps).set({ skipReason: WHATSAPP_WORDS.practiceOff })
      .where(and(eq(enrolmentSteps.kind, "whatsapp"), eq(enrolmentSteps.state, "claimed"), sql`(${enrolmentSteps.outcome} ->> 'practice') = 'true'`, sql`${enrolmentSteps.skipReason} IS DISTINCT FROM ${WHATSAPP_WORDS.practiceOff}`));
  }
  // In Culpeo's hands a day with no report: as far as anyone will hear.
  const quiet = await db.select({ id: enrolmentSteps.id }).from(enrolmentSteps)
    .where(and(eq(enrolmentSteps.kind, "whatsapp"), eq(enrolmentSteps.state, "claimed"), held, sql`${enrolmentSteps.claimedUntil} <= ${now.toISOString()}::timestamptz`));
  for (const q of quiet) await settle(db, q.id, { state: "sent" }, now);
  const due = await db
    .select({ step: enrolmentSteps, enrolment: enrolments, definition: sequenceVersions.definition })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
    .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
    .where(and(eq(enrolmentSteps.kind, "whatsapp"), eq(enrolmentSteps.state, "due"), eq(enrolments.state, "active"), eq(sequences.state, "live"), sql`${enrolmentSteps.dueAt} <= ${now.toISOString()}::timestamptz`))
    .limit(100);
  if (!due.length) return out;
  if (!link) {
    for (const d of due) await db.update(enrolmentSteps).set({ skipReason: WHATSAPP_WORDS.notLinked }).where(eq(enrolmentSteps.id, d.step.id));
    out.waiting = due.length;
    return out;
  }
  const listed = await culpeoTemplates();
  for (const d of due) {
    const step = d.definition.steps.find((s): s is WhatsappStep => s.id === d.step.stepId && s.kind === "whatsapp");
    const [person] = d.enrolment.contactId ? await db.select().from(contacts).where(eq(contacts.id, d.enrolment.contactId)) : [];
    if (!step || !person) continue;
    const agreed = await latestAgreement(db, person.id, "whatsapp");
    if (agreed?.state !== "granted") {
      await settle(db, d.step.id, { state: "skipped", skipReason: WHATSAPP_WORDS.noAgreement }, now);
      out.skipped++;
      continue;
    }
    if (!person.fennecContactId) {
      await settle(db, d.step.id, { state: "skipped", skipReason: WHATSAPP_WORDS.notInFennec }, now);
      out.skipped++;
      continue;
    }
    if (!listed?.ok) {
      await db.update(enrolmentSteps).set({ skipReason: listed ? listed.words : WHATSAPP_WORDS.culpeoDown }).where(eq(enrolmentSteps.id, d.step.id));
      out.waiting++;
      continue;
    }
    const approved = listed.templates.find((t) => t.name === step.template.name && t.language === step.template.language);
    if (!approved) {
      await settle(db, d.step.id, { state: "skipped", skipReason: WHATSAPP_WORDS.notApproved(step.template.name) }, now);
      out.skipped++;
      continue;
    }
    const values = valuesFor({ firstName: person.firstName, lastName: person.lastName, company: person.company }, (person.fennecRecord as { jobTitle?: string | null } | null)?.jobTitle ?? null, d.enrolment.frozen, step.id);
    const variables = Object.entries(step.variables)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, v]) => fillFields(v, values).text.slice(0, 1024));
    // A try is counted once Culpeo accepted it: a try with no answer is asked again by the same reference (a
    // replay).
    const tryNumber = triesOf(d.step.outcome) + 1;
    const asked = await askCulpeoDoor(whatsAppSend, { ref: culpeoRef(d.step.id, tryNumber), fennecContactId: person.fennecContactId, template: { name: approved.name, language: approved.language, category: approved.category }, variables }, { at: now });
    const answer = asked.ok ? asked.data : null;
    if (!answer) {
      await db.update(enrolmentSteps).set({ skipReason: WHATSAPP_WORDS.culpeoDown }).where(eq(enrolmentSteps.id, d.step.id));
      out.waiting++;
      continue;
    }
    if (!answer.ok) {
      await settle(db, d.step.id, { state: "skipped", skipReason: answer.words }, now);
      out.skipped++;
      continue;
    }
    // A replay of a delivery Culpeo cancelled or gave up never went: the step is not sent.
    if (answer.replay && (answer.delivery === "cancelled" || answer.delivery === "dead")) {
      await settle(db, d.step.id, { state: "skipped", skipReason: WHATSAPP_WORDS.notSent, outcome: { culpeo: answer.deliveryId, culpeoTries: tryNumber } }, now);
      out.skipped++;
      continue;
    }
    await db
      .update(enrolmentSteps)
      .set({ state: "claimed", claimedUntil: new Date(now.getTime() + IN_CULPEO_MS), skipReason: null, outcome: { ...(d.step.outcome ?? {}), culpeo: answer.deliveryId, culpeoTries: tryNumber, template: approved.name, variables, ...(link.practice ? { practice: true } : {}) } })
      .where(and(eq(enrolmentSteps.id, d.step.id), eq(enrolmentSteps.state, "due")));
    out.sent++;
  }
  return out;
}

/**
 * Yes only while the step is in Culpeo's hands (`claimed`) for this very try and its enrolment is
 * active. A no also settles the step, since Culpeo then sends nothing: withdrawn when the person stopped
 * or the enrolment ended, back to `due` while it is paused (it goes again, as a new try, when it
 * resumes).
 */
export async function whatsAppStepStillOn(db: Db, ref: string): Promise<boolean> {
  const named = readCulpeoRef(ref);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: enrolmentSteps.id, state: enrolmentSteps.state, outcome: enrolmentSteps.outcome, enrolmentState: enrolments.state, stopReason: enrolments.stopReason })
      .from(enrolmentSteps)
      .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
      .where(and(eq(enrolmentSteps.id, named.stepRowId), eq(enrolmentSteps.kind, "whatsapp")))
      .for("update", { of: enrolmentSteps });
    if (!row) return false;
    // Culpeo asking about the very next try of a step still due has accepted it before its answer reached
    // Growth: the try is recorded here, so the pass's own later write finds the step no longer due and
    // changes nothing.
    if (row.state === "due" && row.enrolmentState === "active" && triesOf(row.outcome) + 1 === named.tryNumber) {
      await tx
        .update(enrolmentSteps)
        .set({ state: "claimed", claimedUntil: new Date(Date.now() + IN_CULPEO_MS), skipReason: null, outcome: { ...(row.outcome ?? {}), culpeoTries: named.tryNumber } })
        .where(eq(enrolmentSteps.id, row.id));
      return true;
    }
    if (row.state !== "claimed" || Math.max(1, triesOf(row.outcome)) !== named.tryNumber) return false;
    if (row.enrolmentState === "active") return true;
    const live = row.enrolmentState === "paused" || row.enrolmentState === "waiting";
    await tx
      .update(enrolmentSteps)
      .set(live ? { state: "due", claimedUntil: null } : { state: "withdrawn", claimedUntil: null, skipReason: row.stopReason ?? row.enrolmentState })
      .where(eq(enrolmentSteps.id, row.id));
    return false;
  });
}

/**
 * By the step a report names, else by their Fennec contact. A report about an earlier try than the
 * step's newest (`stepRowId` null) still names the person, never the step.
 */
async function enrolmentsFor(dbx: DbOrTx, e: CulpeoWhatsAppEvent): Promise<{ contactId: string | null; stepRowId: string | null; enrolmentId: string | null }> {
  if (e.ref) {
    const named = readCulpeoRef(e.ref);
    const [row] = await dbx.select({ id: enrolmentSteps.id, outcome: enrolmentSteps.outcome, contactId: enrolments.contactId, enrolmentId: enrolments.id }).from(enrolmentSteps).innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId)).where(eq(enrolmentSteps.id, named.stepRowId));
    if (row) return { contactId: row.contactId, stepRowId: Math.max(1, triesOf(row.outcome)) === named.tryNumber ? row.id : null, enrolmentId: row.enrolmentId };
  }
  if (e.fennecContactId) {
    const [c] = await dbx.select({ id: contacts.id }).from(contacts).where(eq(contacts.fennecContactId, e.fennecContactId)).limit(1);
    if (c) return { contactId: c.id, stepRowId: null, enrolmentId: null };
  }
  return { contactId: null, stepRowId: null, enrolmentId: null };
}

/**
 * For the sequence's mailbox owner. Culpeo's report carries no words (they stay in Culpeo), so the row
 * says where to read them. Once per report key.
 */
async function whatsAppReply(tx: DbOrTx, e: CulpeoWhatsAppEvent, who: { contactId: string; stepRowId: string | null; enrolmentId: string | null }): Promise<void> {
  const [had] = await tx.select({ id: outreachMessages.id }).from(outreachMessages).where(and(eq(outreachMessages.channel, "whatsapp"), eq(outreachMessages.providerId, e.key))).limit(1);
  if (had) return;
  const [enrolment] = await tx
    .select({ id: enrolments.id, sequenceId: enrolments.sequenceId, owner: outreachMailboxes.ownerId })
    .from(enrolments)
    .leftJoin(outreachMailboxes, eq(outreachMailboxes.id, enrolments.mailboxId))
    .where(who.enrolmentId ? eq(enrolments.id, who.enrolmentId) : eq(enrolments.contactId, who.contactId))
    .orderBy(desc(enrolments.createdAt))
    .limit(1);
  const id = newId("oms");
  const at = new Date(e.at);
  await tx.insert(outreachMessages).values({ id, enrolmentId: enrolment?.id ?? null, contactId: who.contactId, stepRowId: who.stepRowId, direction: "in", channel: "whatsapp", providerId: e.key, text: WHATSAPP_WORDS.wroteBack, kind: "reply", assignedTo: enrolment?.owner ?? null, at });
  if (enrolment) await replyActivity(tx, { messageId: id, contactId: who.contactId, sequenceId: enrolment.sequenceId, at, label: null });
}

/** Every kind is safe to hear twice. */
export async function culpeoEvent(db: Db, e: CulpeoWhatsAppEvent, now: Date = new Date()): Promise<"stopped" | "withdrawn" | "moved" | "later" | "waiting" | "skipped" | "read" | "ignored"> {
  const who = await enrolmentsFor(db, e);
  if (!who.contactId) return "ignored";
  switch (e.kind) {
    case "wrote":
      await db.transaction(async (tx) => {
        await whatsAppReply(tx, e, { contactId: who.contactId!, stepRowId: who.stepRowId, enrolmentId: who.enrolmentId });
        await stopFor(tx, { contactId: who.contactId! }, "replied", { userId: null, via: "system" }, { at: now });
      });
      return "stopped";
    case "opted_out":
      await withdrawAgreement(db, { userId: null, via: "system" }, { contactId: who.contactId, channel: "whatsapp", source: "culpeo", at: now });
      await db.transaction((tx) => stopFor(tx, { contactId: who.contactId! }, "opted_out", { userId: null, via: "system" }, { at: now }));
      return "withdrawn";
    case "delivered":
      if (!who.stepRowId) return "ignored";
      await settle(db, who.stepRowId, { state: "sent", outcome: { delivered: e.at } }, now);
      return "moved";
    case "failed":
      if (!who.stepRowId) return "ignored";
      if (e.code === "meta_131049") {
        await db.update(enrolmentSteps).set({ state: "due", claimedUntil: null, dueAt: new Date(now.getTime() + MARKETING_LIMIT_MS), skipReason: WHATSAPP_WORDS.marketingLimit })
          .where(and(eq(enrolmentSteps.id, who.stepRowId), sql`${enrolmentSteps.state} IN ('claimed', 'due')`));
        return "later";
      }
      await settle(db, who.stepRowId, { state: "skipped", skipReason: WHATSAPP_WORDS.failed(e.code), outcome: { code: e.code } }, now);
      return "skipped";
    case "template_paused":
      if (!who.stepRowId) return "ignored";
      await db.update(enrolmentSteps).set({ state: "due", claimedUntil: null, dueAt: new Date(now.getTime() + PAUSED_WAIT_MS), skipReason: WHATSAPP_WORDS.paused(e.template ?? "the template") })
        .where(and(eq(enrolmentSteps.id, who.stepRowId), sql`${enrolmentSteps.state} IN ('claimed', 'due')`));
      return "waiting";
    case "read":
      if (!who.stepRowId) return "ignored";
      return readReceipt(db, who.stepRowId, e.at, now);
    case "agreed":
      return "ignored";
  }
}

/**
 * The first time is kept. A read is a delivery too: Meta's receipts can come out of order, so a step
 * still in Culpeo's hands is sent and delivered by it. No receipt is never "not read": the person's
 * WhatsApp may not send them.
 */
async function readReceipt(db: Db, stepRowId: string, at: string, now: Date): Promise<"moved" | "read" | "ignored"> {
  const [row] = await db.select({ state: enrolmentSteps.state, outcome: enrolmentSteps.outcome }).from(enrolmentSteps).where(eq(enrolmentSteps.id, stepRowId));
  if (!row || typeof row.outcome?.read === "string") return "ignored";
  if (row.state === "due" || row.state === "claimed") {
    await settle(db, stepRowId, { state: "sent", outcome: { delivered: typeof row.outcome?.delivered === "string" ? row.outcome.delivered : at, read: at } }, now);
    return "moved";
  }
  if (row.state !== "sent") return "ignored";
  const marked = await db.update(enrolmentSteps)
    .set({ outcome: sql`coalesce(${enrolmentSteps.outcome}, '{}'::jsonb) || jsonb_build_object('read', ${at}::text, 'delivered', coalesce(${enrolmentSteps.outcome} ->> 'delivered', ${at}::text))` })
    .where(and(eq(enrolmentSteps.id, stepRowId), eq(enrolmentSteps.state, "sent"), sql`(${enrolmentSteps.outcome} ->> 'read') IS NULL`))
    .returning({ id: enrolmentSteps.id });
  return marked.length ? "read" : "ignored";
}
