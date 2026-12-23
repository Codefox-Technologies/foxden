import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  type GrowthHandOverResponse,
  type GrowthHandedSequence,
  type GrowthSequencesResponse,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { htmlToText } from "@codefox/shared/email/envelope.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { sequenceEnrol, sequenceStop } from "@codefox/shared/suite/growth-messages.ts";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { emailTemplates, growthSequenceHandover, sequenceEnrollments, sequenceSteps, sequences, users } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";

/**
 * The hand-over is one transaction: it writes the hand-over row, stops every active enrolment
 * (`handed_to_growth`) and keeps the snapshot it answered with, so a repeat answers the same one. After
 * it, the automations' enrol and stop ask Growth through the job outbox. Fennec itself sends no sequence
 * step, handed over or not.
 */

export async function handedToGrowth(db: DbOrTx): Promise<{ handedAt: Date } | null> {
  const [row] = await db.select({ handedAt: growthSequenceHandover.handedAt }).from(growthSequenceHandover).limit(1);
  return row ?? null;
}

/** As plain text: English where the brand has it, else the first language it has. */
async function templateText(db: DbOrTx, brandId: string, slug: string): Promise<{ subject: string; body: string }> {
  const rows = await db
    .select({ language: emailTemplates.language, subject: emailTemplates.subject, bodyHtml: emailTemplates.bodyHtml, bodyText: emailTemplates.bodyText })
    .from(emailTemplates)
    .where(and(eq(emailTemplates.brandId, brandId), eq(emailTemplates.slug, slug)))
    .orderBy(asc(emailTemplates.language));
  const pick = rows.find((r) => r.language === "en") ?? rows[0];
  if (!pick) return { subject: "", body: "" };
  return { subject: pick.subject.slice(0, 500), body: (pick.bodyText?.trim() || htmlToText(pick.bodyHtml)).slice(0, 20_000) };
}

async function snapshot(db: DbOrTx): Promise<GrowthHandedSequence[]> {
  const rows = await db.select().from(sequences).orderBy(asc(sequences.createdAt), asc(sequences.id));
  const out: GrowthHandedSequence[] = [];
  for (const s of rows) {
    const steps = await db.select().from(sequenceSteps).where(eq(sequenceSteps.sequenceId, s.id)).orderBy(asc(sequenceSteps.position));
    const active = await db
      .select({ id: sequenceEnrollments.id, contactId: sequenceEnrollments.contactId, dealId: sequenceEnrollments.dealId, currentStep: sequenceEnrollments.currentStep, nextRunAt: sequenceEnrollments.nextRunAt })
      .from(sequenceEnrollments)
      .where(and(eq(sequenceEnrollments.sequenceId, s.id), eq(sequenceEnrollments.status, "active")))
      .orderBy(asc(sequenceEnrollments.createdAt), asc(sequenceEnrollments.id));
    out.push({
      id: s.id,
      slug: s.slug,
      name: s.name,
      description: s.description,
      isActive: s.isActive,
      steps: await Promise.all(
        steps.map(async (st, position) => ({ position, delayBusinessDays: st.delayBusinessDays, templateSlug: st.templateSlug, ...(await templateText(db, s.brandId, st.templateSlug)) })),
      ),
      enrolments: active.map((e) => ({ id: e.id, contactId: e.contactId, dealId: e.dealId, currentStep: e.currentStep, nextRunAt: e.nextRunAt ? e.nextRunAt.toISOString() : null })),
    });
  }
  return out;
}

/** Only while they can sign in. */
async function actorOf(db: DbOrTx, email: string): Promise<{ id: string; role: string } | null> {
  const [row] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.disabledAt)))
    .limit(1);
  return row ?? null;
}

const REFUSAL_WORDS = {
  not_a_user: "That person is not one of Fennec's people, so Fennec cannot hand its sequences over for them.",
  not_a_manager: "Only someone who can manage Fennec can hand its sequences to Swift.",
} as const;

const refuse = (reason: keyof typeof REFUSAL_WORDS) => ({ ok: false as const, reason, words: REFUSAL_WORDS[reason] });

/** After a hand-over: the snapshot kept. */
export async function sequencesForGrowth(db: Db): Promise<GrowthSequencesResponse> {
  const [kept] = await db.select().from(growthSequenceHandover).limit(1);
  if (kept) return { handedAt: kept.handedAt.toISOString(), sequences: kept.snapshot as GrowthHandedSequence[] };
  return { handedAt: null, sequences: await snapshot(db) };
}

