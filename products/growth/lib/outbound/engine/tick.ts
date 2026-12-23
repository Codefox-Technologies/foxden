import { and, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, sequenceVersions } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { newId } from "@/lib/ids";
import { askState, closeUnansweredAsks, latestAgreement } from "../ask";
import { holdLinkedinForAsk } from "../linkedin-ask";
import type { SendWindow } from "../definition";
import { enrolmentNow, freezeBookingLinks } from "../enrol";
import { enrolmentsStarted } from "../events";
import { scoreReasons } from "../score-reasons";
import { decide } from "../rules/decide";
import { ruleFor } from "../rules/store";
import { TASK_WORDS } from "../words";
import { IN_DOUBT_DECIDES_MS } from "./send";
import { stopFor } from "./stop";
import { nextOpening, zoneFor } from "./window";

/**
 * Each pass: lets in people who wait at the daily limit, oldest first; makes the row of each step that fell due, once
 * (unique per enrolment and step); queues one `outbound.send` per mailbox for its oldest due email; and queues the
 * settling of every email in a provider's hands. Only live sequences move.
 */
export const OUTBOUND_TICK_MS = 30_000;

/** Must match `mergeFieldsIn`'s pattern, as `usesBookingLink` reads it. */
const NAMES_BOOKING_LINK = sql.raw(`(v.definition -> 'steps')::text ~* '\\{\\{\\s*booking_link\\s*(\\|[^}]*)?\\}\\}'`);

export async function enqueueOutboundTickOnBoot(dbx: DbOrTx): Promise<void> {
  await enqueueChainOnBoot(dbx, "outbound.tick", "outbound.tick:boot");
}

export interface TickAnswer {
  letIn: number;
  made: number;
  moved: number;
  queued: number;
  settling: number;
}

