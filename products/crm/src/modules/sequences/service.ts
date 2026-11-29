import { and, asc, eq, lte } from "drizzle-orm";
import { z } from "zod/v3";
import { addBusinessDays, nextSendWindow } from "@/common/business-days";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  brands,
  contacts,
  deals,
  emailTemplates,
  sequenceEnrollments,
  sequenceSteps,
  sequences,
} from "@/db/schema";
import { recordActivity, trackEvent, writeAudit } from "@/modules/activities/service";
import { SettingsError } from "@/modules/settings/registry";
import { queueTemplateEmail } from "@/modules/messaging/service";

async function getSequenceBySlug(db: DbOrTx, slug: string) {
  const rows = await db.select().from(sequences).where(eq(sequences.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function listSequencesWithSteps(db: DbOrTx) {
  const [seqRows, stepRows] = await Promise.all([
    db.select().from(sequences).orderBy(asc(sequences.createdAt)),
    db.select().from(sequenceSteps).orderBy(asc(sequenceSteps.position)),
  ]);
  return seqRows.map((s) => ({
    ...s,
    steps: stepRows.filter((st) => st.sequenceId === s.id),
  }));
}

// ── The Sequences page's Edit mode, and create_sequence / update_sequence ──
//
// Corwin's configuration plan (Later, PROC-15): a sequence and its steps are made
// and changed where they are read, on /sequences, instead of only by
// `scripts/seed.ts`. Admins only, at every call site, as automation rules are:
// a sequence mails customers.

const stepSchema = z.object({
  templateSlug: z.string().trim().min(1, "Pick a template for every step."),
  delayBusinessDays: z.number().int().min(0, "A step waits 0 to 60 business days.").max(60, "A step waits 0 to 60 business days."),
});

export const sequenceInputSchema = z.object({
  name: z.string().trim().min(1, "Name the sequence.").max(120),
  description: z.string().trim().max(500).nullish(),
  isActive: z.boolean().optional(),
  /** The steps in the order they send. Sent whole: it replaces the list. */
  steps: z.array(stepSchema).max(20, "A sequence has at most 20 steps.").optional(),
});
export type SequenceInput = z.input<typeof sequenceInputSchema>;

/** A refusal in a sentence: the first thing wrong with the input. */
function parseSequence<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SettingsError(parsed.error.issues[0]?.message ?? "That is not a sequence.");
  return parsed.data;
}

/** Every step names a template the brand has, so a step never sends nothing. */
async function assertTemplates(tx: DbOrTx, brandId: string, steps: ReadonlyArray<{ templateSlug: string }>) {
  const known = new Set(
    (await tx.select({ slug: emailTemplates.slug }).from(emailTemplates).where(eq(emailTemplates.brandId, brandId))).map((t) => t.slug),
  );
  const missing = steps.find((st) => !known.has(st.templateSlug));
  if (missing) throw new SettingsError(`“${missing.templateSlug}” is not one of this brand's email templates; list_templates names them.`);
}

/**
 * Replace a sequence's steps with these, in order. Enrolments run by step
 * number (`current_step`), so someone halfway through goes on to whatever
 * step now holds their next number.
 */
async function replaceSteps(tx: DbOrTx, sequenceId: string, steps: ReadonlyArray<z.infer<typeof stepSchema>>) {
  await tx.delete(sequenceSteps).where(eq(sequenceSteps.sequenceId, sequenceId));
  if (steps.length === 0) return;
  await tx.insert(sequenceSteps).values(
    steps.map((st, position) => ({ id: newId("sst"), sequenceId, position, templateSlug: st.templateSlug, delayBusinessDays: st.delayBusinessDays })),
  );
}

/** A new sequence on a brand, with its steps. Returns its id and slug. */
export async function createSequence(
  tx: DbOrTx,
  actorUserId: string,
  input: SequenceInput & { brandId: string },
): Promise<{ id: string; slug: string }> {
  const data = parseSequence(sequenceInputSchema, input);
  const [brand] = await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, input.brandId)).limit(1);
  if (!brand) throw new SettingsError(`“${input.brandId}” is not a brand; list_brands names them.`);
  const steps = data.steps ?? [];
  await assertTemplates(tx, brand.id, steps);
  // The slug is what a rule's enroll_in_sequence names, so it is made once and never changes.
  const base = data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "sequence";
  const taken = new Set((await tx.select({ slug: sequences.slug }).from(sequences)).map((r) => r.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const id = newId("seq");
  await tx.insert(sequences).values({ id, brandId: brand.id, name: data.name, slug, description: data.description ?? null, isActive: data.isActive ?? true });
  await replaceSteps(tx, id, steps);
  await writeAudit(tx, { actorUserId, action: "sequence.created", entityType: "sequence", entityId: id, after: { name: data.name, slug, steps } });
  return { id, slug };
}

/** Change a sequence: only what is sent. `steps`, when sent, replaces the list. */
export async function updateSequence(tx: DbOrTx, actorUserId: string, id: string, input: Partial<SequenceInput>): Promise<void> {
  const data = parseSequence(sequenceInputSchema.partial(), input);
  const [before] = await tx.select().from(sequences).where(eq(sequences.id, id)).limit(1);
  if (!before) throw new SettingsError(`“${id}” is not a sequence; list_sequences names them.`);
  if (data.steps) await assertTemplates(tx, before.brandId, data.steps);
  const patch = {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.description !== undefined ? { description: data.description ?? null } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
  if (Object.keys(patch).length) await tx.update(sequences).set(patch).where(eq(sequences.id, id));
  if (data.steps) await replaceSteps(tx, id, data.steps);
  await writeAudit(tx, {
    actorUserId,
    action: "sequence.updated",
    entityType: "sequence",
    entityId: id,
    before: { name: before.name, description: before.description, isActive: before.isActive },
    after: { ...patch, ...(data.steps ? { steps: data.steps } : {}) },
  });
}

/**
 * Enroll a contact (+optional deal). Idempotent: an existing active
 * enrollment in the same sequence for the same contact is left alone.
 * The first step sends after its own delay, inside the business-hours
 * send window (the business clock's working days and hours).
 */
export async function enrollInSequence(
  tx: DbOrTx,
  input: { sequenceSlug: string; contactId: string; dealId?: string | null },
): Promise<string | null> {
  const sequence = await getSequenceBySlug(tx, input.sequenceSlug);
  if (!sequence || !sequence.isActive) return null;

  const existing = await tx
    .select({ id: sequenceEnrollments.id })
    .from(sequenceEnrollments)
    .where(
      and(
        eq(sequenceEnrollments.sequenceId, sequence.id),
        eq(sequenceEnrollments.contactId, input.contactId),
        eq(sequenceEnrollments.status, "active"),
      ),
    )
    .limit(1);
  if (existing.length > 0) return null;

  const firstStep = (
    await tx
      .select()
      .from(sequenceSteps)
      .where(eq(sequenceSteps.sequenceId, sequence.id))
      .orderBy(asc(sequenceSteps.position))
      .limit(1)
  )[0];
  if (!firstStep) return null;

  const id = newId("enr");
  await tx.insert(sequenceEnrollments).values({
    id,
    sequenceId: sequence.id,
    contactId: input.contactId,
    dealId: input.dealId ?? null,
    status: "active",
    currentStep: 0,
    nextRunAt: nextSendWindow(addBusinessDays(new Date(), firstStep.delayBusinessDays)),
  });

  await recordActivity(tx, {
    kind: "system",
    subjectType: input.dealId ? "deal" : "contact",
    subjectId: input.dealId ?? input.contactId,
    contactId: input.contactId,
    dealId: input.dealId ?? null,
    title: `Enrolled in sequence: ${sequence.name}`,
  });
  await trackEvent(tx, "sequence_enrolled", {
    brandId: sequence.brandId,
    contactId: input.contactId,
    dealId: input.dealId ?? null,
    payload: { sequenceSlug: sequence.slug },
  });
  return id;
}

export async function stopEnrollments(
  tx: DbOrTx,
  subject: { contactId?: string; dealId?: string },
  reason: string,
): Promise<number> {
  const conditions = [eq(sequenceEnrollments.status, "active")];
  if (subject.dealId) conditions.push(eq(sequenceEnrollments.dealId, subject.dealId));
  else if (subject.contactId)
    conditions.push(eq(sequenceEnrollments.contactId, subject.contactId));
  else return 0;

  const stopped = await tx
    .update(sequenceEnrollments)
    .set({ status: "stopped", stopReason: reason, nextRunAt: null })
    .where(and(...conditions))
    .returning({
      id: sequenceEnrollments.id,
      contactId: sequenceEnrollments.contactId,
      dealId: sequenceEnrollments.dealId,
      sequenceId: sequenceEnrollments.sequenceId,
    });

  for (const e of stopped) {
    await trackEvent(tx, "sequence_stopped", {
      contactId: e.contactId,
      dealId: e.dealId,
      payload: { reason },
    });
  }
  return stopped.length;
}

/**
 * Worker tick: advance every due enrollment. Stop conditions checked
 * here (deal won/lost, contact archived or hard-bounced email); stage-
 * change and manual stops arrive via `stopEnrollments`.
 *
 * The module gate belongs HERE rather than at the worker's enqueue, and it is
 * the reason a client who switches sequences off stops emailing people. The
 * enrol half was already gated (`enrollInSequence`'s only caller checks
 * `features.module("sequences")`), which is what made the gap invisible: no
 * NEW enrolment could start, while every enrolment that existed when the module
 * was switched off kept advancing every ten minutes and kept sending — and
 * `/sequences` 404s once the module is off, so there was no screen left on which
 * to see or stop them. Guarding the tick instead of the enqueue also catches the
 * `sequence.tick` row already sitting in the outbox across the restart.
 */
export async function tickSequences(tx: DbOrTx, now = new Date()): Promise<number> {
  if (!features.module("sequences")) {
    // Off means STOPPED, not paused, and that is the whole reason for the
    // statement rather than a bare `return 0`.
    //
    // Returning alone leaves every enrolment `active` with `nextRunAt` in the
    // past and nothing to move it forward, so the first tick after the module
    // comes back sends the entire backlog at once — fifty a tick, three hundred
    // an hour, outside the send window that governs every other send in this
    // file. A client who switched sequences off in November and back on in
    // February would mail four hundred customers step 3 of a drip whose step 2
    // landed a quarter earlier. Re-windowing them instead only moves the burst:
    // `nextSendWindow` answers one instant, so they all come due together again.
    //
    // Resuming a drip across an arbitrary gap is never the right answer, so
    // switching the module off ends them, with a reason, in the vocabulary
    // `stopEnrollments` already writes. Idempotent — the next tick matches
    // nothing — and re-enabling is then a clean start rather than a release.
    await tx
      .update(sequenceEnrollments)
      .set({ status: "stopped", stopReason: "module_off", nextRunAt: null })
      .where(eq(sequenceEnrollments.status, "active"));
    return 0;
  }

  const due = await tx
    .select()
    .from(sequenceEnrollments)
    .where(
      and(eq(sequenceEnrollments.status, "active"), lte(sequenceEnrollments.nextRunAt, now)),
    )
    .limit(50);

  let advanced = 0;
  for (const enrollment of due) {
    const sequence = (
      await tx.select().from(sequences).where(eq(sequences.id, enrollment.sequenceId)).limit(1)
    )[0];
    if (!sequence) continue;

    // Stop conditions
    if (enrollment.dealId) {
      const deal = (
        await tx.select().from(deals).where(eq(deals.id, enrollment.dealId)).limit(1)
      )[0];
      if (deal && deal.status !== "open") {
        await tx
          .update(sequenceEnrollments)
          .set({ status: "stopped", stopReason: `deal_${deal.status}`, nextRunAt: null })
          .where(eq(sequenceEnrollments.id, enrollment.id));
        continue;
      }
    }
    const contact = (
      await tx.select().from(contacts).where(eq(contacts.id, enrollment.contactId)).limit(1)
    )[0];
    if (!contact || contact.archivedAt) {
      await tx
        .update(sequenceEnrollments)
        .set({ status: "stopped", stopReason: "contact_archived", nextRunAt: null })
        .where(eq(sequenceEnrollments.id, enrollment.id));
      continue;
    }

    const steps = await tx
      .select()
      .from(sequenceSteps)
      .where(eq(sequenceSteps.sequenceId, enrollment.sequenceId))
      .orderBy(asc(sequenceSteps.position));

    const step = steps[enrollment.currentStep];
    if (!step) {
      await tx
        .update(sequenceEnrollments)
        .set({ status: "completed", completedAt: now, nextRunAt: null })
        .where(eq(sequenceEnrollments.id, enrollment.id));
      continue;
    }

    await queueTemplateEmail(tx, {
      brandId: sequence.brandId,
      contactId: enrollment.contactId,
      dealId: enrollment.dealId,
      templateSlug: step.templateSlug,
    });

    const nextStep = steps[enrollment.currentStep + 1];
    if (nextStep) {
      await tx
        .update(sequenceEnrollments)
        .set({
          currentStep: enrollment.currentStep + 1,
          nextRunAt: nextSendWindow(addBusinessDays(now, nextStep.delayBusinessDays)),
        })
        .where(eq(sequenceEnrollments.id, enrollment.id));
    } else {
      await tx
        .update(sequenceEnrollments)
        .set({
          currentStep: enrollment.currentStep + 1,
          status: "completed",
          completedAt: now,
          nextRunAt: null,
        })
        .where(eq(sequenceEnrollments.id, enrollment.id));
      await trackEvent(tx, "sequence_completed", {
        brandId: sequence.brandId,
        contactId: enrollment.contactId,
        dealId: enrollment.dealId,
        payload: { sequenceSlug: sequence.slug },
      });
    }
    advanced += 1;
  }
  return advanced;
}
