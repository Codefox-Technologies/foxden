import { and, eq, sql } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { WHY_LEFT_OUT } from "@/lib/campaigns/campaigns";
import type { EmailDocument } from "@/lib/design/document";
import type { Db, Tx } from "@/lib/db/client";
import { campaignRecipients, campaigns, journeyEnrolments, journeyStepRuns, journeys, journeyVersions, type ExitReason, type StepRunOutcome } from "@/lib/db/schema";
import { readBeforeSend } from "@/lib/fennec/gate";
import { linked } from "@/lib/fennec/state";
import { isAction, runAction } from "../actions";
import { laneFor } from "../actions/split";
import { carrierFor, queueRecipient, wakeCarrier } from "../carriers";
import { evaluate, whoMatches } from "../conditions";
import { findStep, laneStart, nextAfter, JOURNEY_LIMITS, type EmailStep, type JourneyDefinition, type Step } from "../definition";
import type { JourneyRow } from "../journeys";
import { pauseJourneyForCarrier } from "../selfpause";
import { waitEnds } from "../time";
import { endEnrolment } from "./leave";
import { scoreAtThreshold, waitForEnds, waitForMet } from "@/lib/scoring/journeys";

/**
 * Each due enrolment moves in its own transaction with its journey read FOR SHARE and then its row locked (a pause or
 * an archive, which take the journey FOR UPDATE, never cross a move). An email's recipient row, its step run and the
 * enrolment's new place commit together, and `UNIQUE (enrolment_id, step_id)` with the recipient's primary key make a
 * re-run add nothing. A failure rolls that enrolment back and is tried again.
 */

export type Gate = { go: true } | { go: false; reason: string };

export interface AdvanceCtx {
  now: Date;
  gate: Gate;
  versions: Map<string, JourneyDefinition>;
  frozen: Map<string, Record<string, Record<string, { subject: string; document: EmailDocument }>> | null>;
  /** Tests only: called at a named point inside the move's transaction, to fail it there or to hold it there. */
  fault?: (point: "person_locked" | "after_queue") => void | Promise<void>;
}

export const ADVANCE_BATCH = 200;
const RETRY_MINUTES = [1, 5, 15, 60];
const SEND_POLL_MAX_MS = 15 * 60_000;

/** Skip reasons that mean the contact cannot be mailed on the topic now: they leave rather than go on. */
const NOT_MAILABLE = new Set(["unsubscribed", "not_subscribed", "basis", "pending", "suppressed", "archived", "topic_archived", "no_address", "erased"]);