/** A second call answers the kept snapshot with `replay`. Only someone who can manage Fennec hands it over. */
export async function handSequencesToGrowth(db: Db, actorEmail: string, now: Date = new Date()): Promise<GrowthHandOverResponse> {
  const actor = await actorOf(db, actorEmail);
  if (!actor) return refuse("not_a_user");
  if (actor.role !== "admin") return refuse("not_a_manager");
  return db.transaction(async (tx) => {
    // The one row is the lock: a second hand-over waits here and then reads the first one's snapshot.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth_sequence_handover'))`);
    const [kept] = await tx.select().from(growthSequenceHandover).limit(1);
    if (kept) return { ok: true as const, replay: true, handedAt: kept.handedAt.toISOString(), sequences: kept.snapshot as GrowthHandedSequence[] };
    const taken = await snapshot(tx);
    await tx.insert(growthSequenceHandover).values({ handedAt: now, handedBy: actor.id, snapshot: taken });
    const stopped = await tx
      .update(sequenceEnrollments)
      .set({ status: "stopped", stopReason: "handed_to_growth", nextRunAt: null })
      .where(eq(sequenceEnrollments.status, "active"))
      .returning({ id: sequenceEnrollments.id });
    await writeAudit(tx, {
      actorUserId: actor.id,
      action: "sequence.handed_to_growth",
      entityType: "sequence",
      entityId: "growth",
      after: { sequences: taken.length, people: stopped.length },
    });
    return { ok: true as const, replay: false, handedAt: now.toISOString(), sequences: taken };
  });
}

/**
 * For when Growth is linked and nobody has handed the sequences over; the caller
 * (`modules/sequences/ended.ts`) holds the hand-over's lock. Each active person is stopped
 * `handed_to_growth` with a line on their record. Nobody is written to until a manager finishes the
 * hand-over in Growth and a person starts the draft there.
 */
export async function handOverUnasked(tx: DbOrTx, now: Date): Promise<number> {
  const taken = await snapshot(tx);
  await tx.insert(growthSequenceHandover).values({ handedAt: now, handedBy: null, snapshot: taken });
  const stopped = await tx
    .update(sequenceEnrollments)
    .set({ status: "stopped", stopReason: "handed_to_growth", nextRunAt: null })
    .where(eq(sequenceEnrollments.status, "active"))
    .returning({ sequenceId: sequenceEnrollments.sequenceId, contactId: sequenceEnrollments.contactId });
  const nameOf = new Map(taken.map((s) => [s.id, s.name]));
  for (const e of stopped) {
    // On the person, not their deal: a notice must not make a deal read as freshly touched.
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: e.contactId,
      title: `Sequence stopped in Fennec: ${nameOf.get(e.sequenceId) ?? "a sequence"}`,
      body: "Fennec no longer sends sequences. They were kept for Swift: nothing more is sent to them until a manager hands Fennec's sequences over on Swift's Outreach page and someone starts the sequence there.",
      occurredAt: now,
    });
  }
  await writeAudit(tx, { action: "sequence.handed_to_growth", entityType: "sequence", entityId: "growth", after: { sequences: taken.length, people: stopped.length, unasked: true } });
  return stopped.length;
}

/**
 * Growth answers "not yet" until it has read the person and the sequence, and lets the enrol go a day
 * after it was queued. On the outbox's schedule thirty tries last about 25 hours, so that day is reached.
 */
export const GROWTH_ENROL_MAX_ATTEMPTS = 30;

/**
 * In the rule's transaction. The time it was queued rides in the payload and is sent as the enrol's `at`
 * on every try.
 */
export async function askGrowthToEnrol(tx: DbOrTx, input: { sequenceSlug: string; contactId: string; dealId: string | null }, now: Date = new Date()): Promise<boolean> {
  const [s] = await tx.select({ id: sequences.id }).from(sequences).where(eq(sequences.slug, input.sequenceSlug)).limit(1);
  if (!s) return false;
  await enqueueJob(tx, "growth.sequence_enrol", { sequenceId: s.id, contactId: input.contactId, dealId: input.dealId, queuedAt: now.toISOString() }, { maxAttempts: GROWTH_ENROL_MAX_ATTEMPTS });
  return true;
}

export async function askGrowthToStop(tx: DbOrTx, input: { contactId: string | null; dealId: string | null; reason: string }): Promise<void> {
  if (!input.contactId && !input.dealId) return;
  await enqueueJob(tx, "growth.sequence_stop", { contactId: input.contactId, dealId: input.dealId, reason: input.reason.slice(0, 200) });
}

/**
 * Keyed by the job's id, so a retried delivery enters or stops nobody twice. Throws on anything but
 * Growth's receipt, so the outbox retries it.
 */
export async function deliverToGrowth(kind: "enrol" | "stop", jobId: string, payload: Record<string, unknown>, now: Date = new Date()): Promise<void> {
  const secret = env().GROWTH_FENNEC_SECRET;
  const origin = originFor("growth", process.env);
  if (!secret || !origin) throw new Error("Swift is not linked: GROWTH_FENNEC_SECRET and GROWTH_ORIGIN");
  const dealId = (payload.dealId as string | null | undefined) ?? null;
  const to = { from: "fennec", to: "growth", peer: { origin, secret }, timeoutMs: 15_000 } as const;
  const said = kind === "enrol"
    // The time the rule queued it, never this try's (a job queued before the payload carried it: now).
    ? await askPeer(sequenceEnrol, { key: jobId, sequenceId: payload.sequenceId as string, contactId: payload.contactId as string, dealId, at: typeof payload.queuedAt === "string" ? payload.queuedAt : now.toISOString() }, { ...to })
    : await askPeer(sequenceStop, { key: jobId, contactId: (payload.contactId as string | null | undefined) ?? null, dealId, reason: payload.reason as string, at: now.toISOString() }, { ...to });
  if (!said.ok) throw new Error(`Swift answered ${said.why === "status" ? said.status : said.why} to a sequence ${kind}`);
}