export async function runOutboundTick(db: Db, jobId: string | null, now: Date = new Date()): Promise<TickAnswer> {
  if (jobId) await enqueueNextRun(db, "outbound.tick", jobId, new Date(now.getTime() + OUTBOUND_TICK_MS));
  const at = now.toISOString();
  const half = `${at.slice(0, 16)}:${Number(at.slice(17, 19)) < 30 ? "0" : "1"}`;

  // 1. Only while what would go to them now is what was released (their print): a publish, a signature or a rule
  // changed since sends them back to a person. A rule's or a journey's entry waits while the sequence's rule entries
  // are off.
  const candidates = (await db.execute(sql`
    WITH room AS (
      SELECT s.id, s.rule_entries, s.daily_new - (SELECT count(*) FROM enrolments e WHERE e.sequence_id = s.id AND e.released_at >= date_trunc('day', ${at}::timestamptz, 'UTC')) AS n
      FROM sequences s WHERE s.state = 'live'
    ), ranked AS (
      SELECT e.id, row_number() OVER (PARTITION BY e.sequence_id ORDER BY e.created_at, e.id) AS k, r.n
      FROM enrolments e JOIN room r ON r.id = e.sequence_id
      WHERE e.state = 'waiting' AND e.held_by = 'daily_limit' AND (r.rule_entries OR e.entered_via NOT IN ('rule', 'journey'))
    )
    SELECT ranked.id FROM ranked WHERE ranked.k <= ranked.n`)) as unknown as Array<{ id: string }>;
  const letIn: Array<{ id: string }> = [];
  for (const c of candidates) {
    const went = await db.transaction(async (tx) => {
      const [e] = await tx.select().from(enrolments).where(eq(enrolments.id, c.id)).for("update");
      if (!e || e.state !== "waiting" || e.heldBy !== "daily_limit") return false;
      const [live] = await tx.select({ id: sequenceVersions.id, fingerprint: sequenceVersions.fingerprint }).from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, e.sequenceId), eq(sequenceVersions.state, "live")));
      if (!live) return false;
      const seen = await enrolmentNow(tx, e, live.fingerprint);
      if (seen.print !== e.print) {
        await tx.update(enrolments).set({ heldBy: "changed", print: seen.print, askedAt: now }).where(eq(enrolments.id, e.id));
        return false;
      }
      const steps = (await tx.select({ definition: sequenceVersions.definition }).from(sequenceVersions).where(eq(sequenceVersions.id, live.id)))[0]!.definition.steps;
      // A person handed over from Fennec keeps their own step where the live version has it, and goes no earlier than their
      // own date.
      const stepId = e.stepId && steps.some((st) => st.id === e.stepId) ? e.stepId : (steps[0]?.id ?? e.stepId);
      const nextAt = e.nextAt && e.nextAt > now ? e.nextAt : now;
      await tx
        .update(enrolments)
        .set({ state: "active", heldBy: null, versionId: live.id, stepId, releasedAt: now, releasedPrint: seen.print, frozen: seen.frozen, nextAt })
        .where(eq(enrolments.id, e.id));
      await enrolmentsStarted(tx, [e.id], now);
      return true;
    });
    if (went) letIn.push(c);
  }
  // Frozen now, before any step of theirs is made. Only those whose version names the field: one that never will would
  // fill the page.
  const byJourney = (await db.execute(sql`
    SELECT e.id FROM enrolments e JOIN sequence_versions v ON v.id = e.version_id
    WHERE e.state = 'active' AND e.entered_via = 'journey' AND NOT (e.frozen ? 'booking_link') AND ${NAMES_BOOKING_LINK}
      AND NOT EXISTS (SELECT 1 FROM enrolment_steps r WHERE r.enrolment_id = e.id)
    ORDER BY e.created_at, e.id LIMIT 500`)) as unknown as Array<{ id: string }>;
  await freezeBookingLinks(db, [...letIn, ...byJourney].map((r) => r.id));

  // 1b. An out-of-office's return day came.
  await db.execute(sql`UPDATE enrolments SET state = 'active', paused_until = NULL WHERE state = 'paused' AND paused_until IS NOT NULL AND paused_until <= ${at}::timestamptz`);

  // 1c. An ask nobody answered in 30 days ends its enrolment, and the person is never asked again.
  await closeUnansweredAsks(db, now);

  await scoreReasons(db, now);

  // 2. Each step that fell due gets its row, once.
  const due = (await db.execute(sql`
    SELECT e.id, e.step_id, e.next_at, v.definition -> 'steps' AS steps
    FROM enrolments e
    JOIN sequences s ON s.id = e.sequence_id AND s.state = 'live'
    JOIN sequence_versions v ON v.id = e.version_id
    WHERE e.state = 'active' AND e.next_at <= ${at}::timestamptz AND e.step_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM enrolment_steps r WHERE r.enrolment_id = e.id AND r.step_id = e.step_id)
      -- A journey's entrant whose booking link is not frozen yet (a move that committed after the freeze above) waits
      -- for the next tick's freeze, never goes with the field's fallback (review L3).
      AND NOT (e.entered_via = 'journey' AND NOT (e.frozen ? 'booking_link') AND ${NAMES_BOOKING_LINK})
    ORDER BY e.next_at LIMIT 500`)) as unknown as Array<{ id: string; step_id: string; next_at: string; steps: Array<{ id: string; kind: string; action?: string }> }>;
  let made = 0;
  for (const e of due) {
    const step = e.steps.find((s) => s.id === e.step_id);
    if (!step) continue;
    // A LinkedIn note is an electronic message under a rule: one the rule now refuses stops the person.
    if (step.kind === "linkedin" && (await linkedinRefused(db, e.id, now))) continue;
    // A LinkedIn message opens only once the member records that they are connected.
    const waitsConnected = step.kind === "linkedin" && step.action === "message" && !(await connected(db, e.id));
    const state = waitsConnected ? "due" : step.kind === "linkedin" || step.kind === "task" ? "open" : "due";
    const rows = (await db.execute(sql`
      INSERT INTO enrolment_steps (id, enrolment_id, step_id, kind, state, due_at, outcome, skip_reason)
      VALUES (${newId("esr")}, ${e.id}, ${e.step_id}, ${step.kind}, ${state}, ${new Date(e.next_at).toISOString()}::timestamptz,
        ${waitsConnected ? JSON.stringify({ message: true }) : null}::jsonb, ${waitsConnected ? TASK_WORDS.waitsConnected : null})
      ON CONFLICT (enrolment_id, step_id) DO NOTHING RETURNING id`)) as unknown as unknown[];
    made += rows.length;
  }

  // 3. Outside the person's window, wait for its next opening; inside, one send per mailbox.
  const [settings] = (await db.execute(sql`SELECT outreach_window FROM instance_settings LIMIT 1`)) as unknown as Array<{ outreach_window: SendWindow }>;
  const emails = (await db.execute(sql`
    SELECT r.id, r.due_at, e.mailbox_id, e.region, s.time_zone, v.definition -> 'window' AS window
    FROM enrolment_steps r
    JOIN enrolments e ON e.id = r.enrolment_id AND e.state = 'active'
    JOIN sequences s ON s.id = e.sequence_id AND s.state = 'live'
    JOIN sequence_versions v ON v.id = e.version_id
    JOIN outreach_mailboxes m ON m.id = e.mailbox_id AND m.state = 'active'
    WHERE r.kind = 'email' AND r.state = 'due' AND r.due_at <= ${at}::timestamptz
    ORDER BY r.due_at, r.id LIMIT 2000`)) as unknown as Array<{ id: string; due_at: string; mailbox_id: string; region: string; time_zone: string; window: SendWindow | null }>;
  let moved = 0;
  const picked = new Map<string, string>();
  for (const r of emails) {
    const window = r.window ?? settings?.outreach_window;
    if (!window) continue;
    const opens = nextOpening(now, window, zoneFor(r.region, r.time_zone));
    if (opens.getTime() > now.getTime()) {
      await db.execute(sql`UPDATE enrolment_steps SET due_at = ${opens.toISOString()}::timestamptz WHERE id = ${r.id} AND state = 'due'`);
      moved++;
      continue;
    }
    if (!picked.has(r.mailbox_id)) picked.set(r.mailbox_id, r.id);
  }
  // A mailbox runs one send job at a time, a settle's resend included, so its gap holds.
  const busy = new Set(
    ((await db.execute(sql`SELECT DISTINCT payload ->> 'mailboxId' AS mailbox_id FROM job_outbox WHERE kind = 'outbound.send' AND status IN ('pending', 'running')`)) as unknown as Array<{ mailbox_id: string | null }>).map((b) => b.mailbox_id),
  );

  // 4. Settled first (by looking in Sent), one per mailbox a pass, before any new send.
  const settleRows = (await db.execute(sql`
    SELECT r.id, e.mailbox_id FROM enrolment_steps r JOIN enrolments e ON e.id = r.enrolment_id
    WHERE r.kind = 'email' AND ((r.state = 'claimed' AND r.claimed_until <= ${at}::timestamptz)
      OR (r.state = 'in_doubt' AND r.claimed_until <= ${at}::timestamptz AND r.in_doubt_at > ${new Date(now.getTime() - IN_DOUBT_DECIDES_MS).toISOString()}::timestamptz))
    ORDER BY r.claimed_until LIMIT 200`)) as unknown as Array<{ id: string; mailbox_id: string | null }>;
  let settling = 0;
  for (const s of settleRows) {
    if (s.mailbox_id && busy.has(s.mailbox_id)) continue;
    await enqueueJob(db, "outbound.send", { stepRowId: s.id, mailboxId: s.mailbox_id, settle: true }, { idempotencyKey: `outbound.send:${s.id}:settle:${half}` });
    if (s.mailbox_id) busy.add(s.mailbox_id);
    settling++;
  }

  let queued = 0;
  for (const [mailboxId, stepRowId] of picked) {
    if (busy.has(mailboxId)) continue;
    await enqueueJob(db, "outbound.send", { stepRowId, mailboxId }, { idempotencyKey: `outbound.send:${stepRowId}:${half}` });
    queued++;
  }

  return { letIn: letIn.length, made, moved, queued, settling };
}

