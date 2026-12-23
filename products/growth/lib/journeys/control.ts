import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, Tx } from "@/lib/db/client";
import { campaigns, journeyEnrolments, journeys } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { enrolmentsEntered } from "@/lib/outgoing-events/journeys";
import { cancelCarriers } from "./carriers";
import { blockedSentence, checkJourney } from "./check";
import { firstStep, type JourneyDefinition } from "./definition";
import { journeyDomains } from "./domains";
import { endEnrolment } from "./engine/leave";
import { journeyWithVersions, type JourneyRow } from "./journeys";
import { localDay } from "./time";
import { settleHeld, tellResumed } from "./notify";
import { JOURNEY_COPY, JOURNEY_REFUSE, PAUSE_WORDS } from "./words";
import { retryOnDeadlock } from "@/lib/db/deadlock";

/**
 * Stopping is never held. Resume is a manager's, and through a tool only while the hold is off, since resuming lets
 * mail go to everyone who entered while it was paused. Letting people in past the daily limit is a manager's, on the
 * page only.
 */

const DAY = 86_400_000;

/**
 * A person's pause always holds: on a journey that paused itself it becomes a person's pause, its own reason kept as
 * its detail, so only a person resumes it (`resumeForDomain` does not).
 */
export async function pauseJourney(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { journey: JourneyRow; changed: boolean }> {
  return retryOnDeadlock(() => db.transaction(async (tx) => {
    const [j] = await tx.select().from(journeys).where(eq(journeys.id, id)).for("update").limit(1);
    if (!j) return { error: JOURNEY_REFUSE.notFound };
    if (j.state === "paused" && j.pauseReason === "person") return { journey: j, changed: false };
    if (j.state === "paused") {
      const was = j.pauseReason ? `${PAUSE_WORDS[j.pauseReason]}${j.pauseDetail ? ` (${j.pauseDetail.replace(/\.$/, "")})` : ""}` : null;
      const [row] = await tx.update(journeys).set({ pauseReason: "person", pauseDetail: was, pausedBy: by.id, updatedAt: now }).where(eq(journeys.id, id)).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.paused", targetType: "journey", targetId: id, meta: { reason: "person", ...(j.pauseReason ? { was: j.pauseReason } : {}) } });
      return { journey: row!, changed: true };
    }
    if (j.state !== "live") return { error: JOURNEY_REFUSE.pauseOnly };
    const [row] = await tx.update(journeys).set({ state: "paused", pauseReason: "person", pauseDetail: null, pausedAt: now, pausedBy: by.id, updatedAt: now }).where(eq(journeys.id, id)).returning();
    await tx
      .update(campaigns)
      .set({ state: "paused", pauseReason: "person", pausedAt: now, pausedBy: by.id, waitingUntil: null, updatedAt: now })
      .where(and(eq(campaigns.journeyId, id), eq(campaigns.state, "sending")));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.paused", targetType: "journey", targetId: id, meta: { reason: "person" } });
    return { journey: row!, changed: true };
  }));
}

/**
 * Whoever triggered it while it was paused enters (within the daily limit); a date's anniversaries that fell
 * meanwhile are not sent late, only today's.
 */
export async function resumeJourney(db: Db, by: User, id: string, input: { via: Via }, now: Date = new Date()): Promise<Refused | JourneyRow> {
  if (by.kind !== "agent" && !canManage(by)) return { error: JOURNEY_REFUSE.resume };
  if (await mustAsk(db, by, input.via)) return { error: JOURNEY_REFUSE.resumeHold };
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  if (j.journey.state !== "paused") return { error: JOURNEY_REFUSE.resumeOnly };
  if (!j.live) return { error: JOURNEY_REFUSE.resumeOnly };
  // A forgotten author's quote was taken out of this live version: what its publisher let go changed, so it goes on
  // only once a person publishes another (the version compared, never a clock).
  if (j.journey.quoteHeldVersion === j.live.id) return { error: JOURNEY_REFUSE.resumeChanged };
  const blocked = blockedSentence((await checkJourney(db, j, by, now, { version: j.live })).blocking);
  if (blocked) return { error: blocked };
  // People who stayed on an earlier version are mailed from its senders: every domain they go from must pass too.
  const failing = (await journeyDomains(db, id)).find((d) => d.removed || d.status !== "passing");
  if (failing) return { error: JOURNEY_COPY.domain(failing.domain) };
  const def = j.live.definition;
  return retryOnDeadlock(() => db.transaction(async (tx) => (await relive(tx, j.journey, def, now, { type: "user", id: by.id })) ?? { error: JOURNEY_REFUSE.changed }));
}

/**
 * Nobody chose a pause for a sending domain, so it lifts by itself once every domain passed two checks in a row. Only
 * that pause lifts this way; anything else its page would refuse a person keeps it paused.
 */
export async function resumeForDomain(db: Db, id: string, domains: readonly string[], now: Date = new Date()): Promise<boolean> {
  const j = await journeyWithVersions(db, id);
  if (!j || !j.live || j.journey.state !== "paused" || j.journey.pauseReason !== "domain") return false;
  // A live version whose quote was taken out waits for a person's publish, whatever paused the journey.
  if (j.journey.quoteHeldVersion === j.live.id) return false;
  if ((await checkJourney(db, j, null, now, { version: j.live })).blocking.length > 0) return false;
  const def = j.live.definition;
  return db.transaction(async (tx) => {
    const [waiting] = (await tx.execute(sql`
      SELECT count(*)::int AS n FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
      WHERE c.journey_id = ${id} AND r.state = 'queued'`)) as unknown as Array<{ n: number }>;
    const held = waiting?.n ?? 0;
    const row = await relive(tx, j.journey, def, now, { type: "system" }, { reason: "domain", held });
    if (!row) return false;
    await tellResumed(tx, row, domains, held);
    return true;
  });
}

async function relive(tx: Tx, journey: JourneyRow, def: JourneyDefinition, now: Date, actor: Actor, meta?: Record<string, string | number | boolean | null>): Promise<JourneyRow | null> {
  // Its bounces and complaints are counted afresh from a person's resume: what came before was looked at.
  const fresh = actor.type === "user" || journey.pauseReason === "bounces" || journey.pauseReason === "complaints";
  const [row] = await tx
    .update(journeys)
    .set({
      state: "live",
      pauseReason: null,
      pauseDetail: null,
      pausedAt: null,
      pausedBy: null,
      nextScanAt: now,
      nextCheckAt: now,
      ...(fresh ? { watchFrom: now } : {}),
      // Anniversaries that fell while it was paused are not sent late: from today on.
      ...(def.trigger.kind === "date" ? { datesThrough: localDay(new Date(now.getTime() - DAY), def.time_zone) } : {}),
      updatedAt: now,
    })
    .where(and(eq(journeys.id, journey.id), eq(journeys.state, "paused")))
    .returning();
  if (!row) return null;
  const carriers = await tx
    .update(campaigns)
    .set({ state: "sending", pauseReason: null, pauseDetail: null, pausedAt: null, pausedBy: null, sendChain: sql`${campaigns.sendChain} + 1`, ...(fresh ? { watchFrom: now } : {}), updatedAt: now })
    .where(and(eq(campaigns.journeyId, journey.id), eq(campaigns.state, "paused")))
    .returning({ id: campaigns.id, chain: campaigns.sendChain });
  for (const c of carriers) await enqueueJob(tx, "campaign.send_batch", { campaignId: c.id, chain: c.chain }, { idempotencyKey: `campaign.send:${c.id}:${c.chain}:resume` });
  await enqueueJob(tx, "journeys.advance", {}, { idempotencyKey: `journeys.advance:resume:${journey.id}:${now.toISOString()}` });
  await writeAudit(tx, { actor, action: "journey.resumed", targetType: "journey", targetId: journey.id, ...(meta ? { meta } : {}) });
  return row;
}

/**
 * Its emails queued and not handed over are not sent; what went, went, and its results stay readable. A started one
 * cannot be started again.
 */
export async function archiveJourney(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { journey: JourneyRow; ended: number }> {
  return db.transaction(async (tx) => {
    const [j] = await tx.select().from(journeys).where(eq(journeys.id, id)).for("update").limit(1);
    if (!j) return { error: JOURNEY_REFUSE.notFound };
    if (j.state === "archived") return { error: JOURNEY_REFUSE.archivedAlready };
    if (j.startedAt && (by.kind === "agent" || !canManage(by))) return { error: JOURNEY_REFUSE.archive };
    const ended = (await tx.execute(sql`
      UPDATE journey_enrolments SET state = 'left', ended_at = ${now.toISOString()}, exit_reason = 'journey_archived', ended_by = ${by.id},
        step_id = NULL, waiting_on = NULL, next_run_at = NULL, carrier_id = NULL
      WHERE journey_id = ${id} AND ended_at IS NULL
      RETURNING id`)) as unknown as unknown[];
    await cancelCarriers(tx, id, now);
    // What its Webhook steps queued is not sent: the post dropped, its body gone, the step run skipped.
    await tx.execute(sql`
      UPDATE destination_posts SET state = 'dropped', body = NULL, reason = 'Not sent: its journey was archived.', finished_at = ${now.toISOString()}, lease_until = NULL
      WHERE journey_id = ${id} AND state = 'queued'`);
    await tx.execute(sql`UPDATE journey_fennec_tasks SET state = 'skipped', last_error = 'journey_archived' WHERE journey_id = ${id} AND state = 'queued'`);
    await tx.execute(sql`
      UPDATE journey_step_runs SET outcome = 'skipped', detail = 'journey_archived', finished_at = ${now.toISOString()}
      WHERE journey_id = ${id} AND outcome = 'queued'`);
    const [row] = await tx.update(journeys).set({ state: "archived", pauseReason: null, pauseDetail: null, archivedAt: now, archivedBy: by.id, updatedAt: now }).where(eq(journeys.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.archived", targetType: "journey", targetId: id, meta: { ended: ended.length } });
    return { journey: row!, ended: ended.length };
  });
}

const contactList = (raw: unknown): string[] | Refused => {
  const ids = Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))] : [];
  if (!ids.length) return { error: JOURNEY_REFUSE.pickContacts };
  if (ids.length > 1_000) return { error: JOURNEY_REFUSE.tooMany };
  return ids;
};

export async function removeFromJourney(db: Db, by: User, id: string, rawContacts: unknown, now: Date = new Date()): Promise<Refused | { removed: number; notInIt: number }> {
  const ids = contactList(rawContacts);
  if (!Array.isArray(ids)) return ids;
  return db.transaction(async (tx) => {
    const [j] = await tx.select({ id: journeys.id }).from(journeys).where(eq(journeys.id, id)).limit(1);
    if (!j) return { error: JOURNEY_REFUSE.notFound };
    const live = await tx.select().from(journeyEnrolments).where(and(eq(journeyEnrolments.journeyId, id), inArray(journeyEnrolments.contactId, ids), isNull(journeyEnrolments.endedAt))).for("update");
    let removed = 0;
    for (const e of live) if (await endEnrolment(tx, e, "removed", { now, by: by.id })) removed++;
    if (removed) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.contacts_removed", targetType: "journey", targetId: id, meta: { count: removed } });
    return { removed, notInIt: ids.length - removed };
  });
}

/** They never get its emails. */
export async function leaveOutHeld(db: Db, by: User, id: string, rawContacts?: unknown, now: Date = new Date()): Promise<Refused | { leftOut: number }> {
  let ids: string[] | null = null;
  if (rawContacts !== undefined && rawContacts !== null && !(Array.isArray(rawContacts) && rawContacts.length === 0)) {
    const read = contactList(rawContacts);
    if (!Array.isArray(read)) return read;
    ids = read;
  }
  return db.transaction(async (tx) => {
    const [j] = await tx.select({ id: journeys.id }).from(journeys).where(eq(journeys.id, id)).limit(1);
    if (!j) return { error: JOURNEY_REFUSE.notFound };
    const held = (await tx.execute(sql`
      UPDATE journey_enrolments SET state = 'left', ended_at = ${now.toISOString()}, exit_reason = 'left_out', ended_by = ${by.id}
      WHERE journey_id = ${id} AND state = 'held'${ids ? sql` AND contact_id IN ${ids}` : sql``}
      RETURNING id`)) as unknown as unknown[];
    if (!held.length) return { error: JOURNEY_REFUSE.nobodyHeld };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.left_out", targetType: "journey", targetId: id, meta: { count: held.length } });
    const [rest] = await tx.select({ id: journeyEnrolments.id }).from(journeyEnrolments).where(and(eq(journeyEnrolments.journeyId, id), eq(journeyEnrolments.state, "held"))).limit(1);
    if (!rest) await settleHeld(tx, id);
    return { leftOut: held.length };
  });
}

/**
 * No tool: a manager's click. The ones picked, or the number the page showed and the person confirmed, the oldest
 * first, no more, read again under the lock. Whoever was held after the person looked stays held (`stillHeld`).
 */
export async function letInHeld(db: Db, by: User, id: string, input: { count?: unknown; contacts?: unknown } = {}, now: Date = new Date()): Promise<Refused | { letIn: number; stillHeld: number }> {
  if (by.kind === "agent" || !canManage(by)) return { error: JOURNEY_REFUSE.letIn };
  let picked: string[] | null = null;
  if (input.contacts !== undefined && input.contacts !== null) {
    const read = contactList(input.contacts);
    if (!Array.isArray(read)) return read;
    picked = read;
  }
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  if (!j.live || j.journey.state === "archived") return { error: JOURNEY_REFUSE.nobodyHeld };
  const first = firstStep(j.live.definition);
  // A number confirmed, or people picked: never "everyone held when the click lands".
  if (!picked && (input.count === undefined || input.count === null || input.count === "")) return { error: JOURNEY_REFUSE.letInHowMany };
  const n = picked ? picked.length : Math.floor(Number(input.count));
  if (!Number.isFinite(n) || n < 1) return { error: JOURNEY_REFUSE.letInHowMany };
  return db.transaction(async (tx) => {
    // The journey row first, as the scan that holds people takes it: nobody is held or let in between the read and the write.
    await tx.select({ id: journeys.id }).from(journeys).where(eq(journeys.id, id)).for("update");
    const held = await tx
      .select({ id: journeyEnrolments.id, contactId: journeyEnrolments.contactId })
      .from(journeyEnrolments)
      .where(and(eq(journeyEnrolments.journeyId, id), eq(journeyEnrolments.state, "held"), picked ? inArray(journeyEnrolments.contactId, picked) : undefined))
      .orderBy(asc(journeyEnrolments.enteredAt), asc(journeyEnrolments.id))
      .limit(Math.min(n, 100_000))
      .for("update");
    if (!held.length || !first) return { error: JOURNEY_REFUSE.nobodyHeld };
    await tx
      .update(journeyEnrolments)
      .set({ state: "active", activeAt: now, versionId: j.live!.id, stepId: first, stepAt: now, nextRunAt: now, letInBy: by.id })
      .where(inArray(journeyEnrolments.id, held.map((h) => h.id)));
    await enrolmentsEntered(tx, { id, name: j.journey.name }, held.map((h) => ({ enrolmentId: h.id, contactId: h.contactId })), now);
    await enqueueJob(tx, "journeys.advance", {}, { idempotencyKey: `journeys.advance:let-in:${id}:${now.toISOString()}` });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.let_in", targetType: "journey", targetId: id, meta: { count: held.length } });
    const [rest] = await tx.select({ n: sql<number>`count(*)::int` }).from(journeyEnrolments).where(and(eq(journeyEnrolments.journeyId, id), eq(journeyEnrolments.state, "held")));
    if (!rest?.n) await settleHeld(tx, id);
    return { letIn: held.length, stillHeld: rest?.n ?? 0 };
  });
}