async function dueIds(db: Db, now: Date, limit: number): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT e.id FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id AND j.state = 'live'
    WHERE e.state = 'active' AND e.next_run_at <= ${now.toISOString()}
    ORDER BY e.next_run_at, e.id LIMIT ${limit}`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

export async function advanceDue(db: Db, now: Date, opts: { limit?: number; gate?: Gate; fault?: AdvanceCtx["fault"] } = {}): Promise<{ moved: number; failed: number; more: boolean }> {
  const limit = opts.limit ?? ADVANCE_BATCH;
  const ids = await dueIds(db, now, limit);
  if (!ids.length) return { moved: 0, failed: 0, more: false };
  const gate: Gate = opts.gate ?? (linked() ? await readBeforeSend(db, () => now) : { go: true });
  const ctx: AdvanceCtx = { now, gate, versions: new Map(), frozen: new Map(), fault: opts.fault };
  let moved = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      await db.transaction((tx) => advanceOne(tx, id, ctx));
      moved++;
    } catch (err) {
      failed++;
      await recordFailure(db, id, err, now);
    }
  }
  return { moved, failed, more: ids.length === limit };
}

async function recordFailure(db: Db, id: string, err: unknown, now: Date): Promise<void> {
  const message = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 200);
  const [e] = await db.select({ attempts: journeyEnrolments.attempts }).from(journeyEnrolments).where(eq(journeyEnrolments.id, id)).limit(1);
  const attempts = (e?.attempts ?? 0) + 1;
  const wait = RETRY_MINUTES[attempts - 1] ?? 60;
  await db
    .update(journeyEnrolments)
    .set({ attempts, lastError: `It could not be moved on: ${message}`, nextRunAt: new Date(now.getTime() + wait * 60_000) })
    .where(eq(journeyEnrolments.id, id));
}

async function definitionOf(tx: Tx, ctx: AdvanceCtx, versionId: string): Promise<JourneyDefinition | null> {
  if (!ctx.versions.has(versionId)) {
    const [v] = await tx.select({ definition: journeyVersions.definition }).from(journeyVersions).where(eq(journeyVersions.id, versionId)).limit(1);
    if (!v) return null;
    ctx.versions.set(versionId, v.definition);
  }
  return ctx.versions.get(versionId)!;
}

async function frozenOf(tx: Tx, ctx: AdvanceCtx, versionId: string): Promise<Record<string, Record<string, { subject: string; document: EmailDocument }>> | null> {
  if (!ctx.frozen.has(versionId)) {
    const [v] = await tx.select({ frozen: journeyVersions.frozenTranslations }).from(journeyVersions).where(eq(journeyVersions.id, versionId)).limit(1);
    ctx.frozen.set(versionId, v?.frozen ?? null);
  }
  return ctx.frozen.get(versionId)!;
}

type Enrolment = typeof journeyEnrolments.$inferSelect;

/** Why a contact must leave whatever their path says, or null: gone, or no longer mailable on the topic. */
async function mustLeave(tx: Tx, e: Enrolment, def: JourneyDefinition): Promise<{ reason: ExitReason; detail: string | null } | null> {
  if (!def.topic_id) return null;
  const [c] = (await tx.execute(sql`SELECT (${WHY_LEFT_OUT}) AS why FROM contacts c ${MAILABILITY_JOINS(def.topic_id)} WHERE c.id = ${e.contactId}`)) as unknown as Array<{ why: string | null }>;
  if (!c) return { reason: "erased", detail: null };
  if (c.why) return { reason: "not_mailable", detail: c.why };
  return null;
}

async function ruleExit(tx: Tx, e: Enrolment, def: JourneyDefinition, now: Date): Promise<ExitReason | null> {
  if (def.goal && !e.goalMetAt && now.getTime() - e.enteredAt.getTime() <= def.goal.within_days * 86_400_000) {
    if ((await evaluate(tx, [e.id], def.goal.condition, now)).has(e.id)) {
      await tx.update(journeyEnrolments).set({ goalMetAt: now }).where(eq(journeyEnrolments.id, e.id));
      e.goalMetAt = now;
    }
  }
  if (def.exit.on_goal && def.goal && e.goalMetAt) return "goal";
  if (def.exit.when && (await evaluate(tx, [e.id], def.exit.when, now)).has(e.id)) return "exit_rule";
  if (def.exit.on_stop_matching) {
    const where = await whoMatches(tx, def.trigger, now);
    if (where && !("error" in where)) {
      const [hit] = (await tx.execute(sql`SELECT 1 AS hit FROM contacts c WHERE c.id = ${e.contactId} AND ${where}`)) as unknown as Array<{ hit: number }>;
      if (!hit) return "stopped_matching";
    }
  }
  return null;
}

async function finishRun(tx: Tx, enrolmentId: string, stepId: string, outcome: StepRunOutcome, now: Date, detail: string | null = null): Promise<void> {
  await tx
    .update(journeyStepRuns)
    .set({ finishedAt: now, outcome, ...(detail ? { detail } : {}) })
    .where(and(eq(journeyStepRuns.enrolmentId, enrolmentId), eq(journeyStepRuns.stepId, stepId)));
}

async function startRun(tx: Tx, e: Enrolment, step: Step, now: Date, set: { outcome?: StepRunOutcome; carrierId?: string; finished?: boolean; detail?: string | null } = {}): Promise<boolean> {
  const made = await tx
    .insert(journeyStepRuns)
    .values({
      enrolmentId: e.id,
      journeyId: e.journeyId,
      versionId: e.versionId,
      stepId: step.id,
      kind: step.kind,
      startedAt: now,
      finishedAt: set.finished ? now : null,
      outcome: set.outcome ?? null,
      carrierId: set.carrierId ?? null,
      detail: set.detail ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: journeyStepRuns.id });
  return made.length > 0;
}

export async function advanceOne(tx: Tx, id: string, ctx: AdvanceCtx): Promise<void> {
  const { now } = ctx;
  // The journey first, then the person: the order a publish, an archive, a let-in and the scan take them in, so they
  // never deadlock.
  const [head] = await tx.select({ journeyId: journeyEnrolments.journeyId }).from(journeyEnrolments).where(eq(journeyEnrolments.id, id)).limit(1);
  if (!head) return;
  const [journey] = await tx.select().from(journeys).where(eq(journeys.id, head.journeyId)).for("share").limit(1);
  if (!journey || journey.state !== "live") return;
  const [e] = await tx.select().from(journeyEnrolments).where(eq(journeyEnrolments.id, id)).for("update", { skipLocked: true }).limit(1);
  if (!e || e.state !== "active") return;
  await ctx.fault?.("person_locked");
  const def = await definitionOf(tx, ctx, e.versionId);
  if (!def) return;
  const leave = async (reason: ExitReason, detail: string | null = null) => void (await endEnrolment(tx, e, reason, { now, detail }));

  // While their copy is still queued, nothing else is read: the five-minute check takes people out, and the send itself
  // checks consent.
  const [row] =
    e.waitingOn === "send" && e.carrierId
      ? await tx
          .select({ state: campaignRecipients.state, skipReason: campaignRecipients.skipReason, cappedAt: campaignRecipients.cappedAt, nextAttemptAt: campaignRecipients.nextAttemptAt })
          .from(campaignRecipients)
          .where(and(eq(campaignRecipients.campaignId, e.carrierId), eq(campaignRecipients.contactId, e.contactId)))
          .limit(1)
      : [];
  if (row && (row.state === "queued" || row.state === "sending")) {
    const [carrier] = await tx.select({ waitingUntil: campaigns.waitingUntil }).from(campaigns).where(eq(campaigns.id, e.carrierId!)).limit(1);
    const held = carrier?.waitingUntil && carrier.waitingUntil.getTime() > now.getTime() ? carrier.waitingUntil : null;
    // Held by the frequency cap: their copy goes (or is given up) at its own time, so they are looked at then.
    const capped = row.state === "queued" && row.cappedAt && row.nextAttemptAt && row.nextAttemptAt.getTime() > now.getTime() ? new Date(row.nextAttemptAt.getTime() + 60_000) : null;
    const since = now.getTime() - (e.stepAt ?? now).getTime();
    const next = capped ?? held ?? new Date(now.getTime() + Math.min(SEND_POLL_MAX_MS, Math.max(60_000, since)));
    await tx.update(journeyEnrolments).set({ nextRunAt: next }).where(eq(journeyEnrolments.id, e.id));
    return;
  }

  const out = await mustLeave(tx, e, def);
  if (out) return leave(out.reason, out.detail);
  const rule = await ruleExit(tx, e, def, now);
  if (rule) return leave(rule);

  let cur: string | null = e.stepId;
  if (e.waitingOn === "time") {
    if (e.nextRunAt && e.nextRunAt.getTime() > now.getTime()) return;
    // Woken early by what they did: the goal and the exit were read above; the wait itself goes on to the end it had
    // (`wakeWaiting` kept it).
    if (e.resumeAt && e.resumeAt.getTime() > now.getTime()) {
      await tx.update(journeyEnrolments).set({ nextRunAt: e.resumeAt, resumeAt: null }).where(eq(journeyEnrolments.id, e.id));
      return;
    }
    await finishRun(tx, e.id, cur!, "waited", now);
    cur = nextAfter(def, cur!);
  } else if (e.waitingOn === "activity") {
    const step = findStep(def, cur!);
    if (step?.kind !== "wait_for") cur = nextAfter(def, cur!);
    else {
      const since = e.stepAt ?? now;
      const ends = waitForEnds(step, since);
      const did = await waitForMet(tx, e.contactId, step.until, since);
      if (!did && ends.getTime() > now.getTime()) {
        // Woken by something that is not it: back to waiting until the end.
        await tx.update(journeyEnrolments).set({ nextRunAt: ends }).where(eq(journeyEnrolments.id, e.id));
        return;
      }
      await finishRun(tx, e.id, step.id, did ? "yes" : "no", now);
      await tx.update(journeyEnrolments).set({ waitingOn: null }).where(eq(journeyEnrolments.id, e.id));
      cur = laneStart(def, step.id, did ? "yes" : "no");
    }
  } else if (e.waitingOn === "send") {
    const outcome: StepRunOutcome = !row ? "skipped" : row.state === "skipped" ? "skipped" : row.state === "failed" ? "failed" : "sent";
    await finishRun(tx, e.id, cur!, outcome, now, row?.skipReason ?? null);
    if (outcome === "skipped" && (!row || NOT_MAILABLE.has(row.skipReason ?? "erased"))) return leave("not_mailable", row?.skipReason ?? "erased");
    cur = nextAfter(def, cur!);
  }

  for (let moves = 0; moves < JOURNEY_LIMITS.steps; moves++) {
    if (!cur) return leave("finished");
    const step = findStep(def, cur);
    if (!step) return leave("finished");
    const arrive = { stepId: step.id, stepAt: now, waitingOn: null, carrierId: null, lastError: null, attempts: 0, resumeAt: null } as const;
    switch (step.kind) {
      case "end":
        await startRun(tx, e, step, now, { outcome: "ended", finished: true });
        return leave("finished");
      case "branch": {
        const yes = (await evaluate(tx, [e.id], step.condition, now)).has(e.id);
        await startRun(tx, e, step, now, { outcome: yes ? "yes" : "no", finished: true });
        cur = laneStart(def, step.id, yes ? "yes" : "no");
        continue;
      }
      case "split": {
        const lane = laneFor({ journeyId: e.journeyId, stepId: step.id, contactId: e.contactId }, step.lanes[0].share);
        const fresh = await startRun(tx, e, step, now, { outcome: lane === "a" ? "lane_a" : "lane_b", finished: true });
        let took = lane;
        if (!fresh) {
          const [had] = await tx.select({ outcome: journeyStepRuns.outcome }).from(journeyStepRuns).where(and(eq(journeyStepRuns.enrolmentId, e.id), eq(journeyStepRuns.stepId, step.id))).limit(1);
          if (had?.outcome === "lane_a" || had?.outcome === "lane_b") took = had.outcome === "lane_a" ? "a" : "b";
        }
        cur = laneStart(def, step.id, took);
        continue;
      }
      default: {
        if (!isAction(step)) return leave("finished");
        // An action happens at most once per person per pass: its run is claimed first (one that exists means it was done),
        // then it runs in their move.
        if (await startRun(tx, e, step, now)) {
          const done = await runAction(tx, e, step, { now, journey, def });
          await tx
            .update(journeyStepRuns)
            .set({ outcome: done.outcome, detail: done.detail ?? null, finishedAt: done.outcome === "queued" ? null : now })
            .where(and(eq(journeyStepRuns.enrolmentId, e.id), eq(journeyStepRuns.stepId, step.id)));
        }
        cur = nextAfter(def, step.id);
        continue;
      }
      case "wait_for": {
        // Someone already over a score's threshold goes down yes at once; everyone else waits for the activity hook or the
        // scoring pass to wake them.
        await startRun(tx, e, step, now);
        if (step.until.kind === "score" && (await scoreAtThreshold(tx, e.contactId, step.until))) {
          await finishRun(tx, e.id, step.id, "yes", now);
          cur = laneStart(def, step.id, "yes");
          continue;
        }
        await tx.update(journeyEnrolments).set({ ...arrive, waitingOn: "activity", nextRunAt: waitForEnds(step, now) }).where(eq(journeyEnrolments.id, e.id));
        return;
      }
      case "wait": {
        const until = waitEnds(step, now, def.time_zone);
        await startRun(tx, e, step, now);
        await tx.update(journeyEnrolments).set({ ...arrive, waitingOn: "time", nextRunAt: until }).where(eq(journeyEnrolments.id, e.id));
        return;
      }
      case "email": {
        if (!ctx.gate.go) {
          // The person is at this email, waiting on nothing else, so the next move starts here and sends it.
          await tx
            .update(journeyEnrolments)
            .set({ ...arrive, stepAt: e.stepId === step.id && !e.waitingOn ? e.stepAt : now, lastError: ctx.gate.reason, nextRunAt: new Date(now.getTime() + 60_000) })
            .where(eq(journeyEnrolments.id, e.id));
          return;
        }
        const content = await contentOf(tx, ctx, journey, e, step);
        const carrier = await carrierFor(tx, journey, content, e.round, now);
        if ("error" in carrier) {
          // It cannot be frozen: the journey stops and says why.
          await pauseJourneyForCarrier(tx, journey.id, "blocked", carrier.error, now);
          return;
        }
        // The record that they had this email is written before it is queued, and read by writing it: a person a publish
        // moved above an email they already had (by the email's own id, whatever version) goes on past it.
        const fresh = await startRun(tx, e, step, now, { carrierId: carrier.id });
        if (!fresh) {
          cur = nextAfter(def, step.id);
          continue;
        }
        const queued = await queueRecipient(tx, carrier, e.contactId, now);
        await ctx.fault?.("after_queue");
        if (queued.skipped) {
          await finishRun(tx, e.id, step.id, "skipped", now, queued.skipped);
          if (NOT_MAILABLE.has(queued.skipped)) return leave("not_mailable", queued.skipped);
          cur = nextAfter(def, step.id);
          continue;
        }
        // Looked at again in a minute, or when the carrier's day comes if the daily limit holds it.
        const held = carrier.waitingUntil && carrier.waitingUntil.getTime() > now.getTime() ? carrier.waitingUntil : null;
        await tx.update(journeyEnrolments).set({ ...arrive, waitingOn: "send", carrierId: carrier.id, nextRunAt: held ?? new Date(now.getTime() + 60_000) }).where(eq(journeyEnrolments.id, e.id));
        await wakeCarrier(tx, carrier, now);
        return;
      }
    }
  }
  // A path of at most 40 steps ends within 40 moves; this is never reached.
  await tx.update(journeyEnrolments).set({ nextRunAt: new Date(now.getTime() + 60_000) }).where(eq(journeyEnrolments.id, e.id));
}

/**
 * The live version's, when it still has this step as an email (a fix reaches everyone who has not had the email yet,
 * whatever version they follow), else the version the person follows.
 */
async function contentOf(tx: Tx, ctx: AdvanceCtx, journey: JourneyRow, e: Enrolment, step: EmailStep): Promise<{ versionId: string; definition: JourneyDefinition; step: EmailStep; frozenTranslations: Record<string, Record<string, { subject: string; document: EmailDocument }>> | null }> {
  if (journey.liveVersionId && journey.liveVersionId !== e.versionId) {
    const live = await definitionOf(tx, ctx, journey.liveVersionId);
    const there = live ? findStep(live, step.id) : null;
    if (live && there?.kind === "email") return { versionId: journey.liveVersionId, definition: live, step: there, frozenTranslations: await frozenOf(tx, ctx, journey.liveVersionId) };
  }
  return { versionId: e.versionId, definition: (await definitionOf(tx, ctx, e.versionId))!, step, frozenTranslations: await frozenOf(tx, ctx, e.versionId) };
}