async function connected(db: Db, enrolmentId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`SELECT 1 FROM enrolment_steps WHERE enrolment_id = ${enrolmentId} AND kind = 'linkedin' AND (outcome ->> 'connected') = 'true' LIMIT 1`)) as unknown as unknown[];
  return Boolean(row);
}

/**
 * A card only on `allowed`; a refusal stops the person there and then (never held); under a rule that asks first, the
 * step waits for the answer, or is skipped while the ask has not gone. True: no card now.
 */
async function linkedinRefused(db: Db, enrolmentId: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(enrolments).where(eq(enrolments.id, enrolmentId)).for("update");
    if (!e || e.state !== "active") return true;
    const [contact] = e.contactId ? await tx.select({ firstName: contacts.firstName, email: contacts.email }).from(contacts).where(eq(contacts.id, e.contactId)) : [];
    const { rule } = await ruleFor(tx, e.region);
    const agreed = e.contactId ? await latestAgreement(tx, e.contactId, "outreach") : null;
    const ask = e.contactId ? await askState(tx, e.contactId) : null;
    const basis = agreed?.state === "granted" ? "consented" : e.basis;
    const decision = decide({ name: contact?.firstName ?? contact?.email ?? "", region: e.region, addressKind: e.addressKind, soleTrader: null, subscriber: e.subscriber, basis, ask }, { kind: "linkedin", at: now }, rule);
    if (decision.answer === "allowed") return false;
    if (decision.answer === "wait" || decision.answer === "ask_once") {
      await holdLinkedinForAsk(tx, e, decision, now);
      return true;
    }
    await stopFor(tx, { enrolmentId }, "rule", { userId: null, via: "system" }, { at: now });
    return true;
  });
}
